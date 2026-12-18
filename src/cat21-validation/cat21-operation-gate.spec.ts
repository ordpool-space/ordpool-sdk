import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';

import { Network } from '../network.js';

import { validateCat21Operation } from './cat21-operation-gate.js';
import type {
  Cat21AcceptBidIntent,
  Cat21PlaceBidIntent,
  Cat21CreateAskIntent,
  Cat21MintIntent,
  Cat21Operation,
  Cat21OperationGateConfig,
  Cat21TransferIntent,
} from './cat21-operation-gate.types.js';

const MAINNET_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
// Mainnet P2TR (bech32m). From the BIP350 reference vectors.
const MAINNET_TAPROOT =
  'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
const TESTNET_ADDR = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

/** A cat id: the cat's mint txid, 64 hex characters, no suffix. */
const VALID_CAT_ID =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const mainnetConfig: Cat21OperationGateConfig = { network: Network.Mainnet };

function mintIntent(over: Partial<Cat21MintIntent> = {}): Cat21MintIntent {
  return { recipient: MAINNET_ADDR, feeRate: 5, ...over };
}
function transferIntent(over: Partial<Cat21TransferIntent> = {}): Cat21TransferIntent {
  return { catId: VALID_CAT_ID, recipient: MAINNET_ADDR, feeRate: 5, ...over };
}
function createAskIntent(over: Partial<Cat21CreateAskIntent> = {}): Cat21CreateAskIntent {
  return {
    catId: VALID_CAT_ID,
    priceSats: 21_000,
    paymentAddress: MAINNET_ADDR,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    ...over,
  };
}
function buyIntent(over: Partial<Cat21PlaceBidIntent> = {}): Cat21PlaceBidIntent {
  return {
    catId: VALID_CAT_ID,
    bidSats: 21_000,
    sellerPaymentAddress: MAINNET_ADDR,
    feeRate: 5,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    ...over,
  };
}
function acceptBidIntent(over: Partial<Cat21AcceptBidIntent> = {}): Cat21AcceptBidIntent {
  return {
    // PSBT magic bytes + a one-byte padding, hex-encoded. The gate's
    // structural check accepts as soon as the magic matches; the
    // SDK's `validateCat21BidPsbt` does the deeper parse later.
    bidPsbt: '70736274ff00',
    expectedCatId: VALID_CAT_ID,
    expectedCatIds: [VALID_CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 21_000,
    expectedSellerUtxo: {
      txid: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      vout: 0,
    },
    ...over,
  };
}

describe('validateCat21Operation — entry-level guards', () => {
  it('rejects non-object intent with intent-not-an-object', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: 'oops' as unknown as Cat21MintIntent },
    });
    expect(result).toEqual({ ok: false, reason: 'intent-not-an-object', detail: undefined });
  });
});

/* ──────────────────────────  Mint  ────────────────────────── */

describe('validateCat21Operation — mint happy paths', () => {
  it('accepts a minimal mint and returns recipientScript + tipScript:undefined', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent() },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.resources.kind).toBe('mint');
    if (result.resources.kind === 'mint') {
      expect(result.resources.recipientScript.length).toBeGreaterThan(0);
      expect(result.resources.tipScript).toBeUndefined();
    }
  });

  it('accepts a mint with a positive-value tip and decodes the tip address', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_TAPROOT, value: 1000 } }),
      },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    // Asserted, not branched on: inside an `if` this whole test silently drops
    // to zero assertions the moment the discriminant changes.
    expect(result.resources.kind).toBe('mint');
    if (result.resources.kind !== 'mint') throw new Error('unreachable');

    // The VALUE, not its presence. `toBeDefined` passes for any wrong script,
    // and this one addresses real sats. Pinned as a literal rather than
    // re-decoded here: decoding the same address with the same library on both
    // sides would compare the result against itself.
    //
    // MAINNET_TAPROOT is the BIP350 vector, whose key is the secp256k1
    // generator point, so the script is OP_1 (0x51) + push-32 (0x20) + G.x.
    expect(hex.encode(result.resources.tipScript!)).toBe(
      '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    );
  });

  it('accepts a mint with tip.value === 0 (builder will skip the output) without decoding tip address', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: 'not-decodable-but-skipped', value: 0 } }),
      },
    });
    expect(result.ok).toBe(true);
  });
});

