import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';

import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BidPsbt, previewCat21Bid, validateCat21BidPsbt } from './cat21-bid.helper.js';
import { prepareBidBuyerInput } from './cat21-bid-input-adapter.js';
import {
  AcceptBidOrchestratorDeps,
  AcceptBidSnapshot,
  AcceptBidWalletContext,
  Cat21AcceptBidOrchestrator,
} from './cat21-accept-bid-orchestrator.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { OUTPOINT_SPENT_SENTENCES } from '../cat21-core/cat-utxo-content.js';
import { forgetOwnSpendsForTests, rememberOwnSpend, startSending } from '../cat21-core/own-spends.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

// Node unit test. Builds a REAL buyer-signed bid so the paste
// reaches `parsed`. Pins the framework-agnostic accept-bid orchestration:
// decode + validate state machine, the form-incomplete gate, and acceptBid()'s
// pre-signing guards. The signer happy-path needs a browser wallet provider.
// NOTE: the wallet-matrix accept-bid specs drive validateCat21BidPsbt
// + the signer methods DIRECTLY, not this orchestrator — no e2e composes
// build → orchestrator → signer today. The orchestrator's own compose step
// is covered only by this unit spec.

const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;

const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;

const CAT = { txid: 'a'.repeat(64), vout: 2, value: 546 };
const PRICE = 21_000;

/**
 * `catLandingSats` sizes output 0 apart from the seller's coin, as a buyer may
 * (the rest goes to the fee). `output1Sats` rewrites the seller's payment
 * before the buyer signs.
 */
function buildBidBase64(catLandingSats?: number, output1Sats?: number): string {
  const buyerInput = prepareBidBuyerInput({
    utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: BUYER_PUB,
    paymentAddress: BUYER_PAYMENT,
    isSimulation: false,
    network: Network.Mainnet,
  });
  const built = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { txid: CAT.txid, vout: CAT.vout, value: CAT.value, scriptPubKey: SELLER_P2TR.script },
    buyerInputs: [buyerInput],
    destinations: {
      buyerReceiveAddress: BUYER_RECEIVE,
      sellerPaymentAddress: SELLER_PAYMENT,
      buyerChangeAddress: BUYER_PAYMENT,
    },
    priceSats: PRICE,
    // Also covers a cat landing on 3,000 sats, which no other output makes up for.
    feeSats: 4_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  if (catLandingSats !== undefined) tx.updateOutput(0, { amount: BigInt(catLandingSats) });
  if (output1Sats !== undefined) tx.updateOutput(1, { amount: BigInt(output1Sats) });
  tx.signIdx(BUYER_PRIV, 1);
  return base64.encode(tx.toPSBT());
}

const wallet: AcceptBidWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
  paymentAddress: SELLER_PAYMENT,
};

const deps = (over: Partial<AcceptBidOrchestratorDeps> = {}): AcceptBidOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: oneCatUtxoPort,
  broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }),
  txStatus: async () => 'missing',
  network: Network.Mainnet,
  ...over,
});

/** Set the seller's intent so the validator runs (cat + payout address + floor). */
function fillIntent(o: Cat21AcceptBidOrchestrator): void {
  o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
  o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
  o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
  o.setFloorPriceSats(PRICE);
}

