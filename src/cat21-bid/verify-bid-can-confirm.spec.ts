/**
 * @jest-environment node
 * @test-kind unit
 * Real: the SDK's bid builder, `@scure/btc-signer`'s signer, parser and sizes.
 * Faked: nothing; the coins exist only in the PSBT.
 * Proves: which bids are refused because their values can never add up, by the
 * values of the caller and by those the bid states; and that no lock time or
 * sequence is a reason to refuse one.
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BidPsbt, validateCat21BidPsbt } from './cat21-bid.helper.js';
import { finalizeBidBuyerInputs } from './finalize-bid-buyer-inputs.js';
import { assertBidCanConfirm, verifyBidCanConfirm } from './verify-bid-can-confirm.js';
import type { BidPrevouts } from './verify-bid-input-signatures.js';

const CAT_SATS = 9_000;
const FUND_SATS = 200_000;
const PRICE_SATS = 21_000;
const CAT_TXID = 'a'.repeat(64);
const FUND_TXID = 'b'.repeat(64);

const sellerPriv = hex.decode('1'.repeat(64));
const buyerPriv = hex.decode('3'.repeat(64));
const pub = (priv: Uint8Array) => secp256k1.getPublicKey(priv, true);
const buyer = btc.p2wpkh(pub(buyerPriv));
const SELLER_COINS = {
  P2TR: btc.p2tr(schnorr.getPublicKey(sellerPriv)),
  P2WPKH: btc.p2wpkh(pub(sellerPriv)),
  'P2SH-P2WPKH': btc.p2sh(btc.p2wpkh(pub(sellerPriv))),
  P2PKH: btc.p2pkh(pub(sellerPriv)),
};
type SellerCoin = keyof typeof SELLER_COINS;
const PAYOUT = btc.p2wpkh(pub(sellerPriv)).address!;

interface Shape {
  seller?: SellerCoin;
  lockTime?: number;
  version?: number;
  sequence?: number;
  /** Funding coins, as `<txid>:<vout>` with their values. */
  funding?: { txid: string; vout: number; value: number }[];
  feeSats?: number;
}

/** A bid the buyer signed and finalised, input 0 open for the seller, and the values of its coins. */
function bid({ seller = 'P2TR', lockTime = 21, version = 2, sequence = 0xfffffffd, funding = [{ txid: FUND_TXID, vout: 0, value: FUND_SATS }], feeSats = 1_000 }: Shape = {}): { psbt: Uint8Array; values: BidPrevouts } {
  const coin = SELLER_COINS[seller];
  const tx = new btc.Transaction({ version, lockTime });
  const values: BidPrevouts = new Map([[`${CAT_TXID}:0`, { script: coin.script, amountSats: CAT_SATS }]]);
  tx.addInput({ txid: CAT_TXID, index: 0, sequence, witnessUtxo: { script: coin.script, amount: BigInt(CAT_SATS) } });
  let fundedSats = 0;
  for (const { txid, vout, value } of funding) {
    tx.addInput({ txid, index: vout, sequence, witnessUtxo: { script: buyer.script, amount: BigInt(value) } });
    values.set(`${txid}:${vout}`, { script: buyer.script, amountSats: value });
    fundedSats += value;
  }
  tx.addOutputAddress(buyer.address!, BigInt(CAT_SATS));
  tx.addOutputAddress(PAYOUT, BigInt(PRICE_SATS + CAT_SATS));
  const changeSats = fundedSats - PRICE_SATS - CAT_SATS - feeSats;
  if (changeSats > 0) tx.addOutputAddress(buyer.address!, BigInt(changeSats));
  for (let i = 1; i < tx.inputsLength; i++) {
    tx.signIdx(buyerPriv, i);
    // `finalizeIdx` itself refuses inputs below the outputs, so the witness is written by hand.
    const [pubKey, signature] = tx.getInput(i).partialSig![0];
    tx.updateInput(i, { partialSig: undefined, finalScriptWitness: [signature, pubKey] }, true);
  }
  return { psbt: tx.toPSBT(), values };
}