describe('validateCat21Operation — mint recipient rejections', () => {
  it('rejects an undefined recipient', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ recipient: undefined as unknown as string }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-not-a-bitcoin-address' });
  });

  it('rejects a malformed-string recipient as recipient-not-a-bitcoin-address', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ recipient: 'not-a-real-address' }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-not-a-bitcoin-address' });
  });

  it('rejects a testnet address on a mainnet config as recipient-wrong-network', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ recipient: TESTNET_ADDR }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-wrong-network' });
  });

  it('rejects a mainnet address on a testnet config as recipient-wrong-network', () => {
    const result = validateCat21Operation({
      config: { network: Network.Testnet3 },
      operation: { kind: 'mint', intent: mintIntent({ recipient: MAINNET_ADDR }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-wrong-network' });
  });

  it('rejects recipient absent from allowedRecipients', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: [MAINNET_TAPROOT] },
      operation: { kind: 'mint', intent: mintIntent({ recipient: MAINNET_ADDR }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-not-allowed' });
  });

  it('accepts recipient present in allowedRecipients', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: [MAINNET_ADDR, MAINNET_TAPROOT] },
      operation: { kind: 'mint', intent: mintIntent() },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects self-send when ownPaymentAddress matches recipient', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, ownPaymentAddress: MAINNET_ADDR },
      operation: { kind: 'mint', intent: mintIntent({ recipient: MAINNET_ADDR }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'self-send' });
  });
});

describe('validateCat21Operation — mint fee-rate rejections', () => {
  it.each([NaN, Infinity, -Infinity])('rejects non-finite feeRate %s', (badValue: number) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: badValue }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-finite-number' });
  });

  it('rejects a non-number feeRate (string) as fee-rate-not-finite-number', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: '5' as unknown as number }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-finite-number' });
  });

  // Fractional rates are what a fee estimator recommends (0.85, 1.83, 3.51);
  // 0.1 is Bitcoin Core's minimum relay fee since v29.1.
  it.each([0.1, 0.85, 1.5, 1.501, 3.51])('accepts the fractional feeRate %s', (rate: number) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: rate }) },
    });
    expect(result).toMatchObject({ ok: true, resources: { kind: 'mint' } });
  });

  it.each([0.09, Number.MIN_VALUE])('rejects %s, below the minimum relay fee, as fee-rate-below-min-relay', (rate: number) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: rate }) },
    });
    expect(result).toEqual({ ok: false, reason: 'fee-rate-below-min-relay', detail: `${rate} < 0.1` });
  });

  it('rejects zero feeRate as fee-rate-not-positive', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: 0 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-positive' });
  });

  it('rejects negative feeRate as fee-rate-not-positive', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ feeRate: -1 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-positive' });
  });

  it('rejects feeRate above maxFeeRatePerVbyte when set', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxFeeRatePerVbyte: 100 },
      operation: { kind: 'mint', intent: mintIntent({ feeRate: 101 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-above-cap' });
  });

  it('accepts feeRate AT the cap (boundary)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxFeeRatePerVbyte: 100 },
      operation: { kind: 'mint', intent: mintIntent({ feeRate: 100 }) },
    });
    expect(result.ok).toBe(true);
  });
});

