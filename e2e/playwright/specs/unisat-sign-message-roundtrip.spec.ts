/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { clickApprovalAndRequireClose, approvalGate, closeLeftoverExtensionPages, waitForApprovalPopup } from '../approval-popup';
import { buildAskMessage } from '../../../src/cat21-ask/build-ask-message';
import { buildCat21SessionMessage, CAT21_SESSION_VALIDITY_MS } from '../../../src/cat21-session/session-message';
import { Network } from '../../../src/network';
import { onboardUnisat } from '../onboard-unisat';
import { installUnisatOfflineRoutes } from '../unisat-offline-routes';
import { launchWalletContext } from '../launch-wallet-context';
import { HARNESS_URL } from '../../regtest/regtest-helpers';

/**
 * BIP-322 sign-message roundtrip with the real Unisat extension. Promotes
 * Unisat's `SignMessage` from `Adapter` to `Proven`.
 *
 * Unisat signs under its ACTIVE address (`window.unisat.signMessage(msg,
 * 'bip322-simple')` takes no address parameter), and `verifyBip322Signature`
 * decodes P2TR only (CAT-21 signs under the taproot ordinals key). So the
 * wallet is onboarded in BIP-86 Taproot mode (`addressTypeIndex: 2`): the
 * active address IS the taproot key, its signature is a taproot BIP-322
 * witness, and the verifier can check it. A native-segwit account would
 * produce a p2wpkh BIP-322 signature the verifier rejects by design.
 * Depends on the txid-byte-order fix in `verify-bip322-signature.ts`.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/unisat');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');
const MESSAGE = 'ordpool sign-message e2e — prove BIP-322 roundtrip';

// BIP-86 Taproot derivation of `abandon × 11 + about` on mainnet — the same
// vector unisat-matrix.spec.ts pins for addressTypeIndex 2.
const UNISAT_MAINNET_TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({ path: path.resolve(RESULTS_DIR, `unisat-sign-message-${name}.png`), fullPage: true }).catch(() => undefined);
}

async function approveConnectPopup(ctx: BrowserContext, knownPages: Set<Page>): Promise<void> {
  const approval = await waitForApprovalPopup({
    context: ctx,
    knownPages,
    // Anchored on the CONTROL this helper clicks; the URL is a hash route and
    // matches while the popup is still a boot spinner.
    isApproval: approvalGate({
      url: /notification\.html#\/approval/,
      control: (p) => p.getByText(/^Connect$/).first(),
    }),
  });
  // UniSat closes the popup the moment it accepts the approval, so the close
  // is the proof the click landed.
  await clickApprovalAndRequireClose(approval.getByText(/^Connect$/).first(), approval, { label: 'UniSat connect popup' });
}

async function approveSignMessagePopup(ctx: BrowserContext, knownPages: Set<Page>): Promise<void> {
  const approval = await waitForApprovalPopup({
    context: ctx,
    knownPages,
    isApproval: approvalGate({
      url: /notification\.html#\/approval/,
      control: (p) => p.getByText(/^(Sign|Confirm|Approve)$/).first(),
      }),
  });
  await shot(approval, '02a-sign-message-approval');
  // Unisat renders actions as styled divs, not <button>. Match by text.
  // UniSat closes the popup the moment it accepts the signature request, so
  // the close is the proof the click landed.
  await clickApprovalAndRequireClose(approval.getByText(/^(Sign|Confirm|Approve)$/).first(), approval, {
    label: 'UniSat sign-message popup',
  });
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) throw new Error(`Unisat extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh unisat.`);
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');

  context = await launchWalletContext({
    wallet: 'unisat',
    extensionPath: EXT_PATH,
  });
  await installUnisatOfflineRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  const onboardPage = await context.newPage();
  // addressTypeIndex 2 = P2TR (BIP-86 Taproot) — see the doc comment above.
  await onboardUnisat(onboardPage, extensionId, { addressTypeIndex: 2 });
  await shot(onboardPage, '00-onboarded');
});

test.afterAll(async () => {
  await context?.close();
});

test('sign a BIP-322 message via Unisat (Taproot mode): real extension signs, SDK verifies', async () => {

  const harness = await context.newPage();
  await harness.goto(HARNESS_URL, { waitUntil: 'domcontentloaded' });
  await harness.waitForFunction(
    () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
    undefined,
  );
  await shot(harness, '01-harness-loaded');

  const connectKnownPages = new Set(context.pages());
  const connectResultPromise = harness.evaluate(() => window.ordpoolSdkHarness.connectUnisat());
  await approveConnectPopup(context, connectKnownPages);
  const wallet = await connectResultPromise;
  await closeLeftoverExtensionPages(context, connectKnownPages);
  console.log(`[unisat-sign-message] ordinals address = ${wallet.ordinalsAddress}`);
  // Taproot mode: the active (= ordinals) address is the pinned BIP-86 vector.
  expect(wallet.ordinalsAddress).toBe(UNISAT_MAINNET_TAPROOT);

  const signKnownPages = new Set(context.pages());
  const resultPromise = harness.evaluate(
    (args) => window.ordpoolSdkHarness.signMessage(args),
    { walletType: 'unisat' as const, address: wallet.ordinalsAddress, message: MESSAGE, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, signKnownPages);

  const result = await resultPromise;
  console.log(`[unisat-sign-message] signature=${result.signature}`);
  console.log(`[unisat-sign-message] verified=${result.verified} reason=${result.reason}`);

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
    { walletType: 'unisat' as const, address: wallet.ordinalsAddress, message: askMessage, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, askKnownPages);
  const askResult = await askPromise;
  console.log(`[unisat-sign-message] ask verified=${askResult.verified} reason=${askResult.reason}`);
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
    { walletType: 'unisat' as const, address: wallet.ordinalsAddress, message: sessionMessage, network: 'mainnet' as const },
  );
  await approveSignMessagePopup(context, sessionKnownPages);
  const sessionResult = await sessionPromise;
  expect(sessionResult.reason).toBeNull();
  expect(sessionResult.verified).toBe(true);
});