/** The size the bid has once its seller signed input 0, counted by scure on the signed transaction. */
function settledVsize(seller: SellerCoin): number {
  const { psbt } = bid({ seller });
  const tx = btc.Transaction.fromPSBT(psbt);
  const coin = SELLER_COINS[seller];
  if (seller === 'P2PKH') {
    // A legacy signature needs the whole previous transaction, whose txid the input must name.
    const { txid, transactionHex } = transactionPaying([{ script: coin.script, amount: BigInt(CAT_SATS) }]);
    tx.updateInput(0, { txid, nonWitnessUtxo: transactionHex }, true);
  } else {
    tx.updateInput(0, { ...('tapInternalKey' in coin ? { tapInternalKey: coin.tapInternalKey } : {}), ...('redeemScript' in coin ? { redeemScript: coin.redeemScript } : {}) }, true);
  }
  tx.signIdx(sellerPriv, 0);
  tx.finalizeIdx(0);
  return tx.vsize;
}

const reasonOf = (shape: Shape) => {
  const { psbt, values } = bid(shape);
  const by = (v: BidPrevouts | 'stated') => { const r = verifyBidCanConfirm(psbt, v); return r.ok ? null : r.reason; };
  return { chain: by(values), stated: by('stated') };
};

describe('verifyBidCanConfirm', () => {
  it('takes the bid this SDK builds, on every kind of seller coin', () => {
    for (const seller of Object.keys(SELLER_COINS) as SellerCoin[]) {
      const { psbt } = buildCat21BidPsbt({
        walletType: KnownOrdinalWalletType.cat21wallet,
        network: Network.Mainnet,
        sellerInput: { txid: CAT_TXID, vout: 0, value: CAT_SATS, scriptPubKey: SELLER_COINS[seller].script },
        buyerInputs: [{ txid: FUND_TXID, vout: 0, value: FUND_SATS, scriptPubKey: buyer.script }],
        destinations: { buyerReceiveAddress: buyer.address!, sellerPaymentAddress: PAYOUT, buyerChangeAddress: buyer.address! },
        priceSats: PRICE_SATS,
        feeSats: 1_000,
      });
      expect(() => assertBidCanConfirm(psbt)).not.toThrow();
      const signed = btc.Transaction.fromPSBT(psbt);
      signed.signIdx(buyerPriv, 1);
      expect([seller, verifyBidCanConfirm(finalizeBidBuyerInputs(signed.toPSBT(), psbt), bid({ seller }).values)]).toEqual([seller, { ok: true }]);
    }
  });

  it('refuses a coin that is spent twice', () => {
    const twice = { txid: FUND_TXID, vout: 0, value: FUND_SATS };
    expect(reasonOf({ funding: [twice, twice] })).toEqual({ chain: 'duplicate-input', stated: 'duplicate-input' });
  });

  it('takes two coins of one transaction', () => {
    const at = (vout: number) => ({ txid: FUND_TXID, vout, value: FUND_SATS });
    expect(reasonOf({ funding: [at(0), at(1)] })).toEqual({ chain: null, stated: null });
  });

  it('refuses outputs that pay more than the inputs hold', () => {
    expect(reasonOf({ funding: [{ txid: FUND_TXID, vout: 0, value: 600 }] })).toEqual({ chain: 'inputs-below-outputs', stated: 'inputs-below-outputs' });
  });

  it('goes by the values of the caller, whatever the bid states', () => {
    const { psbt, values } = bid();
    values.set(`${FUND_TXID}:0`, { script: buyer.script, amountSats: 600 });
    expect(verifyBidCanConfirm(psbt, values)).toEqual({ ok: false, reason: 'inputs-below-outputs', detail: 'inputs 9600, outputs 208000' });
    expect(verifyBidCanConfirm(psbt, 'stated')).toEqual({ ok: true });
  });

  it('refuses when the caller has no value for an input', () => {
    const { psbt, values } = bid();
    values.delete(`${CAT_TXID}:0`);
    expect(verifyBidCanConfirm(psbt, values)).toEqual({ ok: false, reason: 'prevout-missing', detail: `no value for input 0 (${CAT_TXID}:0)` });
  });

  it('an input that states no value ends the comparison of values, not the search for a coin spent twice', () => {
    const without = (shape: Shape) => {
      const tx = btc.Transaction.fromPSBT(bid(shape).psbt);
      tx.updateInput(1, { witnessUtxo: undefined }, true);
      return verifyBidCanConfirm(tx.toPSBT(), 'stated');
    };
    const twice = { txid: FUND_TXID, vout: 0, value: FUND_SATS };
    expect(without({ feeSats: 0 })).toEqual({ ok: true });
    expect(without({ funding: [twice, twice] })).toMatchObject({ ok: false, reason: 'duplicate-input' });
  });

  it.each(Object.keys(SELLER_COINS) as SellerCoin[])('counts the signature the seller of a %s coin still adds', (seller) => {
    const vsize = settledVsize(seller);
    // ECDSA signatures are counted at their longest, a few vbytes at most; one sat pays for ten.
    const floor = Math.ceil(vsize / 10);
    expect(reasonOf({ seller, feeSats: floor + 1 })).toEqual({ chain: null, stated: null });
    expect(reasonOf({ seller, feeSats: floor - 1 })).toEqual({ chain: 'fee-below-minimum', stated: 'fee-below-minimum' });
    expect(reasonOf({ seller, feeSats: 0 })).toEqual({ chain: 'fee-below-minimum', stated: 'fee-below-minimum' });
  });

  it('refuses bytes it cannot read, and a script it cannot measure', () => {
    expect(verifyBidCanConfirm(new Uint8Array([1, 2, 3]), 'stated')).toMatchObject({ ok: false, reason: 'malformed-bid-psbt' });
    const tx = btc.Transaction.fromPSBT(bid().psbt);
    tx.updateInput(1, { finalScriptWitness: undefined, finalScriptSig: new Uint8Array([0x4c]) }, true);
    expect(verifyBidCanConfirm(tx.toPSBT(), 'stated')).toMatchObject({ ok: false, reason: 'malformed-bid-psbt' });
  });
});

