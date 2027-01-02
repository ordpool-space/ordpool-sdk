import { test, expect, type BrowserContext } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../../../src/network';
import {
  fundCommonSats,
  getStockOrdSatPlace,
  harnessUrl,
  mineIndexed,
  postTx,
  seedCatCoin,
  waitForCatAtAddress,
  waitForTxConfirmed,
  waitForUtxoAt,
} from '../../regtest/regtest-helpers';
import { closeLeftoverExtensionPages } from '../approval-popup';
import { approveCat21WalletConnectPopup, approveCat21WalletSignPopup } from '../cat21wallet-sign-popup';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { launchWalletContext } from '../launch-wallet-context';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { onboardCat21Wallet } from '../onboard-cat21wallet';

/**
 * A cat whose coin also carries a rare sat, given away through the real CAT-21
 * wallet: the sentence beside the box names both, so nobody hands over a rare
 * sat unseen. Transfer PSBT from the SDK, popup and signature from the wallet,
 * bitcoind, esplora and both ords from the regtest stack.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');
const NET = toScureNetwork(Network.Regtest);

const FUND_SATS = 100_000;
const TRANSFER_FEE_SATS = 1500;
const CAT_COIN_SATS = 10_000;
/** The coin's last sat, so no sat of the seeded block start follows it into the coin. */
const RARE_SAT_AT = CAT_COIN_SATS - 1;

let context: BrowserContext;

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Cat21 Wallet extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh cat21wallet.`);
  }
  context = await launchWalletContext({ wallet: 'cat21wallet', extensionPath: EXT_PATH });
  await installLeatherOfflineRoutes(context);
  await installCat21WalletOrdRoutes(context);
  await installCat21WalletApiRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await onboardCat21Wallet(await context.newPage(), worker.url().split('/')[2]);
});

test.afterAll(async () => {
  await context?.close();
});

test('the CAT-21 wallet names the rare sat beside the cat before both are given away', async () => {
  const harness = await context.newPage();
  await harness.goto(harnessUrl(), { waitUntil: 'domcontentloaded' });
  await harness.waitForFunction(
    () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
    undefined,
  );
  const beforeConnect = new Set(context.pages());
  const connecting = harness.evaluate(() => window.ordpoolSdkHarness.connectCat21Wallet('regtest'));
  await approveCat21WalletConnectPopup(context, beforeConnect);
  const wallet = await connecting;
  await closeLeftoverExtensionPages(context, beforeConnect);

  const { txid, vout, value, cat, rareSat } = await seedCatCoin({
    ordinalsAddress: wallet.ordinalsAddress,
    valueSats: CAT_COIN_SATS,
    extras: { rareSatAt: RARE_SAT_AT },
  });
  if (rareSat === null) throw new Error('seedCatCoin put no rare sat on the coin');
  // ord's own word for the sat, so the sentence is not checked against the SDK's.
  const { block, rarity } = await getStockOrdSatPlace(rareSat.sat);
  expect(rarity).toBe('uncommon');
  await fundCommonSats(wallet.paymentAddress, FUND_SATS / 1e8);
  const funding = await waitForUtxoAt(wallet.paymentAddress, FUND_SATS);

  const catScript = btc.p2tr(Buffer.from(wallet.ordinalsPublicKey, 'hex'), undefined, NET).script;
  const fundingScript = btc.p2wpkh(Buffer.from(wallet.paymentPublicKey, 'hex'), NET).script;
  const destination = btc.p2wpkh(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true), NET).address;
  if (destination === undefined) throw new Error('no destination address');

  const beforeSigning = new Set(context.pages());
  const signing = harness.evaluate((args) => window.ordpoolSdkHarness.runOperation(args), {
    kind: 'transfer' as const,
    walletType: 'cat21wallet' as const,
    catInput: {
      txid,
      vout,
      value,
      scriptPubKeyHex: Buffer.from(catScript).toString('hex'),
      tapInternalKeyHex: wallet.ordinalsPublicKey,
    },
    fundingInputs: [{
      txid: funding.txid,
      vout: funding.vout,
      value: funding.value,
      scriptPubKeyHex: Buffer.from(fundingScript).toString('hex'),
    }],
    ordinalsAddress: wallet.ordinalsAddress,
    paymentAddress: wallet.paymentAddress,
    recipientAddress: destination,
    senderChangeAddress: wallet.paymentAddress,
    feeSats: TRANSFER_FEE_SATS,
  });
  await approveCat21WalletSignPopup({
    context,
    knownPages: beforeSigning,
    screenshot: async (p) => {
      await p.screenshot({ path: path.resolve(RESULTS_DIR, 'cat21wallet-transfer-rare-sat-sign.png'), fullPage: true });
    },
    expectedSignAtIndex: [0, 1],
    assetStatement:
      `I give away Cat #${cat.catNumber} and the uncommon sat from block ${block} and the 10 000 sats they sit on to ` +
      `${destination.slice(0, 8)}…${destination.slice(-8)}.`,
  });
  const transferred = await signing;
  if (transferred.kind !== 'transfer') throw new Error('expected transfer result');

  const transferTxid = await postTx(transferred.txHex);
  expect(transferTxid, 'the wallet leaves the non-witness bytes alone').toBe(transferred.expectedTxid);
  await mineIndexed();
  await waitForTxConfirmed(transferTxid);

  // Both arrive where the sentence said, each read from its own index.
  const moved = await waitForCatAtAddress(cat.id, destination);
  expect(moved.number).toBe(cat.catNumber);
  expect(moved.value).toBe(CAT_COIN_SATS);
  const place = await getStockOrdSatPlace(rareSat.sat);
  expect(place.satpoint).toBe(`${transferTxid}:0:${RARE_SAT_AT}`);
  expect(place.address).toBe(destination);
});
