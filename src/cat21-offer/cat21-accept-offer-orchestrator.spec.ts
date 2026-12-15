import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BuyOfferPsbt, previewCat21BuyOffer, validateCat21BuyOfferPsbt } from './cat21-offer.helper.js';
import { prepareBuyOfferBuyerInput } from './cat21-offer-input-adapter.js';
import {
  AcceptOfferOrchestratorDeps,
  AcceptOfferSnapshot,
  AcceptOfferWalletContext,
  Cat21AcceptOfferOrchestrator,
} from './cat21-accept-offer-orchestrator.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';

// Node unit test. Builds a REAL buyer-signed offer so the paste
// reaches `parsed`. Pins the framework-agnostic accept-offer orchestration:
// decode + validate state machine, the form-incomplete gate, and acceptOffer()'s
// pre-signing guards. The signer happy-path needs a browser wallet provider.
// NOTE: the wallet-matrix accept-offer specs drive validateCat21BuyOfferPsbt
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
function buildOfferBase64(catLandingSats?: number, output1Sats?: number): string {
  const buyerInput = prepareBuyOfferBuyerInput({
    utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: BUYER_PUB,
    paymentAddress: BUYER_PAYMENT,
    isSimulation: false,
    network: Network.Mainnet,
  });
  const built = buildCat21BuyOfferPsbt({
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
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  if (catLandingSats !== undefined) tx.updateOutput(0, { amount: BigInt(catLandingSats) });
  if (output1Sats !== undefined) tx.updateOutput(1, { amount: BigInt(output1Sats) });
  tx.signIdx(BUYER_PRIV, 1);
  return base64.encode(tx.toPSBT());
}

const wallet: AcceptOfferWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
};

const deps = (over: Partial<AcceptOfferOrchestratorDeps> = {}): AcceptOfferOrchestratorDeps => ({
  catUtxoContent: oneCatUtxoPort,
  broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }),
  network: Network.Mainnet,
  ...over,
});

/** Set the seller's intent so the validator runs (cat + payout address + floor). */
function fillIntent(o: Cat21AcceptOfferOrchestrator): void {
  o.setExpectedInscriptionIds([ONE_CAT_ID]);
  o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
  o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
  o.setFloorPriceSats(PRICE);
}

describe('Cat21AcceptOfferOrchestrator (framework-agnostic)', () => {
  it('starts idle', () => {
    expect(new Cat21AcceptOfferOrchestrator(deps()).getSnapshot().state).toBe('idle');
  });

  it('garbage paste => invalid with malformed reason', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    fillIntent(o);
    o.setPastedOffer('not-a-psbt');
    const s = o.getSnapshot();
    expect(s.state).toBe('invalid');
    expect(s.validationResult?.ok).toBe(false);
  });

  it('garbage paste => the sentence is about the offer, not a failed transaction', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    fillIntent(o);
    o.setPastedOffer('not-a-psbt');
    const s = o.getSnapshot();
    expect({ userMessage: s.userMessage, failureCode: s.failureCode, hasRaw: s.errorMessage !== null }).toEqual({
      userMessage: 'This is not a valid offer. Check that you pasted the whole offer, then try again.',
      failureCode: 'offer-unreadable',
      hasRaw: true,
    });
  });

  it('oversize paste => invalid before decoding', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    fillIntent(o);
    o.setPastedOffer('cHNidP'.padEnd(Cat21AcceptOfferOrchestrator.MAX_PASTED_OFFER_BYTES + 1, 'A'));
    expect(o.getSnapshot().state).toBe('invalid');
    expect(o.getSnapshot().errorMessage).toMatch(/too large/);
    expect(o.getSnapshot().failureCode).toBe('offer-unreadable');
  });

  it('form incomplete (no floor/cat/addr) => stays idle, never validates', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setPastedOffer(buildOfferBase64());
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().validationResult).toBeNull();
  });

  it('valid buyer-signed offer + full intent => parsed with the paid price', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64());
    const s = o.getSnapshot();
    expect(s.state).toBe('parsed');
    expect(s.preview?.pricePaidSats).toBe(PRICE);
    expect(s.preview?.catUtxo.txid).toBe(CAT.txid);
    // The builder preserves the seller's coin at output 0, so both read the cat's 546.
    expect([s.preview?.postageSats, s.preview?.sellerInputValueSats]).toEqual([546, 546]);
  });

  it('previews the seller input value apart from output 0 when the buyer lands the cat on 400 sats', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64(400));
    const s = o.getSnapshot();
    expect([s.state, s.preview?.pricePaidSats, s.preview?.postageSats, s.preview?.sellerInputValueSats]).toEqual(['parsed', PRICE, 400, 546]);
  });

  it('floor above the offer price => invalid (wrong-price)', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setExpectedInscriptionIds([ONE_CAT_ID]);
    o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
    o.setFloorPriceSats(PRICE + 1);
    o.setPastedOffer(buildOfferBase64());
    const s = o.getSnapshot();
    expect(s.state).toBe('invalid');
    expect(s.validationResult?.ok).toBe(false);
  });

  it('acceptOffer() guards: no wallet / no validated offer', async () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    await expect(o.acceptOffer()).rejects.toThrow('No wallet connected');
    o.setWallet(wallet);
    await expect(o.acceptOffer()).rejects.toThrow('No validated offer to accept');
  });

  it('subscribe fires immediately then on change; unsubscribe stops it', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    const seen: string[] = [];
    const unsub = o.subscribe((s) => seen.push(s.state));
    expect(seen).toEqual(['idle']);
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64());
    expect(seen).toContain('parsed');
    const n = seen.length;
    unsub();
    o.reset();
    expect(seen).toHaveLength(n);
  });

  it('a wallet swap resets state + outcome fields, not just the form', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64());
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
    const human = new Cat21AcceptOfferOrchestrator(deps());
    human.setWallet(wallet);
    human.disableFloorGate();
    expect(human.getSnapshot().floorPriceSats).toBe(0);
    human.reset();
    expect(human.getSnapshot().floorPriceSats).toBe(0); // opt-out persists

    const bot = new Cat21AcceptOfferOrchestrator(deps());
    bot.setWallet(wallet);
    bot.setFloorPriceSats(21_000);
    bot.reset();
    expect(bot.getSnapshot().floorPriceSats).toBeNull(); // the "explicit floor" gate re-arms
  });

  it('reset() returns to idle', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64());
    expect(o.getSnapshot().state).toBe('parsed');
    o.reset();
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().preview).toBeNull();
  });

  it('acceptOffer() drives state:error when the wallet signer is unavailable', async () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setWallet(wallet);
    fillIntent(o);
    o.setPastedOffer(buildOfferBase64());
    expect(o.getSnapshot().state).toBe('parsed');
    // Valid parsed offer -> passes the guards, reaches the seller signer, which
    // has no browser provider in node -> the catch arm must fire.
    await expect(o.acceptOffer()).rejects.toThrow();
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
  };
  const cat21wallet = {
    ...xverse,
    type: KnownOrdinalWalletType.cat21wallet,
    ordinalsPublicKey: 'bb'.repeat(32),
  };

  it('resets the form when a DIFFERENT wallet reports the same ordinals address', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setWallet(xverse);
    fillIntent(o);
    expect(o.getSnapshot().expectedCatUtxo).not.toBeNull();
    o.setWallet(cat21wallet);
    expect(o.getSnapshot().expectedCatUtxo).toBeNull();
  });

  it('keeps the form on a genuine re-emission of the same wallet', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setWallet(xverse);
    fillIntent(o);
    o.setWallet({ ...xverse });
    expect(o.getSnapshot().expectedCatUtxo).not.toBeNull();
  });
});