describe('validateCat21Operation — mint tip rejections', () => {
  it('rejects non-finite tip.value', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_ADDR, value: NaN } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-value-not-finite-number' });
  });

  it('rejects non-integer tip.value', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_ADDR, value: 1.5 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-value-not-integer' });
  });

  it('rejects negative tip.value', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_ADDR, value: -1 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-value-negative' });
  });

  // Core v30.2 `IsDust` (`policy.cpp:65-68`): a value below the address's
  // threshold is non-standard, the threshold itself relays.
  it.each([
    ['P2WPKH', MAINNET_ADDR, 294],
    ['P2TR', MAINNET_TAPROOT, 330],
  ])('mint tip to %s: rejects one sat below the dust floor %#, accepts the floor', (_type, address, floor) => {
    const below = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ tip: { address, value: (floor as number) - 1 } }) },
    });
    expect(below).toMatchObject({ ok: false, reason: 'tip-value-below-dust' });
    const at = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'mint', intent: mintIntent({ tip: { address, value: floor as number } }) },
    });
    expect(at).toMatchObject({ ok: true });
  });

  it('rejects tip.value above maxTipValueSats', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxTipValueSats: 5000 },
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_ADDR, value: 5001 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-value-above-cap' });
  });

  it('uses maxPriceSats as fallback tip cap when maxTipValueSats is unset', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxPriceSats: 3000 },
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: MAINNET_ADDR, value: 3001 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-value-above-cap' });
  });

  it('rejects malformed tip address (positive value)', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: 'not-an-address', value: 100 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-address-not-a-bitcoin-address' });
  });

  it('rejects wrong-network tip address (positive value)', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'mint',
        intent: mintIntent({ tip: { address: TESTNET_ADDR, value: 100 } }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'tip-address-wrong-network' });
  });
});

/* ──────────────────────────  Transfer  ────────────────────────── */

describe('validateCat21Operation — transfer', () => {
  it('accepts a valid transfer and returns recipientScript + the cat id', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'transfer', intent: transferIntent() },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    if (result.resources.kind !== 'transfer') throw new Error('narrowing');
    expect(result.resources.catId).toBe(VALID_CAT_ID);
  });

  it('hands back a cat id in upper-case hex in lower-case hex', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'transfer', intent: transferIntent({ catId: VALID_CAT_ID.toUpperCase() }) },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    if (result.resources.kind !== 'transfer') throw new Error('narrowing');
    expect(result.resources.catId).toBe(VALID_CAT_ID);
  });

  // A cat has no inscription id (HQ FAMILY_UX): `<txid>i<n>` is refused with
  // its own reason, so an agent sending one learns exactly that.
  it.each([
    ['the cat21-ord key `<txid>i0`', `${VALID_CAT_ID}i0`],
    ['an index other than 0', `${VALID_CAT_ID}i42`],
    ['upper-case hex with a suffix', `${VALID_CAT_ID.toUpperCase()}i0`],
    ['an index above the safe-integer range', `${VALID_CAT_ID}i99999999999999999999`],
  ])('rejects an inscription-style catId (%s) as cat-id-has-inscription-suffix', (_label: string, badCatId: string) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'transfer', intent: transferIntent({ catId: badCatId }) },
    });
    expect(result).toEqual({ ok: false, reason: 'cat-id-has-inscription-suffix', detail: badCatId });
  });

  it.each([
    ['empty string', ''],
    ['wrong shape', 'plain-string'],
    ['short txid', '0123'],
    ['63 hex characters', VALID_CAT_ID.slice(1)],
    ['65 hex characters', `${VALID_CAT_ID}0`],
    ['a non-hex character', `${VALID_CAT_ID.slice(1)}g`],
    ['a negative index', `${VALID_CAT_ID}i-1`],
    ['a non-numeric index', `${VALID_CAT_ID}iabc`],
  ])('rejects malformed catId (%s)', (_label: string, badCatId: string) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'transfer', intent: transferIntent({ catId: badCatId as string }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'cat-id-malformed' });
  });

  it('inherits the same recipient + fee checks as mint', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'transfer', intent: transferIntent({ feeRate: 0 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-positive' });
  });
});

/* ──────────────────────────  Buy  ────────────────────────── */

