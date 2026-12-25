import { describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { validateCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Network } from '../network.js';
import {
  buildSignedTestBid,
  signTestBip322Message,
  TEST_BID_BUYER_ORDINALS_ADDRESS,
  TEST_BID_BUYER_PAYMENT_ADDRESS,
  TEST_BID_SELLER_ORDINALS_ADDRESS,
  TEST_BID_SELLER_ORDINALS_KEY,
  TEST_BID_SELLER_PAYMENT_ADDRESS,
  TEST_BID_STRANGER_ADDRESS,
  testFundingTxid,
  testTaprootAddress,
} from '../testing.js';
import { toOrdinalsAddress, toPaymentAddress } from '../wallet/address-types.js';
import { verifyBip322Signature } from '../wallet/verify-bip322-signature.js';

// Runs in both the node and the jsdom suite, which is what shows the builders
// are browser-safe as well as Node-safe.

const CAT = { txid: testFundingTxid(0x11), vout: 0, value: 9_000 };
/** The buyer the validator names: the cat's landing output, then the buyer's change. */
const BUYER_ADDRESSES = [TEST_BID_BUYER_ORDINALS_ADDRESS, TEST_BID_BUYER_PAYMENT_ADDRESS];

const validate = (psbt: Uint8Array, over: Partial<Parameters<typeof validateCat21BidPsbt>[0]> = {}) =>
  validateCat21BidPsbt({
    psbt,
    expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
    floorPriceSats: 21_000,
    expectedSellerPaymentAddress: toPaymentAddress(TEST_BID_SELLER_PAYMENT_ADDRESS),
    ...over,
  });

describe('buildSignedTestBid', () => {
  it('passes the SDK validator, including every orderbook-side gate', () => {
    const { bytes } = buildSignedTestBid({ sellerUtxo: CAT });
    expect(
      validate(bytes, {
        expectedBuyerReceiveAddress: toOrdinalsAddress(TEST_BID_BUYER_ORDINALS_ADDRESS),
        expectedBuyerChangeAddress: toPaymentAddress(TEST_BID_BUYER_PAYMENT_ADDRESS),
        expectedExactPrice: 21_000,
      }),
    ).toEqual({ ok: true, pricePaidSats: 21_000, postageSats: 9_000, sellerInputValueSats: 9_000, buyerAddresses: BUYER_ADDRESSES });
  });

  it('signs the buyer coins with the sequence asked for, and with none asked 0xffffffff', () => {
    const buyerFunding = [1, 2].map((vout) => ({ txid: 'c'.repeat(64), vout, value: 60_000 }));
    const sequences = (buyerSequence?: number) => {
      const { bytes, prevouts } = buildSignedTestBid({ sellerUtxo: CAT, buyerFunding, buyerSequence });
      expect(validate(bytes, { prevouts })).toMatchObject({ ok: true });
      const tx = btc.Transaction.fromPSBT(bytes);
      return [0, 1, 2].map((i) => tx.getInput(i).sequence);
    };
    expect(sequences()).toEqual([0xffffffff, 0xffffffff, 0xffffffff]);
    expect(sequences(144)).toEqual([0xffffffff, 144, 144]);
  });

  it('returns the same PSBT as base64 and as bytes', () => {
    const bid = buildSignedTestBid({ sellerUtxo: CAT });
    expect(base64.decode(bid.base64)).toEqual(bid.bytes);
  });

  it('lays out the ord bid shape with nLockTime 21 and a 10,000-sat fee once the seller signs', () => {
    const tx = btc.Transaction.fromPSBT(buildSignedTestBid({ sellerUtxo: CAT, priceSats: 30_000 }).bytes);
    expect(tx.lockTime).toBe(21);
    expect(hex.encode(tx.getInput(0).txid!)).toBe(CAT.txid);
    const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
      const o = tx.getOutput(i);
      return [btc.Address(btc.NETWORK).encode(btc.OutScript.decode(o.script!)), Number(o.amount)];
    });
    expect(outputs).toEqual([
      [TEST_BID_BUYER_ORDINALS_ADDRESS, 9_000],
      [TEST_BID_SELLER_PAYMENT_ADDRESS, 39_000],
      [TEST_BID_BUYER_PAYMENT_ADDRESS, 40_000],
    ]);

    tx.signIdx(TEST_BID_SELLER_ORDINALS_KEY, 0, [btc.SigHash.ALL]);
    tx.finalize();
    expect(Number(tx.fee)).toBe(10_000);
  });

  it('signs every buyer funding input', () => {
    const { bytes } = buildSignedTestBid({
      sellerUtxo: CAT,
      buyerFunding: [
        { txid: testFundingTxid(0xa1), vout: 0, value: 20_000 },
        { txid: testFundingTxid(0xa2), vout: 3, value: 60_000 },
      ],
    });
    const tx = btc.Transaction.fromPSBT(bytes);
    expect(tx.inputsLength).toBe(3);
    expect([1, 2].map((i) => tx.getInput(i).partialSig?.length)).toEqual([1, 1]);
    expect(validate(bytes)).toEqual({ ok: true, pricePaidSats: 21_000, postageSats: 9_000, sellerInputValueSats: 9_000, buyerAddresses: BUYER_ADDRESSES });
  });

  it('spends a consumer test wallet script at input 0 when given one', () => {
    const consumerScript = btc.p2tr(schnorr.getPublicKey(hex.decode('09'.repeat(32))), undefined, btc.NETWORK).script;
    const { bytes } = buildSignedTestBid({ sellerUtxo: CAT, sellerOrdinalsScript: consumerScript });
    const input0 = btc.Transaction.fromPSBT(bytes).getInput(0);
    expect(input0.witnessUtxo?.script).toEqual(consumerScript);
    expect(input0.tapInternalKey).toBeUndefined();
    expect(validate(bytes)).toEqual({ ok: true, pricePaidSats: 21_000, postageSats: 9_000, sellerInputValueSats: 9_000, buyerAddresses: BUYER_ADDRESSES });
  });

  it('defaults input 0 to the test seller, whose key is exported', () => {
    const input0 = btc.Transaction.fromPSBT(buildSignedTestBid({ sellerUtxo: CAT }).bytes).getInput(0);
    expect(btc.Address(btc.NETWORK).encode(btc.OutScript.decode(input0.witnessUtxo!.script))).toBe(
      TEST_BID_SELLER_ORDINALS_ADDRESS,
    );
  });

  it('a buyer signing SINGLE|ANYONECANPAY is rejected as not SIGHASH_ALL', () => {
    const { bytes } = buildSignedTestBid({
      sellerUtxo: CAT,
      buyerSighash: btc.SigHash.SINGLE_ANYONECANPAY,
    });
    expect(validate(bytes)).toMatchObject({ ok: false, reason: 'sighash-not-all' });
  });

  it('output 1 paying a stranger is rejected', () => {
    const { bytes } = buildSignedTestBid({
      sellerUtxo: CAT,
      outputs: [
        { address: TEST_BID_BUYER_ORDINALS_ADDRESS, amount: 9_000 },
        { address: TEST_BID_STRANGER_ADDRESS, amount: 30_000 },
        { address: TEST_BID_BUYER_PAYMENT_ADDRESS, amount: 40_000 },
      ],
    });
    expect(validate(bytes)).toMatchObject({ ok: false, reason: 'payment-output-wrong-address' });
  });

  it('honours a seller payment address the caller passes', () => {
    const { bytes } = buildSignedTestBid({ sellerUtxo: CAT, sellerPaymentAddress: TEST_BID_STRANGER_ADDRESS });
    expect(
      validate(bytes, { expectedSellerPaymentAddress: toPaymentAddress(TEST_BID_STRANGER_ADDRESS) }),
    ).toEqual({ ok: true, pricePaidSats: 21_000, postageSats: 9_000, sellerInputValueSats: 9_000, buyerAddresses: BUYER_ADDRESSES });
  });
});

