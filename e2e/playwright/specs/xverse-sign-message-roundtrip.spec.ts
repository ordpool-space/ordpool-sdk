/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { clickApprovalAndRequireClose, waitForApprovalPopup, closeLeftoverExtensionPages } from '../approval-popup';
import { buildAskMessage } from '../../../src/cat21-ask/build-ask-message';
import { buildCat21SessionMessage, CAT21_SESSION_VALIDITY_MS } from '../../../src/cat21-session/session-message';
import { Network } from '../../../src/network';
import { onboardXverse } from '../onboard-xverse';
import { installXverseOfflineRoutes } from '../xverse-offline-routes';
import { approveXverseConnect, unlockXverse } from '../xverse-popup';
import { launchWalletContext } from '../launch-wallet-context';
import { watchPageHosts } from '../page-hosts';
import { harnessUrl } from '../../regtest/regtest-helpers';

/**
 * BIP-322 sign-message roundtrip with the real Xverse extension. Promotes
 * Xverse's `SignMessage` from `Adapter` to `Proven`: the real extension signs
 * a message under its Taproot ordinals key via sats-connect
 * `Wallet.request('signMessage', { address, message, protocol: BIP322 })`, and
 * the SDK's `verifyBip322Signature` validates it.
 *
 * This spec onboards Xverse FRESH on MAINNET (not the regtest seed the mint /
 * transfer specs reuse). `verifyBip322Signature` decodes mainnet (`bc`) and
 * testnet3 (`tb`) HRPs only; a regtest `bcrt1p` address falls through as
 * unsupported, so a message signed under a regtest ordinals key could never
 * verify. Sign-message is pure crypto with no chain interaction, so mainnet is
 * the right context here. Depends on the txid-byte-order fix in
 * `verify-bip322-signature.ts`.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/xverse');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');
const MESSAGE = 'ordpool sign-message e2e — prove BIP-322 roundtrip';

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({ path: path.resolve(RESULTS_DIR, `xverse-sign-message-${name}.png`), fullPage: true }).catch(() => undefined);
}

/**
 * Xverse's sign-message popup renders the message plus a Sign / Confirm button.
 * Click it once Playwright finds it actionable (visible, enabled, stable) and
 * require the popup to close, which is how Xverse answers an accepted
 * signature.
 */
async function approveSignMessagePopup(ctx: BrowserContext, knownPages: Set<Page>): Promise<void> {
  const approval = await waitForApprovalPopup({
    context: ctx,
    knownPages,
    isApproval: async (p) => {
      if (!p.url().startsWith('chrome-extension://')) return false;
      await p.getByRole('button', { name: /^(sign message|sign|confirm|approve)$/i }).first()
        .waitFor({ state: 'visible' });
      return true;
    },
  });
  await shot(approval, '02a-sign-message-approval');
  await clickApprovalAndRequireClose(
    approval.getByRole('button', { name: /^(sign message|sign|confirm|approve)$/i }).first(),
    approval,
    { label: 'Xverse sign-message popup' },
  );
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) throw new Error(`Xverse extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh xverse.`);
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');

  context = await launchWalletContext({
    wallet: 'xverse',
    extensionPath: EXT_PATH,
  });
  await installXverseOfflineRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  // Fresh mainnet onboarding (no primeAndSwitchToRegtest): leaves Xverse on
  // Bitcoin mainnet + unlocked on the dashboard.
  await onboardXverse(context, extensionId);
});

test.afterAll(async () => {
  await context?.close();
});

test('sign a BIP-322 message via Xverse: real extension signs, SDK verifies', async () => {

  const primer = await unlockXverse(context, extensionId);
  await shot(primer, '00-dashboard-ready');

  const harness = await context.newPage();
  const pageHosts = watchPageHosts(harness);
  await harness.goto(harnessUrl(), { waitUntil: 'domcontentloaded' });
  await harness.waitForFunction(
    () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
    undefined,
  );
  await shot(harness, '01-harness-loaded');

  // Connect on MAINNET so the ordinals address is a bc1p taproot address the
  // verifier supports.
  const wallet = await approveXverseConnect(context, () => harness.evaluate(() => window.ordpoolSdkHarness.connectXverse('mainnet')));
  console.log(`[xverse-sign-message] ordinals address = ${wallet.ordinalsAddress}`);
  expect(wallet.ordinalsAddress).toMatch(/^bc1p/);

  const signKnownPages = new Set(context.pages());
  const resultPromise = harness.evaluate(
    (args) => window.ordpoolSdkHarness.signMessage(args),
    { walletType: 'xverse' as const, address: wallet.ordinalsAddress, message: MESSAGE, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, signKnownPages);
  await closeLeftoverExtensionPages(context, signKnownPages);

  const result = await resultPromise;
  console.log(`[xverse-sign-message] signature=${result.signature}`);
  console.log(`[xverse-sign-message] verified=${result.verified} reason=${result.reason}`);

  expect(result.signature.length).toBeGreaterThan(0);
  expect(result.reason).toBeNull();
  expect(result.verified).toBe(true);

  // ── The REAL ask message: multi-line, exactly what the shipping
  // sell flow signs (build-ask-message.ts joins 10 fields with \n).
  // A wallet that normalizes newlines (CRLF conversion, trailing trim,
  // or a UI rejecting them) would produce unverifiable ask
  // signatures while the single-line roundtrip above stays green.
  const askMessage = buildAskMessage({
    catNumber: 42,
    cats: [42],
    inscriptions: [],
    askSats: 21_000,
    payTo: wallet.paymentAddress,
    catTxid: 'ab49227cce490e2137872f7d08924187ee4f4bc7e8b3bda7ac63d7bba1d897df',
    catVout: 0,
    ordinalsAddress: wallet.ordinalsAddress,
    network: Network.Mainnet,
    signedAt: 1_756_944_000,
  });
  expect(askMessage.split('\n').length).toBe(11);
  const askKnownPages = new Set(context.pages());
  const askPromise = harness.evaluate(
    (args) => window.ordpoolSdkHarness.signMessage(args),
    { walletType: 'xverse' as const, address: wallet.ordinalsAddress, message: askMessage, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, askKnownPages);
  const askResult = await askPromise;
  console.log(`[xverse-sign-message] ask verified=${askResult.verified} reason=${askResult.reason}`);
  expect(askResult.reason).toBeNull();
  expect(askResult.verified).toBe(true);

  // The session text of the orderbook, one long line: the wallet signs it as it is.
  const sessionMessage = buildCat21SessionMessage({
    address: wallet.ordinalsAddress,
    validUntilIso: new Date(Date.now() + CAT21_SESSION_VALIDITY_MS).toISOString(),
  });
  const sessionKnownPages = new Set(context.pages());
  const sessionPromise = harness.evaluate(
    (args) => window.ordpoolSdkHarness.signMessage(args),
    { walletType: 'xverse' as const, address: wallet.ordinalsAddress, message: sessionMessage, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, sessionKnownPages);
  const sessionResult = await sessionPromise;
  expect(sessionResult.reason).toBeNull();
  expect(sessionResult.verified).toBe(true);

  // Connecting and signing sent the visitor's browser nowhere but to the page's own host.
  expect(pageHosts).toEqual([new URL(harnessUrl()).host]);
});