describe('validateCat21Operation — place_bid', () => {
  it('accepts a valid place_bid and returns sellerPaymentScript + the cat id', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent() },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.resources.kind).toBe('place_bid');
    if (result.resources.kind !== 'place_bid') throw new Error('narrowing');
    expect(result.resources.catId).toBe(VALID_CAT_ID);
    expect(result.resources.sellerPaymentScript.length).toBeGreaterThan(0);
  });

  it('rejects an inscription-style catId on a place_bid with its own reason', () => {
    const catId = `${VALID_CAT_ID}i42`;
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent({ catId }) },
    });
    expect(result).toEqual({ ok: false, reason: 'cat-id-has-inscription-suffix', detail: catId });
  });

  it('rejects a malformed catId', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent({ catId: 'not-a-cat' }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'cat-id-malformed' });
  });

  it('rejects zero bidSats', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent({ bidSats: 0 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'price-not-positive' });
  });

  it('rejects a non-positive feeRate', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent({ feeRate: 0 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'fee-rate-not-positive' });
  });

  it('rejects a sellerPaymentAddress on the wrong network', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'place_bid', intent: buyIntent({ sellerPaymentAddress: TESTNET_ADDR }) },
    });
    expect(result).toMatchObject({ ok: false });
  });

  it('rejects place_bid when allowedOperations excludes it', () => {
    const result = validateCat21Operation({
      config: { network: Network.Mainnet, allowedOperations: ['mint'] },
      operation: { kind: 'place_bid', intent: buyIntent() },
    });
    expect(result).toMatchObject({ ok: false, reason: 'operation-kind-not-allowed' });
  });
});

/* ──────────────────────────  Create-ask  ────────────────────────── */

describe('validateCat21Operation — create_ask', () => {
  it('accepts a valid create-ask and returns paymentScript + the cat id', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'create_ask', intent: createAskIntent() },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.resources.kind).toBe('create_ask');
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite priceSats %s', (val: number) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'create_ask', intent: createAskIntent({ priceSats: val }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'price-not-finite-number' });
  });

  it('rejects non-integer priceSats', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'create_ask', intent: createAskIntent({ priceSats: 100.5 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'price-not-integer' });
  });

  it('rejects zero priceSats', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'create_ask', intent: createAskIntent({ priceSats: 0 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'price-not-positive' });
  });

  it('accepts a low positive price (no 546 floor): a cat sells for any price >= 1', () => {
    // The seller's payout is priceSats + sellerInputValue, and the cat
    // UTXO is already >= dust, so a low price never yields a sub-dust
    // payout. ord imposes no amount floor either. Only price > 0 is
    // required (asserted by the zero-price test above).
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'create_ask', intent: createAskIntent({ priceSats: 1 }) },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.resources.kind).toBe('create_ask');
  });

  it('rejects priceSats above maxPriceSats', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxPriceSats: 100_000 },
      operation: { kind: 'create_ask', intent: createAskIntent({ priceSats: 100_001 }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'price-above-cap' });
  });

  it('rejects malformed paymentAddress as payment-address-not-a-bitcoin-address', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'create_ask',
        intent: createAskIntent({ paymentAddress: 'oops' }),
      },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'payment-address-not-a-bitcoin-address',
    });
  });

  it('rejects wrong-network paymentAddress', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'create_ask',
        intent: createAskIntent({ paymentAddress: TESTNET_ADDR }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'payment-address-wrong-network' });
  });

  it('rejects paymentAddress absent from allowedCounterparties', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedCounterparties: [MAINNET_TAPROOT] },
      operation: { kind: 'create_ask', intent: createAskIntent() },
    });
    expect(result).toMatchObject({ ok: false, reason: 'payment-address-not-allowed' });
  });
});

/* ──────────────────────────  Accept-bid  ────────────────────────── */