describe('signTestBip322Message', () => {
  const KEY = hex.decode('07'.repeat(32));
  const MESSAGE = 'cat21 session test message';

  it('verifies under verifyBip322Signature for its mainnet address', () => {
    const signatureBase64 = signTestBip322Message({ privateKey: KEY, message: MESSAGE });
    expect(verifyBip322Signature({ address: testTaprootAddress(KEY), message: MESSAGE, signatureBase64 })).toEqual({
      ok: true,
    });
  });

  it('verifies for its regtest address', () => {
    const address = testTaprootAddress(KEY, Network.Regtest);
    expect(address.startsWith('bcrt1p')).toBe(true);
    const signatureBase64 = signTestBip322Message({ privateKey: KEY, message: MESSAGE, network: Network.Regtest });
    expect(verifyBip322Signature({ address, message: MESSAGE, signatureBase64 })).toEqual({ ok: true });
  });

  it('is the serialized one-item witness a wallet returns: 0x01, 0x40, 64 signature bytes', () => {
    const bytes = base64.decode(signTestBip322Message({ privateKey: KEY, message: MESSAGE }));
    expect(bytes.length).toBe(66);
    expect([bytes[0], bytes[1]]).toEqual([0x01, 0x40]);
  });

  it('does not verify over a different message', () => {
    const signatureBase64 = signTestBip322Message({ privateKey: KEY, message: MESSAGE });
    expect(
      verifyBip322Signature({ address: testTaprootAddress(KEY), message: `${MESSAGE}!`, signatureBase64 }),
    ).toEqual({ ok: false, reason: 'signature-does-not-verify' });
  });

  it('does not verify for another key\'s address', () => {
    const signatureBase64 = signTestBip322Message({ privateKey: KEY, message: MESSAGE });
    const other = testTaprootAddress(hex.decode('08'.repeat(32)));
    expect(verifyBip322Signature({ address: other, message: MESSAGE, signatureBase64 })).toEqual({
      ok: false,
      reason: 'signature-does-not-verify',
    });
  });
});
