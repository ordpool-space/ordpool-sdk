/** Throwaway sellers and buyers with real coins, and the seller's page for a bid between them. */
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { buildCat21BidPsbt } from '../../src/cat21-bid/cat21-bid.helper';
import { Cat21AcceptBidOrchestrator, type AcceptBidSnapshot } from '../../src/cat21-bid/cat21-accept-bid-orchestrator';
import { parseCatId } from '../../src/cat21-core/cat-id';
import { inspectCatUtxoViaOrd } from '../../src/cat21-ord/inspect-cat-utxo';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { toPaymentAddress } from '../../src/wallet/address-types';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { esploraUrl, ordStockUrl, ordUrl, fundCommonSats, postTx, seedCatCoin, waitForUtxoAt, type CatCoinExtras } from './regtest-helpers';
import { openSendsWithoutNode } from '../../src/testing/open-sends';

const net = toScureNetwork(Network.Regtest);
export const VALUE_SATS = 100_000;
export const PRICE_SATS = 50_000;
export const catUtxoContent = {
  inspectCatUtxo: (o: string) => inspectCatUtxoViaOrd(o, { ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), esploraApiUrl: esploraUrl(), contentScan: SCAN_WITHOUT_PALINDROMES }),
};

type SellerCoin = (pub: Uint8Array) => { address?: string; script: Uint8Array };
export const P2PKH: SellerCoin = (pub) => btc.p2pkh(pub, net);
export const P2WPKH: SellerCoin = (pub) => btc.p2wpkh(pub, net);

const newKey = () => {
  const priv = secp256k1.utils.randomPrivateKey();
  return { priv, pub: secp256k1.getPublicKey(priv, true) };
};

interface BidTerms {
  /** The value the bid states for the seller's coin. Default: the one it has. */
  stated?: number;
  /** Default 21. */
  lockTime?: number;
  /** The sequence of the buyer's coin. Default: what the SDK's bid carries. */
  buyerSequence?: number;
  /** The value of output 0, where the cat lands. Default: the whole coin; what a smaller one leaves is added to the buyer's change. */
  catOutputSats?: number;
}

/** The server the page sends to and asks about its transactions. Default: esplora. */
interface SendsTo { url: string; send(txHex: string): Promise<string> }

/** A cat on a coin of VALUE_SATS with what `extras` adds to it, a funded buyer, the seller's page for a bid between them, and the seller's signature. */
export async function sellerAndBuyer(coinAt: SellerCoin, extras: CatCoinExtras = {}) {
  const seller = newKey();
  const buyer = newKey();
  const holder = coinAt(seller.pub);
  const paidTo = btc.p2wpkh(newKey().pub, net).address!;
  const seeded = await seedCatCoin({ ordinalsAddress: holder.address!, valueSats: VALUE_SATS, extras });
  const cat = { ...seeded, inscriptionId: seeded.cat.id, catNumber: seeded.cat.catNumber };
  const funding = btc.p2wpkh(buyer.pub, net);
  await fundCommonSats(funding.address!, 0.004);
  const coin = await waitForUtxoAt(funding.address!, 400_000);
  const receive = btc.p2tr(schnorr.getPublicKey(buyer.priv), undefined, net).address!;

  /** The bid as the buyer signed it, as base64. */
  const signedBid = ({ stated = VALUE_SATS, lockTime = 21, buyerSequence, catOutputSats = stated }: BidTerms = {}): string => {
    const built = btc.Transaction.fromPSBT(buildCat21BidPsbt({
      walletType: KnownOrdinalWalletType.xpub, network: Network.Regtest,
      sellerInput: { txid: cat.txid, vout: cat.vout, value: stated, scriptPubKey: holder.script },
      buyerInputs: [{ txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: funding.script }],
      destinations: { buyerReceiveAddress: receive, sellerPaymentAddress: paidTo, buyerChangeAddress: funding.address! },
      priceSats: PRICE_SATS, feeSats: 1_500,
    }).psbt, { allowUnknownInputs: true });
    // The builder writes lock time 21 only; a bid of another tool may carry any, so the terms go into a copy.
    const bid = new btc.Transaction({ version: 2, lockTime, allowUnknownInputs: true });
    bid.addInput(built.getInput(0));
    bid.addInput({ ...built.getInput(1), ...(buyerSequence === undefined ? {} : { sequence: buyerSequence }) });
    const left = BigInt(stated - catOutputSats);
    for (let i = 0; i < built.outputsLength; i++) {
      const output = built.getOutput(i);
      bid.addOutput({ ...output, amount: output.amount! + (i === 0 ? -left : i === 2 ? left : 0n) });
    }
    bid.signIdx(buyer.priv, 1, [btc.SigHash.ALL]);
    return base64.encode(bid.toPSBT());
  };

  /** The seller's page with this bid pasted, once it has read the coin or refused the bid. */
  const pageWith = async (bid: string, { url, send }: SendsTo = { url: esploraUrl(), send: postTx }) => {
    const o = new Cat21AcceptBidOrchestrator({
      openSends: openSendsWithoutNode(),
      catUtxoContent, network: Network.Regtest, txStatus: esploraTxStatus([url]),
      broadcast: async (h) => ({ txid: await send(h), channel: 'mempool' }),
    });
    const read = new Promise<AcceptBidSnapshot>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the coin was not read; last state ${o.getSnapshot().state}, ${o.getSnapshot().errorMessage}`)), 60_000);
      o.subscribe((s) => { if (s.catUtxoContent !== null || s.state === 'invalid' || s.state === 'error') { clearTimeout(timer); resolve(s); } });
    });
    await o.setWallet({ type: KnownOrdinalWalletType.xpub, ordinalsAddress: holder.address!, ordinalsPublicKey: hex.encode(seller.pub.slice(1)), paymentAddress: paidTo });
    o.setExpectedNames({ catIds: [parseCatId(cat.txid)], inscriptionIds: [] });
    o.setExpectedCatUtxo({ txid: cat.txid, vout: cat.vout });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(paidTo));
    o.setFloorPriceSats(PRICE_SATS);
    o.setPastedBid(bid);
    return { o, read: await read };
  };

  /** What the seller's wallet does with the bid it is handed. */
  const sellerSigns = async (unsigned: { base64: string }): Promise<string> => {
    const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true });
    tx.signIdx(seller.priv, 0, [btc.SigHash.ALL]);
    tx.finalize();
    return base64.encode(tx.toPSBT());
  };
  return { cat, coin, paidTo, receive, signedBid, pageWith, sellerSigns };
}