describe('validateCat21Operation — accept_bid', () => {
  it('accepts a valid accept-bid and returns bidPsbtBytes + the cat id', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'accept_bid', intent: acceptBidIntent() },
    });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.resources.kind).toBe('accept_bid');
    if (result.resources.kind === 'accept_bid') {
      expect(result.resources.bidPsbtBytes.length).toBeGreaterThan(0);
    }
  });

  it('accepts hex-encoded PSBT (the gate prefers hex over base64 when magic matches)', () => {
    // Same magic-prefixed hex as the default fixture; this test
    // exercises the explicit-hex path via a non-default value.
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ bidPsbt: '70736274ff0102030405' }),
      },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects bytes that successfully hex-decode but do not start with the PSBT magic', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'accept_bid', intent: acceptBidIntent({ bidPsbt: 'deadbeef' }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-missing-magic-bytes' });
  });

  it('rejects PSBT bytes that decode but do not start with the magic 0x70 0x73 0x62 0x74 0xff', () => {
    // base64('AAAA') = [0x00, 0x00, 0x00] — decodes but no magic.
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'accept_bid', intent: acceptBidIntent({ bidPsbt: 'AAAA' }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-missing-magic-bytes' });
  });

  it('accepts PSBT bytes that start with the magic (700a000000 hex = magic+padding)', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ bidPsbt: '70736274ff00' }),
      },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects raw string longer than 2 × maxBidPsbtBytes (early DoS short-circuit)', () => {
    const huge = 'A'.repeat(2 * 1024 + 1);
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxBidPsbtBytes: 1024 },
      operation: { kind: 'accept_bid', intent: acceptBidIntent({ bidPsbt: huge }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-too-large' });
  });

  it('rejects decoded PSBT longer than maxBidPsbtBytes (post-decode check)', () => {
    // 18 bytes hex = 9 decoded bytes; cap 5 trips post-decode but the
    // string length is still under 2×5=10 chars so the early
    // short-circuit does NOT fire.
    const result = validateCat21Operation({
      config: { ...mainnetConfig, maxBidPsbtBytes: 5 },
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ bidPsbt: '70736274ff00000000000000ff0000' }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-too-large' });
  });

  it('rejects garbage bidPsbt as bid-psbt-malformed', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ bidPsbt: '???not-base64-or-hex???' }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-malformed' });
  });

  it('rejects empty bidPsbt', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'accept_bid', intent: acceptBidIntent({ bidPsbt: '' }) },
    });
    expect(result).toMatchObject({ ok: false, reason: 'bid-psbt-malformed' });
  });

  it('rejects malformed expectedCatId', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ expectedCatId: 'not-a-cat-id' }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'expected-cat-id-malformed' });
  });

  it('rejects an inscription-style expectedCatId with its own reason', () => {
    const expectedCatId = `${VALID_CAT_ID}i0`;
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: { kind: 'accept_bid', intent: acceptBidIntent({ expectedCatId }) },
    });
    expect(result).toEqual({ ok: false, reason: 'expected-cat-id-has-inscription-suffix', detail: expectedCatId });
  });

  it('rejects expectedPriceSats non-finite', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ expectedPriceSats: NaN }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'expected-price-not-finite-number' });
  });

  it('rejects expectedPriceSats non-integer', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ expectedPriceSats: 21.5 }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'expected-price-not-integer' });
  });

  it('rejects expectedPriceSats non-positive', () => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({ expectedPriceSats: 0 }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'expected-price-not-positive' });
  });

  it.each([
    ['short txid', { txid: 'abc', vout: 0 }],
    ['uppercase txid', { txid: 'A'.repeat(64), vout: 0 }],
    ['negative vout', { txid: '0'.repeat(64), vout: -1 }],
    ['non-integer vout', { txid: '0'.repeat(64), vout: 0.5 }],
    ['vout as string', { txid: '0'.repeat(64), vout: '0' as unknown as number }],
    ['missing fields', {}],
  ])('rejects malformed expectedSellerUtxo (%s)', (_label: string, badUtxo: object) => {
    const result = validateCat21Operation({
      config: mainnetConfig,
      operation: {
        kind: 'accept_bid',
        intent: acceptBidIntent({
          expectedSellerUtxo: badUtxo as { txid: string; vout: number },
        }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'expected-seller-utxo-malformed' });
  });
});

/* ──────────────────────────  allowedOperations  ────────────────────────── */

