/**
 * @test-kind unit
 * Real:   buildCat21TransferPsbt, buildTransfer, simulateTransfer,
 *         simulateCreateOffer, acceptOffer, buildCat21BuyOfferPsbt,
 *         validateCat21BuyOfferPsbt, recommendFunding, changeDustFloor,
 *         estimateTaprootVbytes, createBatchInscribeTransactions
 * Faked:  the cores' IO ports only: the payment wallet's UTXO list
 *         (`UtxosPort`), the funding content scan (`ContentScanPort`), the cat
 *         UTXO content (`CatUtxoContentPort`, in the shape
 *         `cat-utxo-content.fixtures.ts` documents as `inspectCatUtxoViaOrd`'s
 *         answer) and the broadcast (`BroadcastPort`)
 * Proves: the rows of `docs/ord-wallet-parity-mapping.md` that no other spec
 *         pushes through the production code, against cat21-ord
 *         f11b60730ce32461ac40ece116a29b84b618a10f. Each `describe` names its
 *         row id; each case is one variant of that row.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { acceptOffer, AcceptOfferCoreParams } from '../cat21-core/accept-offer.core.js';
import { canonicalInscriptionIds, CatUtxoRefusedError, type CatUtxoAsset, type CatUtxoContent, type CatUtxoContentPort, type CatUtxoRefusalReason } from '../cat21-core/cat-utxo-content.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { createOffer, CreateOfferCoreParams, simulateCreateOffer } from '../cat21-core/create-offer.core.js';
import { BroadcastPort, ContentScanPort, CoreFundingUtxo, UtxosPort } from '../cat21-core/ports.js';
import { buildTransfer, simulateTransfer, TransferCoreParams } from '../cat21-core/transfer.core.js';
import { recommendFunding } from '../cat21-fee/funding-safety.js';
import { estimateTaprootVbytes } from '../cat21-fee/ord-coin-select.js';
import { prepareBuyOfferBuyerInput } from '../cat21-offer/cat21-offer-input-adapter.js';
import { buildCat21BuyOfferPsbt, validateCat21BuyOfferPsbt } from '../cat21-offer/cat21-offer.helper.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { buildCat21TransferPsbt } from '../cat21-transfer/cat21-transfer.helper.js';
import type { BatchInscribeMode } from '../inscribe/inscription-batch.helper.js';
import { createBatchInscribeTransactions } from '../inscribe/inscription-batch.helper.js';
import { Network, toScureNetwork } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

// Keys: compressed secp256k1 points for P2WPKH, x-only for P2TR.
const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_P2WPKH = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_P2TR = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK);
const RECIPIENT_P2TR = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(7)), undefined, btc.NETWORK).address!;

const addressOf = (script: Uint8Array | undefined): string =>
  btc.Address(btc.NETWORK).encode(btc.OutScript.decode(script!));

const coin = (id: string, value: number): CoreFundingUtxo => ({ txid: id.repeat(64).slice(0, 64), vout: 0, value });
const utxosPort = (coins: CoreFundingUtxo[]): UtxosPort => ({ spendableUtxos: async () => coins });
const cleanScan: ContentScanPort = { classify: async () => 'clean' };
const contentPort = (content: CatUtxoContent): CatUtxoContentPort => ({ inspectCatUtxo: async () => content });
/** `oneCatUtxoPort`'s answer (cat-utxo-content.fixtures.ts): one cat, nothing else, both indexes caught up. */
const ONE_CAT: CatUtxoContent = {
  indexed: true, assets: [{ kind: 'cat', id: 'a'.repeat(64) + 'i0', number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }], runeNames: [], runeBalances: null,
};
const CAT_B = 'b'.repeat(64) + 'i0';
const withAssets = (...assets: CatUtxoContent['assets']): CatUtxoContent => ({ ...ONE_CAT, assets: [...ONE_CAT.assets, ...assets] });

