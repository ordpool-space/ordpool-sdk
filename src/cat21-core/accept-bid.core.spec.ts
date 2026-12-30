import { describe, expect, it, jest } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { BroadcastOutcomeUnknownError } from '../cat21-broadcast/broadcast-response.js';
import { BroadcastPort } from './ports.js';
import { AcceptBidCoreParams, acceptBid, assertSettleMatchesBid, readBidCatUtxo, validateBid } from './accept-bid.core.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { CatUtxoRefusedError, normalizeInscriptionId, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

// Plain NODE unit test — no jsdom. Builds a REAL buyer-signed bid.

const SELLER_PRIV = new Uint8Array(32).fill(2);
const SELLER_KEY = secp256k1.getPublicKey(SELLER_PRIV, true);
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;

// Controlled buyer keypair so we can actually sign the buyer input.
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;

const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buildBidPsbt(): Uint8Array {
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
    feeSats: 1_000,
  });
  // Buyer signs input 1 (their funding) with SIGHASH_ALL; input 0 (seller cat)
  // stays for the seller — exactly the bid a real create-bid produces.
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_PRIV, 1);
  return tx.toPSBT();
}

const params = (over: Partial<AcceptBidCoreParams> = {}): AcceptBidCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
  bidPsbt: buildBidPsbt(),
  expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
  expectedCatIds: [ONE_CAT_ID],
  expectedInscriptionIds: [],
  floorPriceSats: PRICE,
  expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
  ...over,
});

const broadcastPort = (): BroadcastPort => ({ broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }) });

describe('accept-bid.core — validateBid', () => {
  it('accepts a well-formed bid at the floor price', () => {
    const v = validateBid(params());
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.pricePaidSats).toBe(PRICE);
  });

  it('rejects when the floor price is above the bid price', () => {
    const v = validateBid(params({ floorPriceSats: PRICE + 1 }));
    expect(v.ok).toBe(false);
  });

  it('rejects when the seller payment address does not match', () => {
    const v = validateBid(params({ expectedSellerPaymentAddress: toPaymentAddress(BUYER_PAYMENT) }));
    expect(v.ok).toBe(false);
  });
});

describe('accept-bid.core — acceptBid', () => {
  it('refuses to sign a mismatched bid (validator reason surfaced)', async () => {
    await expect(
      acceptBid(params({ floorPriceSats: PRICE + 5_000 }), { catUtxoContent: oneCatUtxoPort, broadcast: broadcastPort() }),
    ).rejects.toThrow(/Bid rejected/);
  });

  it('a valid bid on a cat UTXO that also carries runes is refused before the seller is prompted (ord accept.rs:59-64)', async () => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    const asked: string[] = [];
    await expect(acceptBid(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: {
        inspectCatUtxo: async (outpoint) => {
          asked.push(outpoint);
          // The cat on the coin's first sat: only the runes stand in the way.
          return { indexed: true, assets: [{ kind: 'cat', catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }], runeNames: ['UNCOMMON•GOODS'], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: 546 };
        },
      },
      broadcast: broadcastPort(),
      promptForSignedPsbt: prompt,
    })).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason: 'runes', consentRequest: { action: 'accept-bid', reason: 'runes' } });
    expect(asked).toEqual([`${CAT.txid}:${CAT.vout}`]);
    expect(prompt).not.toHaveBeenCalled();
  });

  describe('a rare sat on the seller\'s coin', () => {
    const withRareAt = (offset: number): CatUtxoContentPort => ({
      inspectCatUtxo: async (o) => ({ ...await oneCatUtxoPort.inspectCatUtxo(o), rareSats: [{ sat: String(1_000_000 + offset), offset, block: 51, kind: 'uncommon' as const }] }),
    });
    /** A bid whose output 0 takes 330 of the coin's 546 sats; the rest is paid out with the price. */
    function bidWithSmallerCatOutput(): Uint8Array {
      const tx = btc.Transaction.fromPSBT(buildBidPsbt());
      const small = new btc.Transaction({ lockTime: 21 });
      small.addInput({ ...tx.getInput(0) });
      const { partialSig: _signed, ...funding } = tx.getInput(1);
      small.addInput(funding);
      small.addOutputAddress(BUYER_RECEIVE, 330n, btc.NETWORK);
      small.addOutputAddress(SELLER_PAYMENT, BigInt(PRICE + CAT.value), btc.NETWORK);
      small.signIdx(BUYER_PRIV, 1);
      return small.toPSBT();
    }
    const accept = async (port: CatUtxoContentPort, over: Partial<AcceptBidCoreParams> = {}) => {
      const prompt = jest.fn((_u: { base64: string; hex: string }) => Promise.reject(new Error('handed to the wallet')));
      const err = await acceptBid(params({ walletType: KnownOrdinalWalletType.xpub, ...over }), { catUtxoContent: port, broadcast: broadcastPort(), promptForSignedPsbt: prompt })
        .then(() => null, (e: unknown) => e);
      return { request: err instanceof CatUtxoRefusedError ? err.consentRequest : null, asked: prompt.mock.calls.length };
    };

    it('goes to the buyer: named before the seller is prompted, and prompted once confirmed', async () => {
      const { request, asked } = await accept(withRareAt(0));
      expect({ items: request?.items.map((i) => [i.kind, i.destination.kind, i.destination.address]), asked }).toEqual({ items: [['rare-sat', 'buyer', BUYER_RECEIVE]], asked: 0 });
      expect(await accept(withRareAt(0), { assetConsents: [{ token: request!.token }] })).toEqual({ request: null, asked: 1 });
    });

    it('behind a smaller output 0 it comes back with the price: nothing to confirm', async () => {
      expect(await accept(withRareAt(400), { bidPsbt: bidWithSmallerCatOutput() })).toEqual({ request: null, asked: 1 });
    });

    it('in front of that border it goes to the buyer', async () => {
      expect((await accept(withRareAt(329), { bidPsbt: bidWithSmallerCatOutput() })).request?.items).toHaveLength(1);
    });
  });

  it('a valid bid reaches the seller signer (watch-only prompt fires)', async () => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    await acceptBid(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: oneCatUtxoPort,
      broadcast: broadcastPort(),
      promptForSignedPsbt: prompt,
    }).catch(() => undefined);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