describe('validateCat21Operation — allowedOperations capability gate', () => {
  it('accepts a mint when allowedOperations includes mint', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedOperations: ['mint'] },
      operation: { kind: 'mint', intent: mintIntent() },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a transfer when allowedOperations is ["mint"]', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedOperations: ['mint'] },
      operation: { kind: 'transfer', intent: transferIntent() },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'operation-kind-not-allowed',
      detail: 'transfer',
    });
  });

  it('rejects a create_ask when allowedOperations is ["mint", "transfer"]', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedOperations: ['mint', 'transfer'] },
      operation: { kind: 'create_ask', intent: createAskIntent() },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'operation-kind-not-allowed',
      detail: 'create_ask',
    });
  });

  it('rejects an accept_bid when allowedOperations omits it', () => {
    const result = validateCat21Operation({
      config: {
        ...mainnetConfig,
        allowedOperations: ['mint', 'transfer', 'create_ask'],
      },
      operation: { kind: 'accept_bid', intent: acceptBidIntent() },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'operation-kind-not-allowed',
      detail: 'accept_bid',
    });
  });

  it('treats an empty allowedOperations array as the permissive default', () => {
    // Wallets that build the config defensively might pass `[]` if the
    // policy slice hasn't been populated yet. That MUST be the
    // permissive default (any kind accepted), not the locked-down
    // "no kinds at all" — otherwise an empty policy would brick the
    // wallet for every operation.
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedOperations: [] },
      operation: { kind: 'mint', intent: mintIntent() },
    });
    expect(result.ok).toBe(true);
  });

  it('fires BEFORE per-operation field validation (no capability leak via reason)', () => {
    // A curious agent must not be able to probe which fields a
    // disallowed operation accepts. Pass a transfer intent with a
    // malformed catId; the gate's response should still be
    // 'operation-kind-not-allowed', NOT 'cat-id-malformed'.
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedOperations: ['mint'] },
      operation: {
        kind: 'transfer',
        intent: transferIntent({ catId: 'not-a-cat-id' }),
      },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'operation-kind-not-allowed',
    });
  });
});

/* ──────────────────────────  Address equivalence  ────────────────────────── */

describe('validateCat21Operation — address equivalence (BIP173 case-insensitive)', () => {
  // Per BIP173 bech32 strings are valid in either ALL-LOWERCASE or
  // ALL-UPPERCASE form and decode to the same address. Allowlist /
  // self-send checks MUST compare scriptPubKey, not literal string,
  // so an agent can't bypass either check by passing a different
  // case to a config that holds the other.

  const MAINNET_ADDR_UPPERCASE = MAINNET_ADDR.toUpperCase();

  it('self-send fires when recipient and ownPaymentAddress differ only in case (mint)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, ownPaymentAddress: MAINNET_ADDR },
      operation: {
        kind: 'mint',
        intent: mintIntent({ recipient: MAINNET_ADDR_UPPERCASE }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'self-send' });
  });

  it('self-send fires when recipient and ownPaymentAddress differ only in case (transfer)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, ownPaymentAddress: MAINNET_ADDR_UPPERCASE },
      operation: {
        kind: 'transfer',
        intent: transferIntent({ recipient: MAINNET_ADDR }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'self-send' });
  });

  it('allowedRecipients matches case-insensitively (mint)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: [MAINNET_ADDR] },
      operation: {
        kind: 'mint',
        intent: mintIntent({ recipient: MAINNET_ADDR_UPPERCASE }),
      },
    });
    expect(result.ok).toBe(true);
  });

  it('allowedRecipients matches case-insensitively (transfer)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: [MAINNET_ADDR_UPPERCASE] },
      operation: {
        kind: 'transfer',
        intent: transferIntent({ recipient: MAINNET_ADDR }),
      },
    });
    expect(result.ok).toBe(true);
  });

  it('allowedCounterparties matches case-insensitively (create_ask)', () => {
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedCounterparties: [MAINNET_ADDR_UPPERCASE] },
      operation: {
        kind: 'create_ask',
        intent: createAskIntent({ paymentAddress: MAINNET_ADDR }),
      },
    });
    expect(result.ok).toBe(true);
  });

  it('different address types (P2WPKH vs P2TR) are NOT equivalent even at scriptPubKey level', () => {
    // Sanity check the equivalence helper: bech32 and bech32m on
    // different witness versions decode to different scripts; the
    // allowlist must not coalesce them.
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: [MAINNET_TAPROOT] },
      operation: {
        kind: 'mint',
        intent: mintIntent({ recipient: MAINNET_ADDR }),
      },
    });
    expect(result).toMatchObject({ ok: false, reason: 'recipient-not-allowed' });
  });

  it('malformed allowlist entry does not crash the check', () => {
    // A typo'd allowlist entry should make the gate skip that entry
    // and reject if no valid entry matches — never throw.
    const result = validateCat21Operation({
      config: { ...mainnetConfig, allowedRecipients: ['typo-address-not-decodable', MAINNET_ADDR] },
      operation: {
        kind: 'mint',
        intent: mintIntent({ recipient: MAINNET_ADDR }),
      },
    });
    expect(result.ok).toBe(true);
  });
});

