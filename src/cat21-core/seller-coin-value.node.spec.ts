/**
 * @test-kind unit
 * Real:   Cat21AcceptBidOrchestrator, acceptBid, the watch-only signer that hands a PSBT out, the bid builder and
 *         validator, a buyer's signature, previous transactions built here
 * Faked:  the read of the seller's coin, the person at the wallet, the sending; for the repeated read the clock and `document`
 * Proves: a bid is accepted at the value the ords name for the seller's coin and at no other: one that states another
 *         value, or a coin whose value is not known, is refused before a wallet is asked. A coin that could not be
 *         read is read again on its own while somebody looks, and the button stays off until it is read
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0 } from '@scure/btc-signer/psbt';

import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { describeTxFailure, isSurelyUnsent } from '../cat21-broadcast/tx-failure-message.js';
import { transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { acceptBid } from './accept-bid.core.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import type { CatUtxoContent, CatUtxoContentPort } from './cat-utxo-content.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { READ_AGAIN_FIRST_MS, READ_AGAIN_MAX_MS } from './read-again.js';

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

describe('the first read of the coin fails', () => {
  const UNREAD = { state: 'error', failureCode: 'cat-utxo-refused', userMessage: 'This coin could not be read, so it cannot be moved safely. Try again.', catUtxoContent: null, assetConsentRequest: null };
  const READ = { state: 'parsed', failureCode: null, userMessage: null, errorMessage: null, catUtxoContent: { valueSats: VALUE }, preview: { pricePaidSats: PRICE } };
  const bid = bidStating('P2WPKH', VALUE, false);
  let screen: EventTarget & { visibilityState: string };
  const show = (state: 'visible' | 'hidden') => { screen.visibilityState = state; screen.dispatchEvent(new Event('visibilitychange')); };
  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    jest.useFakeTimers();
    screen = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: screen });
  });
  afterEach(() => {
    jest.useRealTimers();
    Reflect.deleteProperty(globalThis, 'document');
  });

  /** The page with a pasted bid; without `answer` its coin cannot be read. `index.reads` counts from then on. */
  async function unread(answer: CatUtxoContentPort | null = null) {
    const index = { reads: 0, answer };
    const port: CatUtxoContentPort = {
      inspectCatUtxo: async (o) => {
        index.reads++;
        if (index.answer === null) throw new Error('socket hang up');
        return index.answer.inspectCatUtxo(o);
      },
    };
    const opening = page('P2WPKH', bid, port);
    await pass(0);
    const { o, calls, prompt } = await opening;
    index.reads = 0;
    return { o, calls, prompt, index, leave: o.subscribe(() => undefined) };
  }

  it('it is read again after a while; the sentence and the closed button stay until it is read, then the bid can be accepted', async () => {
    const { o, calls, prompt, index } = await unread();
    const states: string[] = [];
    o.subscribe((s) => states.push(s.state));
    expect(o.getSnapshot()).toMatchObject(UNREAD);
    await expect(o.acceptBid(prompt)).rejects.toThrow('No validated bid to accept');

    await pass(READ_AGAIN_FIRST_MS - 1);
    expect(index.reads).toBe(0);
    await pass(1);
    expect(index.reads).toBe(1);
    expect(o.getSnapshot()).toMatchObject(UNREAD);
    await expect(o.acceptBid(prompt)).rejects.toThrow('No validated bid to accept');
    expect([...new Set(states)]).toEqual(['error']);
    expect(calls).toEqual(NOTHING);

    index.answer = reads(VALUE);
    await pass(2 * READ_AGAIN_FIRST_MS);
    expect(index.reads).toBe(2);
    expect(o.getSnapshot()).toMatchObject(READ);
    await expect(o.acceptBid(prompt)).rejects.toThrow('handed out');
    expect(calls).toEqual({ asked: 1, sent: [] });
  });

  const AGAIN: Array<[string, () => Promise<CatUtxoContent>, string]> = [
    ['the index answers 503', async () => { throw new OrdHttpStatusError('ord answered 503', 503, 'http://ord/output'); }, 'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.'],
    ['the index is behind', async () => ({ ...await reads(VALUE).inspectCatUtxo(''), indexed: false }), 'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.'],
    ['the ords name no value', () => reads(null).inspectCatUtxo(''), UNREAD.userMessage],
  ];
  it.each(AGAIN)('%s: the sentence says to try again, and it is read again', async (_what, inspectCatUtxo, userMessage) => {
    const { o, index } = await unread({ inspectCatUtxo });
    expect(o.getSnapshot()).toMatchObject({ ...UNREAD, userMessage: keepNumbersOnOneLine(userMessage) });
    await pass(READ_AGAIN_FIRST_MS);
    expect(index.reads).toBe(1);
  });

  const FINAL: Array<[string, (c: CatUtxoContent) => CatUtxoContent, string]> = [
    ['the coin is already spent', (c) => ({ ...c, spent: true }), 'The coin this bid asks for has already been spent, so the bid cannot be accepted.'],
    ['nothing is on the coin', (c) => ({ ...c, assets: [] }), 'This coin carries no cat and no inscription.'],
  ];
  it.each(FINAL)('%s: that is an answer, so nothing is asked again', async (_what, change, userMessage) => {
    const { o, index } = await unread({ inspectCatUtxo: async (at) => change(await reads(VALUE).inspectCatUtxo(at)) });
    expect(o.getSnapshot()).toMatchObject({ state: 'error', userMessage, catUtxoContent: null });
    await pass(10 * READ_AGAIN_MAX_MS);
    expect(index.reads).toBe(0);
  });

  it('each wait is twice as long as the one before, up to four minutes', async () => {
    const { index } = await unread();
    const waits: number[] = [];
    for (let n = 1, waited = 0; n <= 6; waited += 1_000) {
      if (index.reads === n) { waits.push(waited); waited = 0; n++; }
      await pass(1_000);
    }
    expect(waits).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 240_000]);
    expect(READ_AGAIN_MAX_MS).toBe(240_000);
  });

  it('once it is read, nothing is asked again', async () => {
    const { o, index } = await unread();
    index.answer = reads(VALUE);
    await pass(READ_AGAIN_FIRST_MS);
    expect(o.getSnapshot()).toMatchObject(READ);
    await pass(10 * READ_AGAIN_MAX_MS);
    expect(index.reads).toBe(1);
  });

  it('the coin turns out to have another value: the bid is refused and nothing is asked again', async () => {
    const { o, index } = await unread();
    index.answer = reads(VALUE + 1);
    await pass(READ_AGAIN_FIRST_MS);
    expect(o.getSnapshot()).toMatchObject({ state: 'invalid', failureCode: 'bid-value-differs', userMessage: SENTENCE, preview: null });
    await pass(10 * READ_AGAIN_MAX_MS);
    expect(index.reads).toBe(1);
  });

  it('nobody listens: nothing is asked; the next listener is served at once', async () => {
    const { o, index, leave } = await unread();
    leave();
    await pass(10 * READ_AGAIN_FIRST_MS);
    expect(index.reads).toBe(0);
    o.subscribe(() => undefined);
    await pass(0);
    expect(index.reads).toBe(1);
  });

  it('one of two listeners leaves: it is still read again', async () => {
    const { o, index, leave } = await unread();
    o.subscribe(() => undefined);
    leave();
    await pass(READ_AGAIN_FIRST_MS);
    expect(index.reads).toBe(1);
  });

  it('the page is hidden: nothing is asked; shown again, it is served at once', async () => {
    const { index } = await unread();
    show('hidden');
    await pass(10 * READ_AGAIN_FIRST_MS);
    expect(index.reads).toBe(0);
    show('visible');
    await pass(0);
    expect(index.reads).toBe(1);
  });

  it('the form is emptied: nothing is asked again', async () => {
    const { o, index } = await unread();
    o.reset();
    await pass(10 * READ_AGAIN_MAX_MS);
    expect(index.reads).toBe(0);
    expect(o.getSnapshot()).toMatchObject({ state: 'idle', userMessage: null, pastedBid: null });
  });

  it('the form is emptied while it is read again: the late answer changes nothing', async () => {
    const { o, index } = await unread();
    const waiting: Array<(c: CatUtxoContent) => void> = [];
    index.answer = { inspectCatUtxo: () => new Promise((resolve) => { waiting.push(resolve); }) };
    await pass(READ_AGAIN_FIRST_MS);
    expect(waiting).toHaveLength(1);
    o.reset();
    waiting[0](await reads(VALUE).inspectCatUtxo(''));
    await pass(0);
    expect(o.getSnapshot()).toMatchObject({ state: 'idle', catUtxoContent: null, preview: null });
  });

  it('the price floor changes: it is read at once, and the wait starts anew', async () => {
    const { o, index } = await unread();
    await pass(READ_AGAIN_FIRST_MS - 1);
    o.setFloorPriceSats(PRICE - 1);
    await pass(0);
    expect(index.reads).toBe(1);
    await pass(READ_AGAIN_FIRST_MS - 1);
    expect(index.reads).toBe(1);
    await pass(1);
    expect(index.reads).toBe(2);
  });
});
