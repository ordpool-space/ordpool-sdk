import { test, expect, type BrowserContext } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { buildCat21BidPsbt } from '../../../src/cat21-bid/cat21-bid.helper';
import { Network, toScureNetwork } from '../../../src/network';
import { KnownOrdinalWalletType } from '../../../src/wallet/wallet.service.types';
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
  waitForUtxoOf,
} from '../../regtest/regtest-helpers';
import { closeLeftoverExtensionPages } from '../approval-popup';
import { approveCat21WalletConnectPopup, approveCat21WalletSignPopup } from '../cat21wallet-sign-popup';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { launchWalletContext } from '../launch-wallet-context';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { onboardCat21Wallet } from '../onboard-cat21wallet';

/**
 * A bid accepted through the real CAT-21 wallet, on a cat whose coin also
 * carries a rare sat: the bid pays for the cat, and the sentence beside the box
 * names the rare sat too, so no seller hands it over unseen. Bid PSBT from the
 * SDK, signed by a buyer's raw key, popup and seller signature from the wallet,
 * bitcoind, esplora and both ords from the regtest stack.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');
const NET = toScureNetwork(Network.Regtest);

const BUYER_FUND_SATS = 100_000;
const PRICE_SATS = 50_000;
const BID_FEE_SATS = 1500;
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

test('the CAT-21 wallet names the rare sat beside the cat before a bid takes both', async () => {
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

  const buyerKey = secp256k1.utils.randomPrivateKey();
  const buyer = btc.p2wpkh(secp256k1.getPublicKey(buyerKey, true), NET);
  const buyerAddress = buyer.address;
  if (buyerAddress === undefined) throw new Error('no buyer address');
  await fundCommonSats(buyerAddress, BUYER_FUND_SATS / 1e8);
  const funding = await waitForUtxoAt(buyerAddress, BUYER_FUND_SATS);

  const bid = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Regtest,
    sellerInput: {
      txid,
      vout,
      value,
      scriptPubKey: btc.p2tr(Buffer.from(wallet.ordinalsPublicKey, 'hex'), undefined, NET).script,
    },
    buyerInputs: [{ txid: funding.txid, vout: funding.vout, value: funding.value, scriptPubKey: buyer.script }],
    destinations: {
      buyerReceiveAddress: buyerAddress,
      sellerPaymentAddress: wallet.paymentAddress,
      buyerChangeAddress: buyerAddress,
    },
    priceSats: PRICE_SATS,
    feeSats: BID_FEE_SATS,
  });
  const signedByBuyer = btc.Transaction.fromPSBT(bid.psbt);
  signedByBuyer.signIdx(buyerKey, 1, [btc.SigHash.ALL]);

  const beforeSigning = new Set(context.pages());
  const signing = harness.evaluate((args) => window.ordpoolSdkHarness.runOperation(args), {
    kind: 'acceptBid' as const,
    walletType: 'cat21wallet' as const,
    psbtHex: Buffer.from(signedByBuyer.toPSBT()).toString('hex'),
    ordinalsAddress: wallet.ordinalsAddress,
  });
  await approveCat21WalletSignPopup({
    context,
    knownPages: beforeSigning,
    screenshot: async (p) => {
      await p.screenshot({ path: path.resolve(RESULTS_DIR, 'cat21wallet-accept-bid-rare-sat-sign.png'), fullPage: true });
    },
    expectedSignAtIndex: 0,
    // The seller gets the price and the coin's own 10,000 sats back.
    assetStatement:
      `I give away Cat #${cat.catNumber} and the uncommon sat from block ${block} and the 10 000 sats they sit on to ` +
      `${buyerAddress.slice(0, 8)}…${buyerAddress.slice(-8)} for 60 000 sats.`,
  });
  const accepted = await signing;
  if (accepted.kind !== 'acceptBid') throw new Error('expected acceptBid result');

  const acceptTxid = await postTx(accepted.txHex);
  expect(acceptTxid, 'the wallet leaves the non-witness bytes alone').toBe(accepted.expectedTxid);
  await mineIndexed();
  await waitForTxConfirmed(acceptTxid);

  // The seller's side of the trade: the price and the coin's own sats.
  await waitForUtxoOf(wallet.paymentAddress, acceptTxid, PRICE_SATS + CAT_COIN_SATS);

  // Both arrive where the sentence said, each read from its own index.
  const moved = await waitForCatAtAddress(cat.id, buyerAddress);
  expect(moved.number).toBe(cat.catNumber);
  expect(moved.value).toBe(CAT_COIN_SATS);
  const place = await getStockOrdSatPlace(rareSat.sat);
  expect(place.satpoint).toBe(`${acceptTxid}:0:${RARE_SAT_AT}`);
  expect(place.address).toBe(buyerAddress);
});