describe('validateCat21Operation: expectedCatIds and expectedInscriptionIds (ord\'s --inscription list) on create_ask, accept_bid and place_bid', () => {
  const BONUS_CAT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const INSC = '00'.repeat(31) + 'ff' + 'i0';
  // ord's order: the txid bytes in internal order, the displayed hex read from the end.
  const ENDS_LOW = 'ff' + '00'.repeat(31) + 'i0';
  const operationWith = (kind: 'create_ask' | 'accept_bid' | 'place_bid', expectedCatIds: unknown, expectedInscriptionIds: unknown): Cat21Operation => {
    const names = { expectedCatIds: expectedCatIds as string[], expectedInscriptionIds: expectedInscriptionIds as string[] };
    if (kind === 'create_ask') return { kind, intent: createAskIntent(names) };
    if (kind === 'accept_bid') return { kind, intent: acceptBidIntent(names) };
    return { kind, intent: buyIntent(names) };
  };
  const KINDS = ['create_ask', 'accept_bid', 'place_bid'] as const;

  it.each(KINDS)('%s: the cat, its bonus cat and two inscriptions pass, handed back canonical, each list on its own', (kind) => {
    const result = validateCat21Operation({ config: mainnetConfig, operation: operationWith(kind, [BONUS_CAT, VALID_CAT_ID.toUpperCase()], [INSC, ENDS_LOW]) });
    if (!result.ok || result.resources.kind !== kind || !('expectedCatIds' in result.resources)) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
    expect({ catIds: result.resources.expectedCatIds, inscriptionIds: result.resources.expectedInscriptionIds })
      .toEqual({ catIds: [VALID_CAT_ID, BONUS_CAT], inscriptionIds: [ENDS_LOW, INSC] });
  });

  it.each(KINDS)('%s: a lockTime-21 reveal is named in both lists: its txid as a cat, `<txid>i0` as an inscription', (kind) => {
    const result = validateCat21Operation({ config: mainnetConfig, operation: operationWith(kind, [VALID_CAT_ID], [`${VALID_CAT_ID}i0`]) });
    if (!result.ok || result.resources.kind !== kind || !('expectedCatIds' in result.resources)) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
    expect({ catIds: result.resources.expectedCatIds, inscriptionIds: result.resources.expectedInscriptionIds })
      .toEqual({ catIds: [VALID_CAT_ID], inscriptionIds: [`${VALID_CAT_ID}i0`] });
  });

  it.each<[string, unknown, unknown, string, string | undefined]>([
    ['cats missing (an intent built before the field existed)', undefined, [], 'expected-cat-ids-not-an-array', 'undefined'],
    ['cats not an array', VALID_CAT_ID, [], 'expected-cat-ids-not-an-array', VALID_CAT_ID],
    ['no cats (the coin carries the intent\'s cat)', [], [], 'expected-cat-ids-empty', undefined],
    ['a cat entry that is not a cat id', [VALID_CAT_ID, 'cat #42'], [], 'expected-cat-ids-entry-malformed', 'cat #42'],
    ['a cat entry that is not a string', [VALID_CAT_ID, 42], [], 'expected-cat-ids-entry-malformed', '42'],
    ['a cat named by its cat21-ord key', [`${VALID_CAT_ID}i0`], [], 'expected-cat-ids-entry-has-inscription-suffix', `${VALID_CAT_ID}i0`],
    ['an ord inscription in the cat list', [VALID_CAT_ID, INSC], [], 'expected-cat-ids-entry-has-inscription-suffix', INSC],
    ['one cat twice (refused as ord refuses it, not dropped)', [VALID_CAT_ID, BONUS_CAT, VALID_CAT_ID], [], 'expected-cat-ids-duplicate', VALID_CAT_ID],
    ['one cat in two spellings', [VALID_CAT_ID, VALID_CAT_ID.toUpperCase()], [], 'expected-cat-ids-duplicate', VALID_CAT_ID],
    ['cats without the intent\'s own cat', [BONUS_CAT], [], 'expected-cat-ids-missing-cat', VALID_CAT_ID],
    ['inscriptions missing', [VALID_CAT_ID], undefined, 'expected-inscription-ids-not-an-array', 'undefined'],
    ['a cat id in the inscription list', [VALID_CAT_ID], [VALID_CAT_ID], 'expected-inscription-id-malformed', VALID_CAT_ID],
    ['an inscription entry that is not a string', [VALID_CAT_ID], [42], 'expected-inscription-id-malformed', '42'],
    ['one inscription twice', [VALID_CAT_ID], [INSC, INSC], 'expected-inscription-id-duplicate', INSC],
    ['one inscription in two spellings', [VALID_CAT_ID], [INSC, INSC.toUpperCase().replace('I0', 'i0')], 'expected-inscription-id-duplicate', INSC],
  ])('%s: refused on every kind', (_name, cats, inscriptions, reason, detail) => {
    for (const kind of KINDS) {
      expect(validateCat21Operation({ config: mainnetConfig, operation: operationWith(kind, cats, inscriptions) })).toEqual({ ok: false, reason, detail });
    }
  });
});