const transferParams = (over: Partial<TransferCoreParams> = {}): TransferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsPublicKey: ORDINALS_PUB,
  ordinalsAddress: ORDINALS_P2TR.address!,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_P2WPKH,
  catUtxo: { txid: 'a'.repeat(64), vout: 0, value: 546 },
  recipientAddress: RECIPIENT_P2TR,
  feeRatePerVbyte: 10,
  ...over,
});

const offerParams = (over: Partial<CreateOfferCoreParams> = {}): CreateOfferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_P2WPKH,
  buyerReceiveAddress: ORDINALS_P2TR.address!,
  sellerPaymentAddress: RECIPIENT_P2TR,
  targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: ORDINALS_P2TR.script },
  expectedInscriptionIds: [ONE_CAT_ID],
  priceSats: 21_000,
  feeRatePerVbyte: 10,
  ...over,
});

// ---- CONST-02: ord's default send trims a cat above MAX_POSTAGE (20000,
// transaction_builder.rs:138, strip_value :383-412); the SDK has no cap and
// preserves every size (SEND-05).
describe('CONST-02: no MAX_POSTAGE trim, the cat UTXO keeps its size', () => {
  // 64591 and 45370145 are cat UTXOs on mainnet (cat21-ord /output reads in
  // the mapping inputs, PROD-02); 20001 is the first size ord trims.
  it.each([20_001, 64_591, 45_370_145])('PRESERVE keeps a %i-sat cat whole at output 0', (value) => {
    const built = buildCat21TransferPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Mainnet,
      catUtxo: { txid: 'a'.repeat(64), vout: 0, value, scriptPubKey: ORDINALS_P2TR.script, tapInternalKey: ORDINALS_PUB },
      fundingInputs: [{ txid: 'b'.repeat(64), vout: 0, value: 50_000, scriptPubKey: btc.p2wpkh(PAYMENT_PUB).script }],
      destinations: { recipientAddress: RECIPIENT_P2TR, senderChangeAddress: PAYMENT_P2WPKH },
      feeSats: 1_100,
    });
    expect(btc.Transaction.fromPSBT(built.psbt).getOutput(0).amount).toBe(BigInt(value));
  });
});

// ---- FEE-02: ord's FeeRate accepts 0 (fee_rate.rs:16-25); the SDK refuses it.
describe('FEE-02: a fee rate of 0 is refused before anything is built', () => {
  it.each([
    ['transfer', () => simulateTransfer(transferParams({ feeRatePerVbyte: 0 }), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan })],
    ['offer-create', () => simulateCreateOffer(offerParams({ feeRatePerVbyte: 0 }), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan })],
  ] as const)('%s at 0 sat/vB answers insufficient', async (_op, run) => {
    await expect(run()).resolves.toMatchObject({ status: 'insufficient' });
  });
});

// ---- DUST-01c: an address getMinimumUtxoSize does not classify gets the
// conservative 546 floor instead of its rust-bitcoin `minimal_non_dust`.
describe('DUST-01c: unclassified address forms fall back to the 546 floor', () => {
  it.each([
    // BIP-350 valid witness v2 address (test vector).
    ['witness v2', 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs'],
    ['uppercase bech32 P2WPKH', PAYMENT_P2WPKH.toUpperCase()],
    ['uppercase bech32m P2TR', ORDINALS_P2TR.address!.toUpperCase()],
  ])('%s: changeDustFloor is 546', (_name, address) => {
    expect(changeDustFloor(address)).toBe(546);
  });
});

// ---- SEL-03: ord's add_value loops over several cardinals
// (transaction_builder.rs:337-362); every SDK operation funds from ONE coin.
describe('SEL-03: one funding coin, never two that only cover together', () => {
  it('two clean coins that cover only together answer insufficient', () => {
    const r = recommendFunding(
      [
        { txid: '1'.repeat(64), vout: 0, value: 600, bucket: 'clean' },
        { txid: '2'.repeat(64), vout: 0, value: 600, bucket: 'clean' },
      ],
      1_000,
    );
    expect(r.status).toBe('insufficient');
  });
});

// ---- SEND-02: ord refuses to send an output with additional inscriptions
// (transaction_builder.rs:214-225). The transfer core reads the cat UTXO and
// refuses before any coin is chosen.
describe('SEND-02: the transfer core refuses a cat UTXO ord would not send', () => {
  it.each<[string, CatUtxoContent, string]>([
    ['cats on two sats', withAssets({ kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(1_000_061), sat: 1_000_061 }), 'multiple-cats'],
    ['an ord inscription on another sat than the cat', withAssets({ kind: 'inscription', id: 'c'.repeat(64) + 'i0', number: 7, satpoint: satpointOf(1_000_400), sat: 1_000_400 }), 'additional-inscriptions'],
    ['no cat at all', { ...ONE_CAT, assets: [] }, 'no-cat'],
    ['an index that has not caught up', { ...ONE_CAT, indexed: false }, 'content-unknown'],
  ])('%s: simulateTransfer throws CatUtxoRefusedError', async (_name, content, reason) => {
    await expect(simulateTransfer(transferParams(), {
      catUtxoContent: contentPort(content), utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan,
    })).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason });
  });
});