describe('Cat21AcceptBidOrchestrator (framework-agnostic)', () => {
  it('starts idle', () => {
    expect(new Cat21AcceptBidOrchestrator(deps()).getSnapshot().state).toBe('idle');
  });

  describe('the cat has left with a transaction of this page', () => {
    const moved = () => {
      const tx = new btc.Transaction();
      tx.addInput({ txid: CAT.txid, index: CAT.vout });
      tx.addOutput({ script: SELLER_P2TR.script, amount: 546n });
      tx.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
      return tx.hex;
    };
    const SPENT = { state: 'error', failureCode: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.accept, acceptRefusal: null, catUtxoContent: null };
    const pasted = async (reads: () => void = () => {}) => {
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async (outpoint) => { reads(); return oneCatUtxoPort.inspectCatUtxo(outpoint); } } }));
      await o.setWallet(wallet);
      fillIntent(o);
      o.setPastedBid(buildBidBase64());
      await new Promise((resolve) => setTimeout(resolve, 0));
      return o.getSnapshot();
    };
    afterEach(() => forgetOwnSpendsForTests());

    it('refused once the bid is pasted, before any click, although the server calls the coin free', async () => {
      rememberOwnSpend(moved());
      const reads = jest.fn();
      expect(await pasted(reads)).toMatchObject(SPENT);
      expect(reads).toHaveBeenCalledTimes(0);
    });

    it('also when it leaves while its coin is read', async () => {
      expect(await pasted(() => rememberOwnSpend(moved()))).toMatchObject(SPENT);
    });

    it('a transaction still being sent has no known outcome, and the bid is not refused for it', async () => {
      const { end } = startSending(moved());
      const s = await pasted();
      end();
      expect([s.state, s.failureCode, s.catUtxoContent !== null]).toEqual(['parsed', null, true]);
    });
  });

  it('garbage paste => invalid with malformed reason', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    fillIntent(o);
    o.setPastedBid('not-a-psbt');
    const s = o.getSnapshot();
    expect(s.state).toBe('invalid');
    expect(s.validationResult?.ok).toBe(false);
  });

  it('garbage paste => the sentence is about the bid, not a failed transaction', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    fillIntent(o);
    o.setPastedBid('not-a-psbt');
    const s = o.getSnapshot();
    expect({ userMessage: s.userMessage, failureCode: s.failureCode, hasRaw: s.errorMessage !== null }).toEqual({
      userMessage: 'This is not a valid bid. Check that you pasted the whole bid, then try again.',
      failureCode: 'bid-unreadable',
      hasRaw: true,
    });
  });

  it('oversize paste => invalid before decoding', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    fillIntent(o);
    o.setPastedBid('cHNidP'.padEnd(Cat21AcceptBidOrchestrator.MAX_PASTED_BID_BYTES + 1, 'A'));
    expect(o.getSnapshot().state).toBe('invalid');
    expect(o.getSnapshot().errorMessage).toMatch(/too large/);
    expect(o.getSnapshot().failureCode).toBe('bid-unreadable');
  });

  it('form incomplete (no floor/cat/addr) => stays idle, never validates', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setPastedBid(buildBidBase64());
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().validationResult).toBeNull();
  });

  it('valid buyer-signed bid + full intent => parsed with the paid price', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    fillIntent(o);
    o.setPastedBid(buildBidBase64());
    const s = o.getSnapshot();
    expect(s.state).toBe('parsed');
    expect(s.preview?.pricePaidSats).toBe(PRICE);
    expect(s.preview?.catUtxo.txid).toBe(CAT.txid);
    // The builder preserves the seller's coin at output 0, so both read the cat's 546.
    expect([s.preview?.postageSats, s.preview?.sellerInputValueSats]).toEqual([546, 546]);
  });

  it('previews the seller input value apart from output 0 when the buyer lands the cat on 400 sats', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    fillIntent(o);
    o.setPastedBid(buildBidBase64(400));
    const s = o.getSnapshot();
    expect([s.state, s.preview?.pricePaidSats, s.preview?.postageSats, s.preview?.sellerInputValueSats]).toEqual(['parsed', PRICE, 400, 546]);
  });

  it('floor above the bid price => invalid (wrong-price)', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
    o.setFloorPriceSats(PRICE + 1);
    o.setPastedBid(buildBidBase64());
    const s = o.getSnapshot();
    expect(s.state).toBe('invalid');
    expect(s.validationResult?.ok).toBe(false);
  });

  it('acceptBid() guards: no wallet / no validated bid', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    await expect(o.acceptBid()).rejects.toThrow('No wallet connected');
    o.setWallet(wallet);
    await expect(o.acceptBid()).rejects.toThrow('No validated bid to accept');
  });

  it('subscribe fires immediately then on change; unsubscribe stops it', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    const seen: string[] = [];
    const unsub = o.subscribe((s) => seen.push(s.state));
    expect(seen).toEqual(['idle']);
    fillIntent(o);
    o.setPastedBid(buildBidBase64());
    expect(seen).toContain('parsed');
    const n = seen.length;
    unsub();
    o.reset();
    expect(seen).toHaveLength(n);
  });

  it('a wallet swap resets state + outcome fields, not just the form', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedBid(buildBidBase64());
    expect(o.getSnapshot().state).toBe('parsed');
    // Swap to a different seller wallet (different ordinals address).
    const otherOrdinals = btc.p2tr(new Uint8Array(32).fill(7), undefined, btc.NETWORK).address!;
    o.setWallet({ ...wallet, ordinalsAddress: otherOrdinals });
    const s = o.getSnapshot();
    expect(s.state).toBe('idle');
    expect(s.preview).toBeNull();
    expect(s.successTxId).toBeNull();
    expect(s.errorMessage).toBeNull();
  });

  it('disableFloorGate keeps floor 0 across reset; a bot consumer re-requires an explicit floor', () => {
    const human = new Cat21AcceptBidOrchestrator(deps());
    human.setWallet(wallet);
    human.disableFloorGate();
    expect(human.getSnapshot().floorPriceSats).toBe(0);
    human.reset();
    expect(human.getSnapshot().floorPriceSats).toBe(0); // opt-out persists

    const bot = new Cat21AcceptBidOrchestrator(deps());
    bot.setWallet(wallet);
    bot.setFloorPriceSats(21_000);
    bot.reset();
    expect(bot.getSnapshot().floorPriceSats).toBeNull(); // the "explicit floor" gate re-arms
  });

  it('reset() returns to idle', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedBid(buildBidBase64());
    expect(o.getSnapshot().state).toBe('parsed');
    o.reset();
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().preview).toBeNull();
  });

  it('acceptBid() drives state:error when the wallet signer is unavailable', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedBid(buildBidBase64());
    expect(o.getSnapshot().state).toBe('parsed');
    // Valid parsed bid -> passes the guards, reaches the seller signer, which
    // has no browser provider in node -> the catch arm must fire.
    await expect(o.acceptBid()).rejects.toThrow();
    expect(o.getSnapshot().state).toBe('error');
  });
});