describe('validateCat21BidPsbt refuses a bid whose values do not add up', () => {
  const validate = (shape: Shape, withChain: boolean) => {
    const { psbt, values } = bid(shape);
    return validateCat21BidPsbt({
      psbt, expectedSellerUtxo: { txid: CAT_TXID, vout: 0 }, floorPriceSats: PRICE_SATS,
      expectedSellerPaymentAddress: toPaymentAddress(PAYOUT), network: Network.Mainnet,
      ...(withChain ? { prevouts: values } : {}),
    });
  };
  describe.each([['with the values of the chain', true], ['with the values it states', false]])('%s', (_, withChain) => {
    it('takes an honest bid', () => {
      expect(validate({}, withChain)).toMatchObject({ ok: true, pricePaidSats: PRICE_SATS });
    });
    // A rule of the maintainer, in the family's CLAUDE.md ("Cat-touching transactions do exactly what ord does", row
    // "accepting a bid"): ord never checks the lock time when it accepts, so this validator refuses no bid for it.
    it.each<Shape>([
      { lockTime: 0 }, { lockTime: 1 }, { lockTime: 21 }, { lockTime: 22 }, { lockTime: 900_000 }, { lockTime: 1_800_000_000 },
      { sequence: 0 }, { sequence: 144 }, { sequence: 0x00400001 }, { sequence: 0xffffffff }, { version: 1, sequence: 144 },
      { lockTime: 900_000, sequence: 144 },
    ])('takes a bid with any lock time or sequence: %j', (shape) => {
      expect(validate(shape, withChain)).toMatchObject({ ok: true, pricePaidSats: PRICE_SATS });
    });
    it.each<[string, Shape]>([
      ['duplicate-input', { funding: [{ txid: FUND_TXID, vout: 0, value: FUND_SATS }, { txid: FUND_TXID, vout: 0, value: FUND_SATS }] }],
      ['inputs-below-outputs', { funding: [{ txid: FUND_TXID, vout: 0, value: 600 }] }],
      ['fee-below-minimum', { feeSats: 0 }],
    ])('%s: %j', (reason, shape) => {
      expect(validate(shape, withChain)).toMatchObject({ ok: false, reason });
    });
  });
});