// ---- SEND-04: ord's default send self-funds from the cat when it covers
// dust + fee (transaction_builder.rs:318-364); the transfer core always needs
// a funding coin, even for a SHRINK whose freed surplus pays the fee.
describe('SEND-04: a SHRINK still needs a coin in the payment wallet', () => {
  it('a 30000-sat cat shrunk to 20000 with an empty payment wallet answers insufficient', async () => {
    const sim = await simulateTransfer(
      transferParams({ catUtxo: { txid: 'a'.repeat(64), vout: 0, value: 30_000 }, targetPostageSats: 20_000 }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([]), scan: cleanScan },
    );
    expect(sim.status).toBe('insufficient');
  });
});

// ---- SEND-10: ord sends change to its own change address
// (transaction_builder.rs:170-182); the SDK sends it to the payment address.
describe('SEND-10: transfer change goes to the payment address', () => {
  it.each([
    ['separate payment address (P2WPKH payment, P2TR ordinals)', transferParams()],
    ['one address for everything (P2TR)', transferParams({ paymentPublicKey: ORDINALS_PUB, paymentAddress: ORDINALS_P2TR.address! })],
  ])('%s', (_name, params) => {
    const built = buildTransfer(params, coin('c', 100_000), 2_000, true);
    expect(addressOf(btc.Transaction.fromPSBT(built.psbt).getOutput(1).script)).toBe(params.paymentAddress);
  });
});