describe('setWallet identity is the full context, not one address', () => {
  // Two wallets restored from one seed report the SAME ordinals address with a
  // different type and a different ordinalsPublicKey, and that pubkey is the
  // taproot internal key for input 0, the input that hands over the cat.
  const xverse = {
    type: KnownOrdinalWalletType.xverse,
    ordinalsAddress: 'bc1pshared',
    ordinalsPublicKey: 'aa'.repeat(32),
    paymentAddress: SELLER_PAYMENT,
  };
  const cat21wallet = {
    ...xverse,
    type: KnownOrdinalWalletType.cat21wallet,
    ordinalsPublicKey: 'bb'.repeat(32),
  };

  it('resets the form when a DIFFERENT wallet reports the same ordinals address', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setWallet(xverse);
    fillIntent(o);
    expect(o.getSnapshot().expectedCatUtxo).not.toBeNull();
    o.setWallet(cat21wallet);
    expect(o.getSnapshot().expectedCatUtxo).toBeNull();
  });

  it('keeps the form on a genuine re-emission of the same wallet', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setWallet(xverse);
    fillIntent(o);
    o.setWallet({ ...xverse });
    expect(o.getSnapshot().expectedCatUtxo).not.toBeNull();
  });
});

/** A real bid whose output 1 pays `sats`. */
describe('Cat21AcceptBidOrchestrator, a rare sat on the seller\'s coin that stays the seller\'s', () => {
  const LINE = keepNumbersOnOneLine('The uncommon sat from block 51 is not lost: it stays yours.');
  const rareAt = (offset: number): AcceptBidOrchestratorDeps['catUtxoContent'] => ({
    inspectCatUtxo: async (o) => ({ ...await oneCatUtxoPort.inspectCatUtxo(o), rareSats: [{ sat: String(1_000_000 + offset), offset, block: 51, kind: 'uncommon' as const }] }),
  });
  /** Output 0 takes 330 of the coin's 546 sats, the rest is paid out with the price. */
  const smallerCatOutput = () => buildBidBase64(330, PRICE + CAT.value);
  const shown = async (o: Cat21AcceptBidOrchestrator) => {
    await new Promise((r) => setTimeout(r, 0));
    const { landingInfo, landingInfoDetails, assetConsentRequest, assetConsentGiven, acceptRefusal } = o.getSnapshot();
    return { landingInfo, details: landingInfoDetails.map((d) => d.text), asked: assetConsentRequest?.items.length ?? 0, assetConsentGiven, refused: acceptRefusal?.reason ?? null };
  };

  it('the page is told in one line and asks nothing; taking the bid off the page takes the line off', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: rareAt(400) }));
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedBid(smallerCatOutput());
    expect(await shown(o)).toEqual({ landingInfo: [LINE], details: [LINE], asked: 0, assetConsentGiven: true, refused: null });
    o.setPastedBid('');
    expect(await shown(o)).toEqual({ landingInfo: [], details: [], asked: 0, assetConsentGiven: true, refused: null });
  });

  it('one that goes to the buyer is asked about and not told as staying', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: rareAt(329) }));
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedBid(smallerCatOutput());
    expect(await shown(o)).toEqual({ landingInfo: [], details: [], asked: 1, assetConsentGiven: false, refused: 'rare-sats' });
  });
});

