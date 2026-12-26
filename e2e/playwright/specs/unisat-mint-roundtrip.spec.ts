import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import { Cat21ParserService, DigitalArtifactType } from 'ordpool-parser';

import { waitForEsploraSync, waitForUtxoAt, waitForTxConfirmed, rpc, mineBlocks, postTx, assertAllInputsSighashAll, assertCatLandsAtRecipient, harnessUrl } from '../../regtest/regtest-helpers';
import { clickApprovalAndRequireClose, approvalGate, closeLeftoverExtensionPages, waitForApprovalPopup } from '../approval-popup';
import { onboardUnisat } from '../onboard-unisat';
import { installUnisatOfflineRoutes } from '../unisat-offline-routes';
import { declineSignPopup } from '../decline-sign-popup';
import { launchWalletContext } from '../launch-wallet-context';

/**
 * Iteration 4 — full cat21 mint roundtrip with the real Unisat
 * extension. Combines Pipeline B's wallet (Playwright + Unisat) with
 * the regtest stack (bitcoind + esplora on localhost).
 *
 * Unisat v1.7.15 doesn't ship a regtest network — only mainnet /
 * signet / testnet appear in its chain enum. We work around it via
 * the network-agnostic-keys trick:
 *
 *  - Unisat is onboarded on MAINNET. The wallet derives a bc1q
 *    payment address from the BIP-39 test seed.
 *  - Our harness re-derives the SAME pubkey's bcrt1q + bcrt1p
 *    addresses (regtest HRP) via @scure/btc-signer. These are
 *    structurally identical scripts to the mainnet ones; only the
 *    bech32 HRP differs.
 *  - We fund the bcrt1q address on regtest via bitcoind RPC,
 *    build a CAT-21 PSBT using Network.Regtest, and ask Unisat
 *    to signPsbt(hex, {autoFinalized: true}).
 *  - Unisat's `formatOptionsToSignInputs` (verified via grep of
 *    background.js v1.7.15) decodes each input's scriptPubKey USING
 *    THE WALLET'S OWN networkType (mainnet) and compares to
 *    this.address. The script bytes carry no HRP info, so the
 *    derived address comes out as bc1q... — matching the wallet's
 *    bc1q address. Signing succeeds.
 *  - We broadcast the signed hex via local esplora (skipping
 *    Unisat's vendor-backend pushPsbt entirely).
 *  - Mine 1 block, fetch via esplora, parse as cat21.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/unisat');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');

// In regtest 1 BTC = 100M sats; fund with 0.001 BTC so the mint
// has plenty of headroom plus a meaningful change output.
const FUND_AMOUNT_BTC = 0.001;

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `unisat-mint-${name}.png`),
    fullPage: true,
  }).catch(() => undefined);
}

async function approveConnectPopup(ctx: BrowserContext, knownPages: Set<Page>): Promise<void> {
  const approval = await waitForApprovalPopup({
    context: ctx,
    knownPages,
    // Anchored on the CONTROL this helper clicks, with the URL as a cheap
    // pre-filter: a hash route matches while the popup is still a boot spinner.
    isApproval: approvalGate({
      url: /notification\.html#\/approval/,
      control: (p) => p.getByText(/^Connect$/).first(),
    }),
  });
  // Unisat uses styled div, not <button> — match by text.
  // UniSat closes the popup the moment it accepts the approval, so the close
  // is the proof the click landed.
  await clickApprovalAndRequireClose(approval.getByText(/^Connect$/).first(), approval, { label: 'UniSat connect popup' });
}

async function approveSignPopup(ctx: BrowserContext, knownPages: Set<Page>): Promise<void> {
  // The sign-PSBT approval surface is identified by the stable testid
  // `sign-psbt-button` on whichever chrome-extension page renders it.
  const approval = await waitForApprovalPopup({
    context: ctx,
    knownPages,
    isApproval: async (p) => {
      if (!p.url().startsWith('chrome-extension://')) return false;
      await p.getByTestId('sign-psbt-button')
        .waitFor({ state: 'visible' });
      return true;
    },
  });
  await shot(approval, '03a-sign-approval');
  // UniSat closes the sign popup the moment it accepts the click, so the close
  // is the proof the click landed.
  await clickApprovalAndRequireClose(approval.getByTestId('sign-psbt-button'), approval, { label: 'UniSat sign popup' });
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Unisat extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh unisat.`);
  }
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) {
    throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');
  }

  context = await launchWalletContext({
    wallet: 'unisat',
    extensionPath: EXT_PATH,
  });
  await installUnisatOfflineRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  const onboardPage = await context.newPage();
  await onboardUnisat(onboardPage, extensionId);
  await shot(onboardPage, '00-onboarded');
});

test.afterAll(async () => {
  await context?.close();
});

test('mint a cat21 on regtest via Unisat after a declined first try: build PSBT in SDK, sign in popup (mainnet wallet, regtest PSBT), broadcast via local esplora', async () => {

  // ─── Connect via SDK harness, get mainnet pubkey ────────────────
  const harness = await context.newPage();
  await harness.goto(harnessUrl(), { waitUntil: 'domcontentloaded' });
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
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] mainnet payment = ${wallet.paymentAddress}`);
  // BIP-84 m/84'/0'/0'/0/0 derivation of `abandon × 11 + about` on
  // mainnet. Pinned exactly so an extension upgrade that drifts the
  // default account/derivation index surfaces as a concrete diff
  // rather than passing on /^bc1q/.
  expect(wallet.paymentAddress).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');

  // ─── Derive the regtest address from the same pubkey ───────────
  // Unisat doesn't ship regtest; we synthesize the bcrt1q address
  // ourselves in the harness via @scure/btc-signer.p2wpkh on the
  // regtest network. Same script hash, different HRP.
  const regtest = await harness.evaluate(
    (pk: string) => window.ordpoolSdkHarness.deriveRegtestAddresses(pk),
    wallet.paymentPublicKey,
  );
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] regtest payment = ${regtest.paymentAddress}`);
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] regtest ordinals = ${regtest.ordinalsAddress}`);
  expect(regtest.paymentAddress).toMatch(/^bcrt1q/);
  expect(regtest.ordinalsAddress).toMatch(/^bcrt1p/);

  // ─── Fund the bcrt1q address from bitcoind ─────────────────────
  const fundTxid = rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', regtest.paymentAddress, String(FUND_AMOUNT_BTC)).trim();
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] funded ${regtest.paymentAddress} with ${FUND_AMOUNT_BTC} BTC in tx ${fundTxid}`);
  const newTip = mineBlocks(1);
  await waitForEsploraSync(newTip);

  const utxo = await waitForUtxoAt(regtest.paymentAddress, Math.round(FUND_AMOUNT_BTC * 1e8));
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] using UTXO ${utxo.txid}:${utxo.vout} value=${utxo.value}`);

  // ─── Build + sign mint PSBT via SDK + Unisat popup ─────────────
  const mint = {
    kind: 'mint' as const,
    walletType: 'unisat' as const,
    utxo: { txid: utxo.txid, vout: utxo.vout, value: utxo.value },
    paymentAddress: regtest.paymentAddress,
    paymentPublicKey: wallet.paymentPublicKey,
    recipientAddress: regtest.ordinalsAddress,
    feeSats: 1500,
  };

  // ─── Declined in the wallet: nothing is sent, the button works again ───
  const declineKnownPages = new Set(context.pages());
  const declinedPromise = harness.evaluate((args) => window.ordpoolSdkHarness.runDeclinedMint(args), mint);
  await declineSignPopup({ context, knownPages: declineKnownPages, wallet: 'unisat' });
  const { walletAnswer, ...declined } = await declinedPromise;
  console.log(`[unisat-mint] declined, the wallet answered ${JSON.stringify(walletAnswer)}`);
  expect(declined).toEqual({
    failureCode: 'wallet-declined',
    userMessage: 'The signature was declined in the wallet. Nothing was sent.',
    clickAgain: true,
  });

  // ─── The next try signs the same coin ──────────────────────────
  const signKnownPages = new Set(context.pages());
  const signedHexPromise = harness.evaluate((args) => window.ordpoolSdkHarness.runOperation(args), mint);
  await approveSignPopup(context, signKnownPages);
  const signed = await signedHexPromise;
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] signed tx hex (${signed.txHex.length} chars), broadcasting via local esplora…`);

  // ─── Broadcast via local esplora ───────────────────────────────
  const broadcastTxid = await postTx(signed.txHex);
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] broadcast txid = ${broadcastTxid}`);
  expect(broadcastTxid).toMatch(/^[0-9a-f]{64}$/);

  // ─── Confirm + verify via parser ───────────────────────────────
  const confirmedTip = mineBlocks(1);
  await waitForEsploraSync(confirmedTip);
  const esploraTx = await waitForTxConfirmed(broadcastTxid);
  // eslint-disable-next-line no-console
  console.log(`[unisat-mint] locktime=${esploraTx.locktime}  block_hash=${esploraTx.status.block_hash}`);
  expect(esploraTx.locktime).toBe(21);
  // The cat LANDED: vout[0] pays the recipient ordinals address at 546.
  assertCatLandsAtRecipient(esploraTx, regtest.ordinalsAddress);
  expect(esploraTx.status.block_hash).toBeTruthy();
  assertAllInputsSighashAll(esploraTx);

  // Cat-sat guard: every input's sequence MUST be >= 0xfffffffe (RBF-
  // final). A lower value would let a fee-bump replacement drop the
  // nLockTime=21 marker and kill the mint (no cat is produced) — the
  // 2024 Xverse-Accelerate mint-RBF incident this test suite exists
  // to prevent.
  for (const vin of esploraTx.vin) {
    expect(vin.sequence).toBeGreaterThanOrEqual(0xfffffffe);
  }

  const parsed = Cat21ParserService.parse(esploraTx);
  expect(parsed).not.toBeNull();
  expect(parsed!.type).toBe(DigitalArtifactType.Cat21);
  expect(parsed!.transactionId).toBe(broadcastTxid);
  expect(parsed!.getImage()).toMatch(/^<svg/);
});
