/**
 * @test-kind unit
 * Real:   Cat21AcceptBidOrchestrator, acceptBid, the watch-only signer that hands a PSBT out, the bid builder and
 *         validator, a buyer's signature, previous transactions built here
 * Faked:  the read of the seller's coin, the person at the wallet, the sending
 * Proves: a bid is accepted at the value the ords name for the seller's coin and at no other: one that states another
 *         value, or a coin whose value is not known, is refused before a wallet is asked
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0 } from '@scure/btc-signer/psbt';

import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { describeTxFailure, isSurelyUnsent } from '../cat21-broadcast/tx-failure-message.js';
import { transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { acceptBid } from './accept-bid.core.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import type { CatUtxoContent, CatUtxoContentPort } from './cat-utxo-content.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const SELLER = new Uint8Array(32).fill(2);
const BUYER = new Uint8Array(32).fill(1);
const SELLER_PUB = secp256k1.getPublicKey(SELLER, true);
const BUYER_PUB = secp256k1.getPublicKey(BUYER, true);
const PAID_TO = btc.p2wpkh(SELLER_PUB, btc.NETWORK).address!;
const BUYER_ADDRESS = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const PRICE = 21_000;
const VALUE = 100_000;
const SENTENCE = 'This bid states a wrong value for your coin, so nothing was signed.';

const COINS = { P2PKH: btc.p2pkh(SELLER_PUB, btc.NETWORK), P2WPKH: btc.p2wpkh(SELLER_PUB, btc.NETWORK) };
type Kind = keyof typeof COINS;

/** The bid with `transactionHex` as the previous transaction of input 0, next to what input 0 states already. */
function carrying(psbt: Uint8Array, transactionHex: string): Uint8Array {
  const raw = RawPSBTV0.decode(psbt);
  const previous = btc.RawTx.decode(hex.decode(transactionHex));
  raw.inputs[0] = { ...raw.inputs[0], nonWitnessUtxo: { ...previous, segwitFlag: previous.segwitFlag, witnesses: previous.witnesses } };
  return RawPSBTV0.encode(raw);
}

/** A bid of PRICE on the seller's coin, which holds VALUE sats, stating `stated` for it. */
function bidStating(kind: Kind, stated: number, withPrevious: boolean) {
  const { script } = COINS[kind];
  const previous = transactionPaying([{ script, amount: BigInt(VALUE) }]);
  const built = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
    sellerInput: { txid: previous.txid, vout: 0, value: stated, scriptPubKey: script },
    buyerInputs: [prepareBidBuyerInput({
      utxo: { txid: 'b'.repeat(64), vout: 0, value: 400_000, status: { confirmed: true } },
      paymentPublicKey: BUYER_PUB, paymentAddress: BUYER_ADDRESS, isSimulation: false, network: Network.Mainnet,
    })],
    destinations: { buyerReceiveAddress: btc.p2tr(schnorr.getPublicKey(BUYER), undefined, btc.NETWORK).address!, sellerPaymentAddress: PAID_TO, buyerChangeAddress: BUYER_ADDRESS },
    priceSats: PRICE, feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER, 1);
  return { psbt: withPrevious ? carrying(tx.toPSBT(), previous.transactionHex) : tx.toPSBT(), cat: { txid: previous.txid, vout: 0 } };
}
type Bid = ReturnType<typeof bidStating>;

const reads = (valueSats: number | null | undefined): CatUtxoContentPort => ({
  inspectCatUtxo: async (o): Promise<CatUtxoContent> => ({ ...await oneCatUtxoPort.inspectCatUtxo(o), valueSats }),
});

function setUp() {
  const calls = { asked: 0, sent: [] as string[] };
  return {
    calls,
    /** The person at the wallet outside the browser: counts the request and gives nothing back. */
    prompt: async (): Promise<string> => { calls.asked++; throw new Error('handed out'); },
    send: async (h: string) => { calls.sent.push(h); return { txid: 't', channel: 'mempool' as const }; },
  };
}
const tick = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

async function page(kind: Kind, bid: Bid, catUtxoContent: CatUtxoContentPort) {
  const { calls, prompt, send } = setUp();
  const o = new Cat21AcceptBidOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent, broadcast: send, txStatus: async () => 'missing', network: Network.Mainnet });
  await o.setWallet({ type: KnownOrdinalWalletType.xpub, ordinalsAddress: COINS[kind].address!, ordinalsPublicKey: hex.encode(SELLER_PUB.slice(1)), paymentAddress: PAID_TO });
  o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
  o.setExpectedCatUtxo(bid.cat);
  o.setExpectedSellerPaymentAddress(toPaymentAddress(PAID_TO));
  o.setFloorPriceSats(PRICE);
  o.setPastedBid(base64.encode(bid.psbt));
  await tick();
  return { o, calls, prompt };
}