const bidPayingOutput1 = (sats: number): Uint8Array => base64.decode(buildBidBase64(undefined, sats));

describe('previewCat21Bid: the bid\'s price without a wallet', () => {
  it('reads price, cat and both values off a real bid', () => {
    expect(previewCat21Bid({ psbt: base64.decode(buildBidBase64()) })).toEqual({
      ok: true, pricePaidSats: 21_000, catOutpoint: { txid: 'a'.repeat(64), vout: 2 },
      sellerInputValueSats: 546, postageSats: 546,
    });
  });

  it.each([546, 3_000])('computes the price exactly as the validator does (cat lands on %i sats)', (landing) => {
    const psbt = base64.decode(buildBidBase64(landing));
    const validated = validateCat21BidPsbt({
      psbt, expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout }, floorPriceSats: 0,
      expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT), network: Network.Mainnet,
    });
    if (!validated.ok) throw new Error(`the validator refused the fixture: ${validated.reason}`);
    const preview = previewCat21Bid({ psbt });
    if (!preview.ok) throw new Error(`the preview refused the fixture: ${preview.reason}`);
    expect([preview.pricePaidSats, preview.sellerInputValueSats, preview.postageSats])
      .toEqual([validated.pricePaidSats, validated.sellerInputValueSats, validated.postageSats]);
    expect(preview.postageSats).toBe(landing);
  });

  it('an output 1 of 546 + 5 000 is a price of 5 000', () => {
    const preview = previewCat21Bid({ psbt: bidPayingOutput1(546 + 5_000) });
    expect(preview.ok && preview.pricePaidSats).toBe(5_000);
  });

  it('an output 1 below the seller\'s own coin is no price', () => {
    expect(previewCat21Bid({ psbt: bidPayingOutput1(500) })).toEqual({
      ok: false, reason: 'wrong-price', detail: 'output 1 pays -46 sats less than the seller input\'s value',
    });
  });

  it('bytes that are no PSBT get the validator\'s reason', () => {
    expect(previewCat21Bid({ psbt: new Uint8Array([1, 2, 3, 4, 5]) })).toEqual({
      ok: false, reason: 'malformed-bid-psbt', detail: 'not a PSBT (magic bytes mismatch)',
    });
  });
});

describe('Cat21AcceptBidOrchestrator: the price before the seller connects', () => {
  const prices = (s: AcceptBidSnapshot) => ({
    state: s.state,
    claimed: s.unverifiedPreview?.pricePaidSats ?? null,
    validated: s.preview?.pricePaidSats ?? null,
  });

  it('idle shows what the bid claims, parsed shows the validated price, never both', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setPastedBid(buildBidBase64());
    const beforeConnect = prices(o.getSnapshot());
    fillIntent(o);
    const connected = prices(o.getSnapshot());
    o.setExpectedSellerPaymentAddress(null);
    const disconnected = prices(o.getSnapshot());
    expect([beforeConnect, connected, disconnected]).toEqual([
      { state: 'idle', claimed: 21_000, validated: null },
      { state: 'parsed', claimed: null, validated: 21_000 },
      { state: 'idle', claimed: 21_000, validated: null },
    ]);
  });

  it('an unreadable paste has no claimed price', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setPastedBid(base64.encode(new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0])));
    expect(prices(o.getSnapshot())).toEqual({ state: 'idle', claimed: null, validated: null });
  });

  it('clearing the paste clears the claimed price', () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    o.setPastedBid(buildBidBase64());
    o.setPastedBid(null);
    expect(o.getSnapshot().unverifiedPreview).toBeNull();
  });
});
