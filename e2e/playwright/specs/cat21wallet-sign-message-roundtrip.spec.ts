/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { closeLeftoverExtensionPages } from '../approval-popup';
import { approveCat21WalletConnectPopup, approveCat21WalletSignPopup } from '../cat21wallet-sign-popup';
import { buildAskMessage } from '../../../src/cat21-ask/build-ask-message';
import { buildCat21SessionMessage, CAT21_SESSION_VALIDITY_MS } from '../../../src/cat21-session/session-message';
import { Network } from '../../../src/network';
import { onboardCat21Wallet } from '../onboard-cat21wallet';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { launchWalletContext } from '../launch-wallet-context';
import { HARNESS_URL } from '../../regtest/regtest-helpers';

/**
 * Full BIP-322 sign-message roundtrip with the real Cat21 Wallet extension.
 *
 * Proves the `SignMessage` capability end-to-end (promotes it from `Adapter`
 * to `Proven` in `WALLET_MATRIX`): the real extension signs a UTF-8 message
 * under the connected wallet's Taproot ordinals key, and the SDK's
 * `verifyBip322Signature` — the exact check `WalletService.signMessage` runs —
 * validates the returned signature against that address + message.
 *
 * No chain interaction: message signing never builds a PSBT or broadcasts, so
 * there is no funding / UTXO / mine step. It runs once on mainnet and once on
 * regtest: the signature must verify against the ordinals address the wallet
 * returned from connect on that network.
 *
 * Flow:
 *  1. Onboard Cat21 Wallet with the BIP-39 test seed.
 *  2. Open the harness; connect on the network of the run.
 *  3. `harness.signMessage({ address: ordinalsAddress, message })` → the
 *     extension opens its RpcSignBip322Message popup.
 *  4. Approve the message-sign popup (the generic Sign/Confirm/Approve match).
 *  5. Assert the returned signature is non-empty AND verifies (BIP-322).
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');

const MESSAGE = 'ordpool sign-message e2e — prove BIP-322 roundtrip';

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `cat21wallet-sign-message-${name}.png`),
    fullPage: true,
  }).catch(() => undefined);
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Cat21 Wallet extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh cat21wallet.`);
  }
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) {
    throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');
  }

  context = await launchWalletContext({
    wallet: 'cat21wallet',
    extensionPath: EXT_PATH,
  });
  // The wallet's vendor backends are answered locally or aborted, and its
  // cat21-ord reads go to the regtest cat21-ord.
  await installLeatherOfflineRoutes(context);
  await installCat21WalletOrdRoutes(context);
  await installCat21WalletApiRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  const onboardPage = await context.newPage();
  await onboardCat21Wallet(onboardPage, extensionId);
  await shot(onboardPage, '00-onboarded');
});

test.afterAll(async () => {
  await context?.close();
});

for (const network of ['mainnet', 'regtest'] as const) {
  test(`sign a BIP-322 message on ${network} via Cat21 Wallet: real extension signs, SDK verifies`, async () => {

    const harness = await context.newPage();
    await harness.goto(HARNESS_URL, { waitUntil: 'domcontentloaded' });
    await harness.waitForFunction(
      () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
      undefined,
    );
    await shot(harness, `${network}-01-harness-loaded`);

    const connectKnownPages = new Set(context.pages());
    const connectResultPromise = harness.evaluate((n) => window.ordpoolSdkHarness.connectCat21Wallet(n), network);
    await approveCat21WalletConnectPopup(context, connectKnownPages);
    const wallet = await connectResultPromise;
    await closeLeftoverExtensionPages(context, connectKnownPages);
    console.log(`[cat21wallet-sign-message] ordinals address = ${wallet.ordinalsAddress}`);
    expect(wallet.ordinalsAddress).toMatch(network === 'mainnet' ? /^bc1p/ : /^bcrt1p/);

    const signKnownPages = new Set(context.pages());
    const resultPromise = harness.evaluate(
      (args) => window.ordpoolSdkHarness.signMessage(args),
      { walletType: 'cat21wallet' as const, address: wallet.ordinalsAddress, message: MESSAGE, network },
    );
    await approveCat21WalletSignPopup({
      context,
      knownPages: signKnownPages,
      screenshot: p => shot(p, `${network}-02a-sign-message-approval`),
    });

    const result = await resultPromise;
    console.log(`[cat21wallet-sign-message] signature=${result.signature}`);
    console.log(`[cat21wallet-sign-message] message=${JSON.stringify(MESSAGE)} verified=${result.verified} reason=${result.reason}`);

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
      network: network === 'mainnet' ? Network.Mainnet : Network.Regtest,
      signedAt: 1_756_944_000,
    });
    expect(askMessage.split('\n').length).toBe(11);
    const askKnownPages = new Set(context.pages());
    const askPromise = harness.evaluate(
      (args) => window.ordpoolSdkHarness.signMessage(args),
      { walletType: 'cat21wallet' as const, address: wallet.ordinalsAddress, message: askMessage, network },
    );
    await approveCat21WalletSignPopup({
      context,
      knownPages: askKnownPages,
      screenshot: p => shot(p, `${network}-03a-ask-sign-approval`),
    });
    const askResult = await askPromise;
    console.log(`[cat21wallet-sign-message] ask verified=${askResult.verified} reason=${askResult.reason}`);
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
      { walletType: 'cat21wallet' as const, address: wallet.ordinalsAddress, message: sessionMessage, network },
    );
    await approveCat21WalletSignPopup({
      context,
      knownPages: sessionKnownPages,
      screenshot: p => shot(p, `${network}-04a-session-sign-approval`),
    });
    const sessionResult = await sessionPromise;
    expect(sessionResult.reason).toBeNull();
    expect(sessionResult.verified).toBe(true);
  });
}