/** The same bid shape with the buyer paying from a legacy P2PKH coin (nonWitnessUtxo), signed SIGHASH_ALL. */
function buildLegacyBuyerBidPsbt(): Uint8Array {
  const buyerP2pkh = btc.p2pkh(BUYER_PUB, btc.NETWORK);
  const prev = new btc.Transaction({ allowUnknownInputs: true });
  prev.addInput({ txid: 'd'.repeat(64), index: 0 });
  prev.addOutput({ script: buyerP2pkh.script, amount: 100_000n });
  prev.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
  const tx = new btc.Transaction({ lockTime: 21 });
  tx.addInput({ txid: CAT.txid, index: CAT.vout, witnessUtxo: { script: SELLER_P2TR.script, amount: BigInt(CAT.value) }, tapInternalKey: SELLER_KEY.slice(1, 33), sequence: 0xfffffffd });
  tx.addInput({ txid: prev.id, index: 0, nonWitnessUtxo: prev.toBytes(true, false), sequence: 0xfffffffd });
  tx.addOutputAddress(BUYER_RECEIVE, BigInt(CAT.value), btc.NETWORK);
  tx.addOutputAddress(SELLER_PAYMENT, BigInt(PRICE + CAT.value), btc.NETWORK);
  tx.signIdx(BUYER_PRIV, 1);
  return tx.toPSBT();
}

/** The settled tx a seller wallet hands back: buyer input finalized, a key-path witness on input 0. */
function settleHex(bid: Uint8Array, mutate?: (tx: btc.Transaction) => void): string {
  const tx = btc.Transaction.fromPSBT(bid);
  tx.finalizeIdx(1);
  tx.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
  mutate?.(tx);
  return tx.hex;
}

// ord `offer/accept.rs:98-102` refuses a seller input that arrives signed.
describe('accept-bid.core: the seller input arrives unsigned (ord accept.rs:98-102)', () => {
  it('validateBid refuses a bid whose input 0 already carries a signature', () => {
    const tx = btc.Transaction.fromPSBT(buildBidPsbt());
    tx.updateInput(0, { tapKeySig: new Uint8Array(64).fill(9) }, true);
    expect(validateBid(params({ bidPsbt: tx.toPSBT() }))).toMatchObject({ ok: false, reason: 'seller-input-signed' });
  });
});