/** A real offer whose output 1 pays `sats`. */
const offerPayingOutput1 = (sats: number): Uint8Array => base64.decode(buildOfferBase64(undefined, sats));

describe('previewCat21BuyOffer: the offer\'s price without a wallet', () => {
  it('reads price, cat and both values off a real offer', () => {
    expect(previewCat21BuyOffer({ psbt: base64.decode(buildOfferBase64()) })).toEqual({
      ok: true, pricePaidSats: 21_000, catOutpoint: { txid: 'a'.repeat(64), vout: 2 },
      sellerInputValueSats: 546, postageSats: 546,
    });
  });

  it.each([546, 3_000])('computes the price exactly as the validator does (cat lands on %i sats)', (landing) => {
    const psbt = base64.decode(buildOfferBase64(landing));
    const validated = validateCat21BuyOfferPsbt({
      psbt, expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout }, floorPriceSats: 0,
      expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT), network: Network.Mainnet,
    });
    if (!validated.ok) throw new Error(`the validator refused the fixture: ${validated.reason}`);
    const preview = previewCat21BuyOffer({ psbt });
    if (!preview.ok) throw new Error(`the preview refused the fixture: ${preview.reason}`);
    expect([preview.pricePaidSats, preview.sellerInputValueSats, preview.postageSats])
      .toEqual([validated.pricePaidSats, validated.sellerInputValueSats, validated.postageSats]);
    expect(preview.postageSats).toBe(landing);
  });

  it('an output 1 of 546 + 5 000 is a price of 5 000', () => {
    const preview = previewCat21BuyOffer({ psbt: offerPayingOutput1(546 + 5_000) });
    expect(preview.ok && preview.pricePaidSats).toBe(5_000);
  });

  it('an output 1 below the seller\'s own coin is no price', () => {
    expect(previewCat21BuyOffer({ psbt: offerPayingOutput1(500) })).toEqual({
      ok: false, reason: 'wrong-price', detail: 'output 1 pays -46 sats less than the seller input\'s value',
    });
  });

  it('bytes that are no PSBT get the validator\'s reason', () => {
    expect(previewCat21BuyOffer({ psbt: new Uint8Array([1, 2, 3, 4, 5]) })).toEqual({
      ok: false, reason: 'malformed-offer-psbt', detail: 'not a PSBT (magic bytes mismatch)',
    });
  });
});

describe('Cat21AcceptOfferOrchestrator: the price before the seller connects', () => {
  const prices = (s: AcceptOfferSnapshot) => ({
    state: s.state,
    claimed: s.unverifiedPreview?.pricePaidSats ?? null,
    validated: s.preview?.pricePaidSats ?? null,
  });

  it('idle shows what the offer claims, parsed shows the validated price, never both', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setPastedOffer(buildOfferBase64());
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
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setPastedOffer(base64.encode(new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0])));
    expect(prices(o.getSnapshot())).toEqual({ state: 'idle', claimed: null, validated: null });
  });

  it('clearing the paste clears the claimed price', () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    o.setPastedOffer(buildOfferBase64());
    o.setPastedOffer(null);
    expect(o.getSnapshot().unverifiedPreview).toBeNull();
  });
});