function core(kind: Kind, bid: Bid, catUtxoContent: CatUtxoContentPort) {
  const { calls, prompt, send } = setUp();
  const done = acceptBid({
    walletType: KnownOrdinalWalletType.xpub, network: Network.Mainnet, ordinalsAddress: COINS[kind].address!, ordinalsPublicKey: hex.encode(SELLER_PUB.slice(1)),
    bidPsbt: bid.psbt, expectedSellerUtxo: bid.cat, expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [],
    floorPriceSats: PRICE, expectedSellerPaymentAddress: toPaymentAddress(PAID_TO),
  }, { catUtxoContent, broadcast: { broadcast: send }, promptForSignedPsbt: prompt });
  return { done, calls };
}

const NOTHING = { asked: 0, sent: [] };
const CASES: Array<[Kind, string, boolean]> = [
  ['P2PKH', 'alone', false], ['P2PKH', 'with the previous transaction', true],
  ['P2WPKH', 'alone', false], ['P2WPKH', 'with the previous transaction', true],
];

describe.each(CASES)('a bid on a %s coin, its value stated %s', (kind, _how, withPrevious) => {
  it('another value than the coin has: the page refuses the bid and shows no price', async () => {
    const { o, calls, prompt } = await page(kind, bidStating(kind, 546, withPrevious), reads(VALUE));
    const s = o.getSnapshot();
    expect(s).toMatchObject({ state: 'invalid', failureCode: 'bid-value-differs', userMessage: SENTENCE, preview: null, catUtxoContent: null, assetConsentRequest: null, validationResult: { ok: false, reason: 'wrong-seller-input-value' } });
    await expect(o.acceptBid(prompt)).rejects.toThrow('No validated bid to accept');
    expect(calls).toEqual(NOTHING);
  });

  it('another value than the coin has: the core refuses before the wallet is asked', async () => {
    const { done, calls } = core(kind, bidStating(kind, 546, withPrevious), reads(VALUE));
    await expect(done).rejects.toMatchObject({ code: 'bid-value-differs', message: SENTENCE });
    expect(calls).toEqual(NOTHING);
  });

  it('the coin\'s own value: the page shows the price and hands the bid to the wallet', async () => {
    const { o, calls, prompt } = await page(kind, bidStating(kind, VALUE, withPrevious), reads(VALUE));
    expect(o.getSnapshot()).toMatchObject({ state: 'parsed', failureCode: null, preview: { pricePaidSats: PRICE, sellerInputValueSats: VALUE }, catUtxoContent: { valueSats: VALUE } });
    await expect(o.acceptBid(prompt)).rejects.toThrow('handed out');
    expect(calls).toEqual({ asked: 1, sent: [] });
  });
});

it('the value stated matches the coin, the previous transaction says another: refused', async () => {
  const bid = bidStating('P2WPKH', VALUE, false);
  const other = transactionPaying([{ script: COINS.P2WPKH.script, amount: 546n }]);
  const { done, calls } = core('P2WPKH', { ...bid, psbt: carrying(bid.psbt, other.transactionHex) }, reads(VALUE));
  await expect(done).rejects.toMatchObject({ code: 'bid-value-differs', message: SENTENCE });
  expect(calls).toEqual(NOTHING);
});

describe('the value of the coin is not known', () => {
  const bid = bidStating('P2WPKH', VALUE, false);
  const failing: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('socket hang up'); } };
  const UNKNOWN: Array<[string, CatUtxoContentPort]> = [['the ords name none', reads(null)], ['the read leaves it out', reads(undefined)], ['the read fails', failing]];

  it.each(UNKNOWN)('%s: the page asks for another try, asks no confirmation and hands nothing out', async (_what, port) => {
    const { o, calls, prompt } = await page('P2WPKH', bid, port);
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'cat-utxo-refused', userMessage: 'This coin could not be read, so it cannot be moved safely. Try again.', assetConsentRequest: null });
    await expect(o.acceptBid(prompt)).rejects.toThrow('No validated bid to accept');
    expect(calls).toEqual(NOTHING);
  });

  it.each(UNKNOWN)('%s: the core refuses before the wallet is asked', async (_what, port) => {
    const { done, calls } = core('P2WPKH', bid, port);
    await expect(done).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason: 'content-unknown' });
    expect(calls).toEqual(NOTHING);
  });

  it('while the read has not answered, accepting asks no wallet; once it names another value, it is refused', async () => {
    const waiting: Array<(c: CatUtxoContent) => void> = [];
    const { o, calls, prompt } = await page('P2WPKH', bid, { inspectCatUtxo: () => new Promise((resolve) => { waiting.push(resolve); }) });
    const accepting = o.acceptBid(prompt).then(() => 'accepted', (e: { code?: string }) => e.code);
    await tick();
    expect({ content: o.getSnapshot().catUtxoContent, calls }).toEqual({ content: null, calls: NOTHING });
    const content = await reads(VALUE + 1).inspectCatUtxo('');
    for (const answer of waiting) answer(content);
    expect(await accepting).toBe('bid-value-differs');
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'bid-value-differs', userMessage: SENTENCE });
    expect(calls).toEqual(NOTHING);
  });
});

it('the refusal says for sure that nothing was sent, unless this transaction went out before', () => {
  const { code } = describeTxFailure(SENTENCE);
  expect({ code, first: isSurelyUnsent(code, { sentBefore: false }), again: isSurelyUnsent(code, { sentBefore: true }) })
    .toEqual({ code: 'bid-value-differs', first: true, again: false });
});