// ---- SEND-12: ord sizes every input as a taproot key-path spend
// (transaction_builder.rs:451-475); the transfer core measures the real inputs.
describe('SEND-12: the transfer fee is sized on the real input types', () => {
  it('all taproot: the measured vsize equals ord\'s all-taproot estimate', async () => {
    const sim = await simulateTransfer(
      transferParams({ paymentPublicKey: ORDINALS_PUB, paymentAddress: ORDINALS_P2TR.address! }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    expect(sim.vsize).toBe(estimateTaprootVbytes(2, [34, 34]));
  });

  it('P2WPKH payment input: the measured vsize exceeds ord\'s all-taproot estimate', async () => {
    const sim = await simulateTransfer(
      transferParams(),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    expect(sim.vsize).toBeGreaterThan(estimateTaprootVbytes(2, [34, 22]));
  });
});

// ---- OFC-07: ord gives the seller input a P2WPKH-shaped witness for any
// seller (offer/create.rs:81-106); the SDK sizes it by the seller's script.
describe('OFC-07: the offer fee is sized on the seller input\'s real type', () => {
  it('a P2TR seller input weighs less than a P2WPKH one', async () => {
    const run = (scriptPubKey: Uint8Array) => simulateCreateOffer(
      offerParams({ targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey } }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    const p2tr = await run(ORDINALS_P2TR.script);
    const p2wpkh = await run(btc.p2wpkh(PAYMENT_PUB).script);
    expect(p2wpkh.vsize! - p2tr.vsize!).toBeGreaterThan(0);
  });
});

// ---- Offer accept fixtures: a real buyer-signed offer.
const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buyerSignedOffer(sighashField: 'absent' | 'SIGHASH_ALL'): Uint8Array {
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
    destinations: { buyerReceiveAddress: BUYER_RECEIVE, sellerPaymentAddress: SELLER_PAYMENT, buyerChangeAddress: BUYER_PAYMENT },
    priceSats: PRICE,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  if (sighashField === 'SIGHASH_ALL') tx.updateInput(1, { sighashType: btc.SigHash.ALL });
  tx.signIdx(BUYER_PRIV, 1, [btc.SigHash.ALL]);
  return tx.toPSBT();
}

// ---- OFA-01: ord's accept bails on ANY sighash field (offer/accept.rs:32-40);
// the SDK validator also accepts the field set to SIGHASH_ALL.
describe('OFA-01: the seller validator accepts an absent or SIGHASH_ALL sighash field', () => {
  it.each(['absent', 'SIGHASH_ALL'] as const)('buyer input sighash field %s: the offer validates', (field) => {
    const v = validateCat21BuyOfferPsbt({
      psbt: buyerSignedOffer(field),
      expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
      floorPriceSats: PRICE,
      expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
      network: Network.Mainnet,
    });
    expect(v.ok).toBe(true);
  });
});

// ---- OFA-04 / OFA-11: ord's accept (offer/accept.rs, ord 5a0d2d77) takes a
// repeatable --inscription and refuses, in this order, a name passed twice,
// runes, an input with no inscription, an inscription on the input that was
// not named, and a named one that is not on the input. Where on the output an
// inscription sits plays no part. Under cat21-ord a cat counts with its
// cat21-ord inscription id, so a cat and its bonus cat are two names.
// acceptOffer applies the rule before the seller is prompted; the buyer's
// simulateCreateOffer and createOffer apply the same rule to the buyer's names.
// OFA-14, beyond ord: an item away from offset 0 of the coin is refused.
describe('OFA-04 / OFA-11: the seller names every cat and inscription on the outgoing input', () => {
  const OUTPOINT = `${CAT.txid}:${CAT.vout}`;
  const CAT_A = ONE_CAT_ID;
  const INSC = 'c'.repeat(64) + 'i0';
  const BONUS_CAT: CatUtxoAsset = { kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(1_000_000), sat: 1_000_000 };
  const CAT_OTHER_SAT: CatUtxoAsset = { ...BONUS_CAT, satpoint: satpointOf(1_000_061), sat: 1_000_061 };
  const INSC_SAME_SAT: CatUtxoAsset = { kind: 'inscription', id: INSC, number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 };
  const INSC_OTHER_SAT: CatUtxoAsset = { ...INSC_SAME_SAT, satpoint: satpointOf(1_000_400), sat: 1_000_400 };
  // Two ids whose order differs between ord (txid bytes in internal order,
  // the displayed hex read from the end) and the displayed strings.
  const LOW_FIRST_BYTE = '00'.repeat(31) + 'ff' + 'i0';
  const HIGH_FIRST_BYTE = 'ff' + '00'.repeat(31) + 'i0';
  const inscAt = (id: string, sat: number): CatUtxoAsset => ({ kind: 'inscription', id, number: null, satpoint: satpointOf(sat), sat });

  const acceptParams = (ids: readonly string[]): AcceptOfferCoreParams => ({
    walletType: KnownOrdinalWalletType.xpub,
    network: Network.Mainnet,
    ordinalsAddress: SELLER_P2TR.address!,
    ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
    offerPsbt: buyerSignedOffer('absent'),
    expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
    expectedInscriptionIds: ids,
    floorPriceSats: PRICE,
    expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
  });
  const broadcast: BroadcastPort = { broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }) };
  const accept = async (content: CatUtxoContent, ids: readonly string[]) => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    const outcome = await acceptOffer(acceptParams(ids), { catUtxoContent: contentPort(content), broadcast, promptForSignedPsbt: prompt })
      .catch((e: unknown) => e);
    return { prompt, outcome };
  };

  it.each<[string, CatUtxoContent, string[]]>([
    ['one cat, named', ONE_CAT, [CAT_A]],
    ['a cat and its bonus cat on the same sat, both named', withAssets(BONUS_CAT), [CAT_A, CAT_B]],
    ['a cat and its bonus cat, named in the other order', withAssets(BONUS_CAT), [CAT_B, CAT_A]],
    ['two inscriptions on one sat (a cat and an ord inscription), both named', withAssets(INSC_SAME_SAT), [CAT_A, INSC]],
    ['an ord inscription and no cat, named', { ...ONE_CAT, assets: [INSC_SAME_SAT] }, [INSC]],
    ['a name in upper-case hex', ONE_CAT, [CAT_A.slice(0, 64).toUpperCase() + 'i0']],
  ])('%s: the seller is prompted', async (_name, content, ids) => {
    const { prompt } = await accept(content, ids);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it.each<[string, CatUtxoContent, string[], CatUtxoRefusalReason, string[], string]>([
    ['the bonus cat on the same sat not named', withAssets(BONUS_CAT), [CAT_A], 'unexpected-inscriptions', [CAT_B],
      `unexpected outgoing inscription ${CAT_B}`],
    ['only the bonus cat named', withAssets(BONUS_CAT), [CAT_B], 'unexpected-inscriptions', [CAT_A],
      `unexpected outgoing inscription ${CAT_A}`],
    ['an ord inscription on the cat\'s sat not named', withAssets(INSC_SAME_SAT), [CAT_A], 'unexpected-inscriptions', [INSC],
      `unexpected outgoing inscription ${INSC}`],
    ['an ord inscription on another sat not named: the ord check comes before OFA-14', withAssets(INSC_OTHER_SAT), [CAT_A], 'unexpected-inscriptions', [INSC],
      `unexpected outgoing inscription ${INSC}`],
    ['a cat on another sat not named', withAssets(CAT_OTHER_SAT), [CAT_A], 'unexpected-inscriptions', [CAT_B],
      `unexpected outgoing inscription ${CAT_B}`],
    ['two not named, listed in ord\'s order', withAssets(inscAt(LOW_FIRST_BYTE, 1_000_001), inscAt(HIGH_FIRST_BYTE, 1_000_002)), [CAT_A],
      'unexpected-inscriptions', [HIGH_FIRST_BYTE, LOW_FIRST_BYTE], `unexpected outgoing inscription ${HIGH_FIRST_BYTE}, ${LOW_FIRST_BYTE}`],
    ['a named cat not on the UTXO', ONE_CAT, [CAT_A, CAT_B], 'missing-inscriptions', [CAT_B],
      `outgoing input ${OUTPOINT} does not contain inscription ${CAT_B}`],
    ['two named ones not on the UTXO, listed in ord\'s order', ONE_CAT, [CAT_A, LOW_FIRST_BYTE, HIGH_FIRST_BYTE], 'missing-inscriptions',
      [HIGH_FIRST_BYTE, LOW_FIRST_BYTE], `outgoing input ${OUTPOINT} does not contain inscription ${HIGH_FIRST_BYTE}, ${LOW_FIRST_BYTE}`],
    ['one not named and one missing: unexpected comes first, as in ord', withAssets(BONUS_CAT), [CAT_A, INSC], 'unexpected-inscriptions', [CAT_B],
      `unexpected outgoing inscription ${CAT_B}`],
    ['a name passed twice', withAssets(BONUS_CAT), [CAT_A, CAT_B, CAT_A], 'duplicate-inscription', [CAT_A],
      `inscription ${CAT_A} passed more than once`],
    ['one id in two spellings', ONE_CAT, [CAT_A, CAT_A.slice(0, 64).toUpperCase() + 'i0'], 'duplicate-inscription', [CAT_A],
      `inscription ${CAT_A} passed more than once`],
    ['a name passed twice on a UTXO with runes: the names are checked first, as in ord', { ...ONE_CAT, runeNames: ['UNCOMMON•GOODS'], runeBalances: null }, [CAT_A, CAT_A],
      'duplicate-inscription', [CAT_A], `inscription ${CAT_A} passed more than once`],
    ['nothing on the UTXO', { ...ONE_CAT, assets: [] }, [CAT_A], 'no-inscriptions', [], 'outgoing input contains no inscriptions'],
    ['runes on the UTXO', { ...ONE_CAT, runeNames: ['UNCOMMON•GOODS'], runeBalances: { 'UNCOMMON•GOODS': { amount: '1000', divisibility: 0, symbol: '⧉' } } }, [CAT_A], 'runes', [],
      'This coin also carries runes (UNCOMMON•GOODS 1000\u00a0⧉). Moving it would move them too.'],
    ['a cat and an ord inscription on different sats of one UTXO, both named (OFA-14)', withAssets(INSC_OTHER_SAT), [CAT_A, INSC], 'offset-not-zero', [INSC],
      `outgoing input ${OUTPOINT} carries inscription ${INSC} away from offset 0`],
    ['cats on two sats of one UTXO, both named (OFA-14)', withAssets(CAT_OTHER_SAT), [CAT_A, CAT_B], 'offset-not-zero', [CAT_B],
      `outgoing input ${OUTPOINT} carries inscription ${CAT_B} away from offset 0`],
    ['the only item away from offset 0, named (OFA-14)', { ...ONE_CAT, assets: [INSC_OTHER_SAT] }, [INSC], 'offset-not-zero', [INSC],
      `outgoing input ${OUTPOINT} carries inscription ${INSC} away from offset 0`],
  ])('%s: refused, the seller is never prompted', async (_name, content, ids, reason, inscriptionIds, message) => {
    const { prompt, outcome } = await accept(content, ids);
    expect(outcome).toBeInstanceOf(CatUtxoRefusedError);
    expect(outcome).toMatchObject({ reason, inscriptionIds, message, outpoint: OUTPOINT });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a cat and an ord inscription with one id (a lockTime-21 reveal) are one name: named once, the seller is prompted; named twice, refused', async () => {
    const both = { ...ONE_CAT, assets: [ONE_CAT.assets[0], { ...INSC_SAME_SAT, id: CAT_A }] };
    expect((await accept(both, [CAT_A])).prompt).toHaveBeenCalledTimes(1);
    expect((await accept(both, both.assets.map((a) => a.id))).outcome).toMatchObject({ reason: 'duplicate-inscription', inscriptionIds: [CAT_A] });
    expect((await accept(both, canonicalInscriptionIds(both.assets.map((a) => a.id)))).prompt).toHaveBeenCalledTimes(1);
  });

  it('a name passed twice is refused before the UTXO is read, as ord checks the names first', async () => {
    const inspectCatUtxo = jest.fn(async (): Promise<CatUtxoContent> => { throw new Error('index down'); });
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    const outcome = await acceptOffer(acceptParams([CAT_A, CAT_A]), { catUtxoContent: { inspectCatUtxo }, broadcast, promptForSignedPsbt: prompt })
      .catch((e: unknown) => e);
    expect(outcome).toMatchObject({ name: 'CatUtxoRefusedError', reason: 'duplicate-inscription', inscriptionIds: [CAT_A] });
    expect(inspectCatUtxo).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  it('an index that has not caught up: refused as unknown content, the seller is never prompted', async () => {
    const { prompt, outcome } = await accept({ ...ONE_CAT, indexed: false }, [CAT_A]);
    expect(outcome).toMatchObject({ name: 'CatUtxoRefusedError', reason: 'content-unknown', unknownCause: { kind: 'not-indexed' } });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a name that is not an inscription id throws before the seller is prompted', async () => {
    const { prompt, outcome } = await accept(ONE_CAT, [CAT_A, 'cat #1']);
    expect(outcome).toEqual(new TypeError('invalid inscription id cat #1'));
    expect(prompt).not.toHaveBeenCalled();
  });

  it('OFA-14: the dialog sentence names the cat away from offset 0 by its number', async () => {
    const { outcome } = await accept(withAssets(CAT_OTHER_SAT), [CAT_A, CAT_B]);
    expect(outcome).toMatchObject({
      reason: 'offset-not-zero',
      userMessage: 'Cat #2 does not sit on the first sat of this coin. A coin like this cannot be traded for now.',
    });
  });

  it('the dialog sentence names the unnamed bonus cat by its number; the error keeps ord\'s wording', async () => {
    const { outcome } = await accept(withAssets(BONUS_CAT), [CAT_A]);
    expect(outcome).toMatchObject({
      message: `unexpected outgoing inscription ${CAT_B}`,
      userMessage: 'This coin also carries Cat #2, which is not named. Moving it would move it too.',
    });
  });

  describe('the buyer\'s bid applies the same rule to the buyer\'s names', () => {
    const port = contentPort(withAssets(BONUS_CAT));
    const funding = { utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan };

    it('a cat and its bonus cat, both named: the bid is ready', async () => {
      const sim = await simulateCreateOffer(offerParams({ expectedInscriptionIds: [CAT_A, CAT_B] }), { ...funding, catUtxoContent: port });
      expect(sim.status).toBe('ready');
      expect(sim.catUtxoContent.assets.map((a) => a.id)).toEqual([CAT_A, CAT_B]);
    });

    it('the bonus cat not named: refused, naming it', async () => {
      await expect(simulateCreateOffer(offerParams({ expectedInscriptionIds: [CAT_A] }), { ...funding, catUtxoContent: port }))
        .rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason: 'unexpected-inscriptions', inscriptionIds: [CAT_B] });
    });

    it('no names yet: the preview lists everything on the UTXO, and createOffer refuses to build', async () => {
      const sim = await simulateCreateOffer(offerParams({ expectedInscriptionIds: null }), { ...funding, catUtxoContent: port });
      expect(sim.catUtxoContent.assets.map((a) => a.id)).toEqual([CAT_A, CAT_B]);
      const signBuyerInputs = jest.fn(async (psbt: Uint8Array) => psbt);
      await expect(createOffer(offerParams({ expectedInscriptionIds: null }), { ...funding, catUtxoContent: port, signOffer: { signBuyerInputs } }, { assetSpend: 'refuse' }))
        .rejects.toThrow('Name every cat and inscription on the seller UTXO (expectedInscriptionIds) before creating the offer');
      expect(signBuyerInputs).not.toHaveBeenCalled();
    });
  });
});

// ---- INS-06: ord's reveal inputs signal RBF (batch/plan.rs:718-736); every
// SDK reveal input is final. The single and child reveals are pinned in their
// own specs; this is the batch reveal (built by the child-reveal builder).
describe('INS-06: a batch reveal never signals RBF', () => {
  const scureNetwork = toScureNetwork(Network.Mainnet);
  const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
  const enc = (s: string) => new TextEncoder().encode(s);

  it.each<BatchInscribeMode>(['separate-outputs', 'shared-output', 'same-sat'])('%s: every reveal input is 0xffffffff', (mode) => {
    const r = createBatchInscribeTransactions({
      mode,
      inscriptions: [
        { body: enc('one'), contentType: 'text/plain;charset=utf-8' },
        { body: enc('two'), contentType: 'text/plain;charset=utf-8' },
      ],
      recipientAddress: RECIPIENT_P2TR,
      paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 1_000_000, status: { confirmed: true } },
      paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
      paymentAddress: btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scureNetwork, true).address!,
      feeRatePerVbyte: 3,
      network: Network.Mainnet,
    });
    const reveal = btc.Transaction.fromRaw(hex.decode(r.revealHex));
    expect(Array.from({ length: reveal.inputsLength }, (_, i) => reveal.getInput(i).sequence)).toEqual([0xffffffff]);
  });
});
