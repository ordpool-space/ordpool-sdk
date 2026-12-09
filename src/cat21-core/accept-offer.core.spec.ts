import { describe, expect, it, jest } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BuyOfferPsbt } from '../cat21-offer/cat21-offer.helper.js';
import { prepareBuyOfferBuyerInput } from '../cat21-offer/cat21-offer-input-adapter.js';
import { BroadcastPort } from './ports.js';
import { AcceptOfferCoreParams, acceptOffer, assertSettleMatchesOffer, validateOffer } from './accept-offer.core.js';
import { oneCatUtxoPort } from './cat-utxo-content.fixtures.js';

// Plain NODE unit test — no jsdom. Builds a REAL buyer-signed offer.

const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;

// Controlled buyer keypair so we can actually sign the buyer input.
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;

const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buildOfferPsbt(): Uint8Array {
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
  // Buyer signs input 1 (their funding) with SIGHASH_ALL; input 0 (seller cat)
  // stays for the seller — exactly the bid a real create-offer produces.
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_PRIV, 1);
  return tx.toPSBT();
}

const params = (over: Partial<AcceptOfferCoreParams> = {}): AcceptOfferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
  offerPsbt: buildOfferPsbt(),
  expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
  floorPriceSats: PRICE,
  expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
  ...over,
});

const broadcastPort = (): BroadcastPort => ({ broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }) });

describe('accept-offer.core — validateOffer', () => {
  it('accepts a well-formed offer at the floor price', () => {
    const v = validateOffer(params());
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.pricePaidSats).toBe(PRICE);
  });

  it('rejects when the floor price is above the offer price', () => {
    const v = validateOffer(params({ floorPriceSats: PRICE + 1 }));
    expect(v.ok).toBe(false);
  });

  it('rejects when the seller payment address does not match', () => {
    const v = validateOffer(params({ expectedSellerPaymentAddress: toPaymentAddress(BUYER_PAYMENT) }));
    expect(v.ok).toBe(false);
  });
});

describe('accept-offer.core — acceptOffer', () => {
  it('refuses to sign a mismatched offer (validator reason surfaced)', async () => {
    await expect(
      acceptOffer(params({ floorPriceSats: PRICE + 5_000 }), { catUtxoContent: oneCatUtxoPort, broadcast: broadcastPort() }),
    ).rejects.toThrow(/Offer rejected/);
  });

  it('a valid offer on a cat UTXO that also carries runes is refused before the seller is prompted (ord accept.rs:59-64)', async () => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    const asked: string[] = [];
    await expect(acceptOffer(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: {
        inspectCatUtxo: async (outpoint) => {
          asked.push(outpoint);
          return { indexed: true, catIds: ['a'.repeat(64) + 'i0'], catSats: [1], inscriptionIds: [], runeNames: ['UNCOMMON•GOODS'] };
        },
      },
      broadcast: broadcastPort(),
      promptForSignedPsbt: prompt,
    })).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason: 'runes' });
    expect(asked).toEqual([`${CAT.txid}:${CAT.vout}`]);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a valid offer reaches the seller signer (watch-only prompt fires)', async () => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    await acceptOffer(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: oneCatUtxoPort,
      broadcast: broadcastPort(),
      promptForSignedPsbt: prompt,
    }).catch(() => undefined);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

/** The settled tx a seller wallet hands back: buyer input finalized, a key-path witness on input 0. */
function settleHex(offer: Uint8Array, mutate?: (tx: btc.Transaction) => void): string {
  const tx = btc.Transaction.fromPSBT(offer);
  tx.finalizeIdx(1);
  tx.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
  mutate?.(tx);
  return tx.hex;
}

// ord `offer/accept.rs:98-102` refuses a seller input that arrives signed.
describe('accept-offer.core: the seller input arrives unsigned (ord accept.rs:98-102)', () => {
  it('validateOffer refuses an offer whose input 0 already carries a signature', () => {
    const tx = btc.Transaction.fromPSBT(buildOfferPsbt());
    tx.updateInput(0, { tapKeySig: new Uint8Array(64).fill(9) }, true);
    expect(validateOffer(params({ offerPsbt: tx.toPSBT() }))).toMatchObject({ ok: false, reason: 'seller-input-signed' });
  });
});

// ord `offer/accept.rs:125-154` re-checks the signed tx before it is sent.
describe('assertSettleMatchesOffer: the checks ord runs after the seller signed (accept.rs:125-154)', () => {
  const offer = buildOfferPsbt();

  it('passes a settle with the seller signed and the buyer signature unchanged', () => {
    expect(() => assertSettleMatchesOffer(offer, settleHex(offer))).not.toThrow();
  });

  it('refuses a settle whose seller input carries no signature', () => {
    const tx = btc.Transaction.fromPSBT(offer);
    tx.finalizeIdx(1);
    expect(() => assertSettleMatchesOffer(offer, tx.hex)).toThrow('the seller input was not signed by the wallet');
  });

  it('refuses a settle whose buyer signature changed', () => {
    const changed = settleHex(offer, (tx) => {
      const w = tx.getInput(1).finalScriptWitness!; // why: finalizeIdx(1) above set it
      tx.updateInput(1, { finalScriptWitness: [new Uint8Array(w[0].length).fill(1), ...w.slice(1)] }, true);
    });
    expect(() => assertSettleMatchesOffer(offer, changed)).toThrow('the buyer input 1 signature changed after signing');
  });

  it('refuses a settle with an input the offer does not have', () => {
    const t = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true, lockTime: 21 });
    const outpoints = [[CAT.txid, CAT.vout], ['b'.repeat(64), 0], ['c'.repeat(64), 0]] as const;
    for (const [txid, index] of outpoints) t.addInput({ txid, index });
    t.addOutput({ script: SELLER_P2TR.script, amount: 546n });
    for (let i = 0; i < outpoints.length; i++) t.updateInput(i, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
    expect(() => assertSettleMatchesOffer(offer, t.hex)).toThrow('3 inputs, the offer has 2');
  });

  it('acceptOffer never broadcasts a settle whose buyer signature changed', async () => {
    const broadcast = jest.fn(async () => ({ txid: 'x', channel: 'mempool' as const }));
    const tampered = btc.Transaction.fromPSBT(offer);
    tampered.finalizeIdx(1);
    const w = tampered.getInput(1).finalScriptWitness!; // why: finalizeIdx(1) above set it
    tampered.updateInput(1, { finalScriptWitness: [new Uint8Array(w[0].length).fill(1), ...w.slice(1)] }, true);
    tampered.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
    await expect(acceptOffer(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: oneCatUtxoPort,
      broadcast: { broadcast },
      promptForSignedPsbt: async () => base64.encode(tampered.toPSBT()),
    })).rejects.toThrow('Settle refused: the buyer input 1 signature changed after signing');
    expect(broadcast).not.toHaveBeenCalled();
  });
});