/* ──────────────────────────  Asset confirmations  ────────────────────────── */

describe('validateCat21Operation — an agent never confirms that assets leave', () => {
  const token = { token: 'a'.repeat(64) };
  it.each([
    ['transfer', () => ({ kind: 'transfer' as const, intent: { ...transferIntent(), assetConsents: [token] } })],
    ['accept_bid', () => ({ kind: 'accept_bid' as const, intent: { ...acceptBidIntent(), assetConsents: [token] } })],
    ['place_bid', () => ({ kind: 'place_bid' as const, intent: { ...buyIntent(), assetConsents: [token] } })],
    ['create_ask', () => ({ kind: 'create_ask' as const, intent: { ...createAskIntent(), assetConsents: [token] } })],
    ['mint', () => ({ kind: 'mint' as const, intent: { ...mintIntent(), assetConsents: [] } })],
  ])('%s with assetConsents is refused, the same intent without them passes', (_kind, operation) => {
    const op = operation();
    expect(validateCat21Operation({ config: mainnetConfig, operation: op })).toEqual({ ok: false, reason: 'asset-consent-not-allowed', detail: op.kind });
    const { assetConsents: _dropped, ...intent } = op.intent;
    expect(validateCat21Operation({ config: mainnetConfig, operation: { ...op, intent } as typeof op })).toMatchObject({ ok: true });
  });
});

describe('validateCat21Operation — an agent never names the wallet\'s own addresses', () => {
  const own = ['bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'];
  it.each([
    ['transfer', () => ({ kind: 'transfer' as const, intent: { ...transferIntent(), ownAddresses: own } })],
    ['accept_bid', () => ({ kind: 'accept_bid' as const, intent: { ...acceptBidIntent(), ownAddresses: own } })],
    ['place_bid', () => ({ kind: 'place_bid' as const, intent: { ...buyIntent(), ownAddresses: own } })],
    ['create_ask', () => ({ kind: 'create_ask' as const, intent: { ...createAskIntent(), ownAddresses: own } })],
    ['mint', () => ({ kind: 'mint' as const, intent: { ...mintIntent(), ownAddresses: [] } })],
  ])('%s with ownAddresses is refused, the same intent without them passes', (_kind, operation) => {
    const op = operation();
    expect(validateCat21Operation({ config: mainnetConfig, operation: op as never })).toEqual({ ok: false, reason: 'own-addresses-not-allowed', detail: op.kind });
    const { ownAddresses: _dropped, ...intent } = op.intent;
    expect(validateCat21Operation({ config: mainnetConfig, operation: { ...op, intent } as never })).toMatchObject({ ok: true });
  });
});