// ord `offer/accept.rs:125-154` re-checks the signed tx before it is sent.
describe('assertSettleMatchesBid: the checks ord runs after the seller signed (accept.rs:125-154)', () => {
  const bid = buildBidPsbt();

  it('passes a settle with the seller signed and the buyer signature unchanged', () => {
    expect(() => assertSettleMatchesBid(bid, settleHex(bid))).not.toThrow();
  });

  it('refuses a settle whose seller input carries no signature', () => {
    const tx = btc.Transaction.fromPSBT(bid);
    tx.finalizeIdx(1);
    expect(() => assertSettleMatchesBid(bid, tx.hex)).toThrow('the seller input was not signed by the wallet');
  });

  it('refuses a settle whose buyer signature changed', () => {
    const changed = settleHex(bid, (tx) => {
      const w = tx.getInput(1).finalScriptWitness!; // why: finalizeIdx(1) above set it
      tx.updateInput(1, { finalScriptWitness: [new Uint8Array(w[0].length).fill(1), ...w.slice(1)] }, true);
    });
    expect(() => assertSettleMatchesBid(bid, changed)).toThrow('the buyer input 1 signature changed after signing');
  });

  // A legacy P2PKH buyer input finalizes to a scriptSig `<sig> <pubkey>` and
  // no witness; its signature is the scriptSig's first push.
  describe('with a legacy P2PKH buyer input', () => {
    const legacyBid = buildLegacyBuyerBidPsbt();

    it('passes a settle with the seller signed and the buyer signature unchanged', () => {
      const settle = settleHex(legacyBid);
      expect({
        witness: btc.Transaction.fromRaw(hex.decode(settle), { allowUnknownInputs: true, allowUnknownOutputs: true }).getInput(1).finalScriptWitness?.length ?? 0,
        verdict: (() => { try { assertSettleMatchesBid(legacyBid, settle); return 'passed'; } catch (e) { return (e as Error).message; } })(),
      }).toEqual({ witness: 0, verdict: 'passed' });
    });

    it('refuses a settle whose buyer scriptSig signature changed', () => {
      const changed = settleHex(legacyBid, (tx) => {
        const [sig, pub] = btc.Script.decode(tx.getInput(1).finalScriptSig!) as Uint8Array[]; // why: finalizeIdx(1) in settleHex set it
        tx.updateInput(1, { finalScriptSig: btc.Script.encode([new Uint8Array(sig.length).fill(1), pub]) }, true);
      });
      expect(() => assertSettleMatchesBid(legacyBid, changed)).toThrow('the buyer input 1 signature changed after signing');
    });
  });

  it('refuses a settle with an input the bid does not have', () => {
    const t = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true, lockTime: 21 });
    const outpoints = [[CAT.txid, CAT.vout], ['b'.repeat(64), 0], ['c'.repeat(64), 0]] as const;
    for (const [txid, index] of outpoints) t.addInput({ txid, index });
    t.addOutput({ script: SELLER_P2TR.script, amount: 546n });
    for (let i = 0; i < outpoints.length; i++) t.updateInput(i, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
    expect(() => assertSettleMatchesBid(bid, t.hex)).toThrow('3 inputs, the bid has 2');
  });

  it('a settle broadcast that may have gone out carries the signed settle and its txid', async () => {
    const settled = btc.Transaction.fromPSBT(bid);
    settled.updateInput(0, { tapInternalKey: SELLER_KEY.slice(1) }, true);
    settled.signIdx(SELLER_PRIV, 0, [btc.SigHash.ALL, btc.SigHash.DEFAULT]);
    settled.finalize();
    const original = new BroadcastOutcomeUnknownError('broadcast HTTP 502: (empty body)');
    const err = await acceptBid(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: oneCatUtxoPort,
      broadcast: { broadcast: async () => { throw original; } },
      promptForSignedPsbt: async () => base64.encode(settled.toPSBT()),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect((err as BroadcastOutcomeUnknownError).signedTx).toEqual({ txid: settled.id, hex: settled.hex });
    expect((err as BroadcastOutcomeUnknownError).cause).toBe(original);
  });

  it('acceptBid never broadcasts a settle whose buyer signature changed', async () => {
    const broadcast = jest.fn(async () => ({ txid: 'x', channel: 'mempool' as const }));
    const tampered = btc.Transaction.fromPSBT(bid);
    tampered.updateInput(0, { tapInternalKey: SELLER_KEY.slice(1) }, true);
    tampered.signIdx(SELLER_PRIV, 0, [btc.SigHash.ALL, btc.SigHash.DEFAULT]);
    tampered.finalize();
    const w = tampered.getInput(1).finalScriptWitness!; // why: finalize() above set it
    tampered.updateInput(1, { finalScriptWitness: [new Uint8Array(w[0].length).fill(1), ...w.slice(1)] }, true);
    await expect(acceptBid(params({ walletType: KnownOrdinalWalletType.xpub }), {
      catUtxoContent: oneCatUtxoPort,
      broadcast: { broadcast },
      promptForSignedPsbt: async () => base64.encode(tampered.toPSBT()),
    })).rejects.toThrow('This is a different transaction than the one you exported. Upload or paste the one you just signed.');
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('readBidCatUtxo: what the seller hands over', () => {
  const INSC_C = normalizeInscriptionId('c'.repeat(64) + 'i0');
  const assets = [
    { kind: 'cat' as const, catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
    { kind: 'inscription' as const, inscriptionId: INSC_C, number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
  ];
  const port = (on: CatUtxoAsset[], runeNames: string[] = []): CatUtxoContentPort => ({ inspectCatUtxo: async () => ({ indexed: true, assets: on, runeNames, runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) });
  const otherSat = [assets[0], { ...assets[1], satpoint: satpointOf(1_000_400), sat: 1_000_400 }];

  it('with every item named: returns every asset on the UTXO, read at the seller\'s outpoint', async () => {
    const asked: string[] = [];
    const content = await readBidCatUtxo(
      { ...params(), expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [INSC_C] },
      { inspectCatUtxo: async (o) => { asked.push(o); return { indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}; } },
      'accept',
    );
    expect(asked).toEqual([`${CAT.txid}:${CAT.vout}`]);
    expect(content.assets).toEqual(assets);
  });

  it('with only the cat named: refuses the unnamed inscription, as before the names a coin with more than the cat never passed', async () => {
    await expect(readBidCatUtxo(params(), port(assets), 'accept')).rejects.toMatchObject({ reason: 'not-named', catIds: [], inscriptionIds: [INSC_C] });
  });

  it('with an explicit null: lists everything, an ord inscription on another sat included, so the seller can name it', async () => {
    const content = await readBidCatUtxo({ ...params(), expectedCatIds: null, expectedInscriptionIds: null }, port(otherSat), 'accept');
    expect(content.assets).toEqual(otherSat);
  });

  it('with an explicit null: lists a UTXO with runes, runes included, for the seller to name (the accept asks to confirm them)', async () => {
    await expect(readBidCatUtxo({ ...params(), expectedCatIds: null, expectedInscriptionIds: null }, port(assets, ['UNCOMMON•GOODS']), 'accept'))
      .resolves.toMatchObject({ runeNames: ['UNCOMMON•GOODS'] });
  });

  it('a spent coin is told in the words of what the seller is doing, with names and without', async () => {
    const spent: CatUtxoContentPort = { inspectCatUtxo: async () => ({ indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: true }) };
    const unnamed = { ...params(), expectedCatIds: null, expectedInscriptionIds: null };
    const accept = 'The coin this bid asks for has already been spent, so the bid cannot be accepted.';
    const ask = "This cat's coin has already been spent, so it cannot be listed for sale. Load the cat again.";
    await expect(readBidCatUtxo(unnamed, spent, 'accept')).rejects.toMatchObject({ code: 'outpoint-spent', userMessage: accept });
    await expect(readBidCatUtxo(params(), spent, 'accept')).rejects.toMatchObject({ code: 'outpoint-spent', userMessage: accept });
    await expect(readBidCatUtxo(unnamed, spent, 'ask')).rejects.toMatchObject({ code: 'outpoint-spent', userMessage: ask });
    await expect(readBidCatUtxo(params(), spent, 'ask')).rejects.toMatchObject({ code: 'outpoint-spent', userMessage: ask });
  });
});
