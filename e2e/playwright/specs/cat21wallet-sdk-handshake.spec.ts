import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { onboardCat21Wallet } from '../onboard-cat21wallet';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { approveCat21WalletConnectPopup } from '../cat21wallet-sign-popup';
import { launchWalletContext } from '../launch-wallet-context';
import { harnessUrl } from '../../regtest/regtest-helpers';

/**
 * Iteration 3 of the Cat21 Wallet E2E pipeline: SDK ↔ Cat21 Wallet handshake.
 *
 * - Onboard Cat21 Wallet with the BIP-39 test seed via its UI
 *   (testid-driven, same flow as cat21wallet-onboard.spec.ts)
 * - Open the SDK harness page (harnessUrl()) which
 *   imports the real `cat21walletConnector`
 * - Drive `window.ordpoolSdkHarness.connectCat21Wallet(network)` — this
 *   calls `Cat21Provider.request('getAddresses')` inside the
 *   content script
 * - Approve the connection-request popup via its
 *   `get-addresses-approve-button` testid
 * - Assert the returned paymentAddress = BIP-84 derivation,
 *   ordinalsAddress = BIP-86 derivation for the test seed
 *
 * Cat21 Wallet is the model wallet for the "WE finalize, WE broadcast"
 * convention — its signer already returns the signed PSBT for the
 * SDK to extract + broadcast.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');

// Expected derivations for `abandon × 11 + about`:
//   m/84'/0'/0'/0/0  BIP-84 P2WPKH  Native SegWit  = paymentAddress
//   m/86'/0'/0'/0/0  BIP-86 P2TR    Taproot        = ordinalsAddress
// The wallet at CAT21_WALLET_SHA (e2e/build-pins.env) derives with coin type 0
// on regtest too, so both rows are the same keys.
const EXPECTED = {
  mainnet: {
    paymentAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    ordinalsAddress: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
  },
  regtest: {
    paymentAddress: 'bcrt1qcr8te4kr609gcawutmrza0j4xv80jy8zeqchgx',
    ordinalsAddress: 'bcrt1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqvg32hk',
  },
} as const;

let context: BrowserContext;
let extensionId: string;

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({
    path: path.resolve(RESULTS_DIR, `cat21wallet-handshake-${name}.png`),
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
  test(`cat21walletConnector.connect via the harness page returns the BIP-84 / BIP-86 ${network} addresses for the test seed`, async () => {
    const harness = await context.newPage();
    await harness.goto(harnessUrl(), { waitUntil: 'domcontentloaded' });

    await harness.waitForFunction(
      () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
      undefined,
    );
    await shot(harness, `${network}-01-harness-loaded`);

    // Cat21Provider.request('getAddresses') opens a connection-
    // request popup on a new chrome-extension:// page. Listen for it,
    // then click `get-addresses-approve-button` (the OnboardingSelectors
    // enum exposes this testid in the bundle).
    const knownPages = new Set(context.pages());
    const resultPromise = harness.evaluate((n) => window.ordpoolSdkHarness.connectCat21Wallet(n), network);

    // The approval surface is the `get-addresses-approve-button` testid on
    // whichever chrome-extension:// page renders it; the helper requires the
    // popup to close after the click.
    await approveCat21WalletConnectPopup(context, knownPages);

    const info = await resultPromise;
    // eslint-disable-next-line no-console
    console.log(`[cat21wallet:sdk-handshake] payment  = ${info.paymentAddress}`);
    // eslint-disable-next-line no-console
    console.log(`[cat21wallet:sdk-handshake] ordinals = ${info.ordinalsAddress}`);
    await shot(harness, `${network}-03-after-connect`);

    expect(info.signingSupported).toBe(true);
    expect(info.paymentAddress).toBe(EXPECTED[network].paymentAddress);
    expect(info.ordinalsAddress).toBe(EXPECTED[network].ordinalsAddress);
    // Compressed payment pubkey = 33 bytes = 66 hex.
    expect(info.paymentPublicKey).toMatch(/^[0-9a-f]{66}$/);
    // Taproot pubkey is x-only (32 bytes = 64 hex) by SDK contract.
    // Cat21 Wallet v6.x returns it in compressed form (66 hex); the SDK's
    // parseCat21WalletAddressResponse normalises via toXOnlyPubkeyHex.
    expect(info.ordinalsPublicKey).toMatch(/^[0-9a-f]{64}$/);
  });
}
