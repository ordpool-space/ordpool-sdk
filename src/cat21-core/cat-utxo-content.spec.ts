/**
 * @jest-environment node
 *
 * Covers:  catUtxoRefusal, assertCatUtxoMovable, inspectCatUtxoViaOrd,
 *          compareInscriptionIds, readBidAcceptContent, and the check inside
 *          simulateTransfer and simulateCreateBid (ord's accept rule through
 *          acceptBid: ord-wallet-parity.contract.spec, OFA-04 / OFA-11)
 * Faked:   the cat UTXO port (its answer is the case under test); for
 *          inspectCatUtxoViaOrd, `fetch`, answering the captured cat21-ord
 *          bodies (`cats-at-output.fixtures.ts`) and ord `/output` shapes
 *          (`utxo-content.fixtures.ts`)
 * Proves:  a transfer moves everything on the cat's sat (bonus cats, an ord
 *          inscription on the same sat) as one unit and names it in the
 *          result; anything on another sat, runes, no cat or unknown content
 *          is refused before any coin is chosen or anything is signed (ord
 *          `wallet send`). A bid names everything on the seller's UTXO, as
 *          ord's `offer accept` does.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { shortenIdentifier } from '../format/short-id.js';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture, ordInscriptionFixture } from '../cat21-ord/cats-at-output.fixtures.js';
import { catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { RARE_SAT_MAX_LISTED } from '../cat21-mint/utxo-content.types.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import {
  CatUtxoAsset,
  CatUtxoContent,
  CatUtxoContentPort,
  CatUtxoRefusedError,
  CatUtxoUnknownCause,
  assertBidAcceptable,
  assertCatUtxoMovable,
  catUtxoAssetLabel,
  catUtxoRefusal,
  catUtxoAwareFailure,
  compareInscriptionIds,
  normalizeInscriptionId,
  parseCatId,
  readBidAcceptContent,
  type CatId,
  type InscriptionId,
  type NamedCoinContent,
} from './cat-utxo-content.js';
import { simulateTransfer } from './transfer.core.js';
import { simulateCreateBid } from './create-bid.core.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { OUTSPEND_ANSWERS } from '../cat21-mint/coin-answers.fixtures.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

const CAT_A = parseCatId('a'.repeat(64));
const CAT_B = parseCatId('b'.repeat(64));
const INSCRIPTION = normalizeInscriptionId('c'.repeat(64) + 'i0');

const SAT = 1_000_000;
const cat = (catId: CatId, sat: number, number: number | null = null): CatUtxoAsset => ({ kind: 'cat', catId, number, satpoint: satpointOf(sat), sat });
const insc = (inscriptionId: InscriptionId, sat: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId, number: 7, satpoint: satpointOf(sat), sat });
const oneCat = (over: Partial<CatUtxoContent> = {}): CatUtxoContent => ({
  indexed: true, assets: [cat(CAT_A, SAT, 1)], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, ...over,
});
/** The cat plus `extra` assets. */
const withAssets = (...extra: CatUtxoAsset[]): CatUtxoContent => oneCat({ assets: [cat(CAT_A, SAT, 1), ...extra] });
const portAnswering = (content: CatUtxoContent): CatUtxoContentPort & { asked: string[] } => {
  const asked: string[] = [];
  return { asked, inspectCatUtxo: async (outpoint) => { asked.push(outpoint); return content; } };
};

afterEach(() => { jest.restoreAllMocks(); });

describe('catUtxoRefusal', () => {
  it.each<[string, CatUtxoContent, string | null]>([
    ['one cat, nothing else', oneCat(), null],
    ['a cat and its bonus cat on the same sat (one unit)', withAssets(cat(CAT_B, SAT, 2)), null],
    ['a cat and an ord inscription on the same sat (one unit)', withAssets(insc(INSCRIPTION, SAT)), null],
    ['cats on two different sats', withAssets(cat(CAT_B, SAT + 61, 2)), 'multiple-cats'],
    ['an ord inscription on another sat than the cat', withAssets(insc(INSCRIPTION, SAT + 400)), 'additional-inscriptions'],
    // Without --index-sats both indexes give no sat number; the satpoint alone decides, as in ord.
    ['two cats with no sat number on two satpoints', oneCat({ assets: [
      { kind: 'cat', catId: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'cat', catId: CAT_B, number: 2, satpoint: satpointOf(546), sat: null },
    ] }), 'multiple-cats'],
    ['a cat and an ord inscription with no sat number on one satpoint', oneCat({ assets: [
      { kind: 'cat', catId: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'inscription', inscriptionId: INSCRIPTION, number: 7, satpoint: satpointOf(0), sat: null },
    ] }), null],
    ['a cat and an ord inscription with no sat number on two satpoints', oneCat({ assets: [
      { kind: 'cat', catId: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'inscription', inscriptionId: INSCRIPTION, number: 7, satpoint: satpointOf(546), sat: null },
    ] }), 'additional-inscriptions'],
    ['runes besides the cat', oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null }), 'runes'],
    ['no cat', oneCat({ assets: [] }), 'no-cat'],
    ['only an ord inscription, no cat', oneCat({ assets: [insc(INSCRIPTION, SAT)] }), 'no-cat'],
    ['an index has not caught up', oneCat({ indexed: false }), 'content-unknown'],
  ])('%s', (_name, content, reason) => {
    expect(catUtxoRefusal(content)?.reason ?? null).toBe(reason);
  });
});

describe('assertCatUtxoMovable', () => {
  // The refusal is shown verbatim in a confirmation dialog that already
  // names the coin, so every sentence says "this coin" and none carries the
  // outpoint, which code and agents read from `CatUtxoRefusedError.outpoint`.
  const OUTPOINT = `${'9'.repeat(64)}:0`;
  it.each<[string, CatUtxoContent | Error, string, CatUtxoUnknownCause | null]>([
    ['no cat', oneCat({ assets: [] }), 'This coin carries no cat.', null],
    ['an index has not caught up', oneCat({ indexed: false }), 'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.', { kind: 'not-indexed' }],
    ['the read got no answer', new Error('Failed to fetch'), 'This coin could not be read, so it cannot be moved safely. Try again.', { kind: 'read-failed', detail: 'Failed to fetch' }],
    ['an index answered 503', new OrdHttpStatusError('cat21-ord x answered 503', 503, 'x'), 'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.', { kind: 'http-status', status: 503, detail: 'cat21-ord x answered 503' }],
    ['cats on two sats', withAssets(cat(CAT_B, SAT + 61, 2)), 'This coin carries Cat #1 and, on another sat, Cat #2. Moving it would move all of them.', null],
    ['runes', oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null }), 'This coin also carries Rune UNCOMMON•GOODS (amount unknown). Moving it would move the rune too.', null],
    ['two runes', oneCat({ runeNames: ['RUNE•A', 'RUNE•B'], runeBalances: null }), 'This coin also carries Rune RUNE•A (amount unknown) and Rune RUNE•B (amount unknown). Moving it would move them too.', null],
    ['three runes', oneCat({ runeNames: ['RUNE•A', 'RUNE•B', 'RUNE•C'], runeBalances: null }), 'This coin also carries Rune RUNE•A (amount unknown), Rune RUNE•B (amount unknown) and Rune RUNE•C (amount unknown). Moving it would move them too.', null],
    ['more runes than are named one by one', oneCat({ runeNames: Array.from({ length: 12 }, (_, i) => `RUNE•${String.fromCharCode(65 + i)}`), runeBalances: null }), 'This coin also carries 12 runes. Moving it would move them too.', null],
  ])('the refusal sentence for %s names no outpoint and carries its cause', async (_name, answer, sentence, unknownCause) => {
    const port: CatUtxoContentPort = answer instanceof Error
      ? { inspectCatUtxo: async () => { throw answer; } }
      : portAnswering(answer);
    const err = await assertCatUtxoMovable(port, OUTPOINT, 'transfer').catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ message: err.message, outpoint: err.outpoint, unknownCause: err.unknownCause })
      .toEqual({ message: sentence, outpoint: OUTPOINT, unknownCause });
  });

  it('an asset without a satpoint on this output is unknown content with the cause "unplaced"', async () => {
    const content = oneCat({ assets: [{ kind: 'cat', catId: CAT_A, number: 1, satpoint: null, sat: null }] });
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0', 'transfer').catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ reason: err.reason, unknownCause: err.unknownCause }).toEqual({ reason: 'content-unknown', unknownCause: { kind: 'unplaced' } });
  });

  it('names what is on the coin in the error (cats, inscriptions, runes)', async () => {
    const content = withAssets(cat(CAT_B, SAT + 1, 2));
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0', 'transfer').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    expect((err as CatUtxoRefusedError).reason).toBe('multiple-cats');
    expect((err as CatUtxoRefusedError).content).toEqual(content);
    // The sentence is read by a person in a dialog that already shows the
    // coin: it says "this coin", and the outpoint rides on its own field.
    expect((err as CatUtxoRefusedError).outpoint).toBe('o:0');
    expect((err as CatUtxoRefusedError).message).toBe(
      'This coin carries Cat #1 and, on another sat, Cat #2. Moving it would move all of them.',
    );
    expect(catUtxoAwareFailure(err, () => { throw new Error('not this path'); }, 'raw')).toEqual({
      errorMessage: (err as Error).message, userMessage: keepNumbersOnOneLine((err as Error).message), userMessageCounts: [], failureCode: 'cat-utxo-refused',
    });
  });

  // Every refusal that has a list names what is on the coin: a refusal without
  // names informs nobody (HQ rule on funding notices).
  it('names every unplaced asset (no satpoint) in the refusal, by cat number and inscription id', async () => {
    const content = oneCat({ assets: [
      { kind: 'cat', catId: CAT_A, number: 1, satpoint: null, sat: null },
      { kind: 'inscription', inscriptionId: INSCRIPTION, number: 7, satpoint: null, sat: null },
    ] });
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0', 'transfer').catch((e: unknown) => e);
    expect((err as CatUtxoRefusedError).reason).toBe('content-unknown');
    expect((err as CatUtxoRefusedError).content?.assets).toEqual(content.assets);
    expect((err as Error).message).toBe(
      `This coin carries Cat #1, Inscription ${shortenIdentifier(INSCRIPTION)}, and the index does not say where on the coin they sit, so it cannot be moved safely.`,
    );
  });

  it('names the cat and the inscription on another sat in the refusal', async () => {
    const err = await assertCatUtxoMovable(portAnswering(withAssets(insc(INSCRIPTION, SAT + 400))), 'o:0', 'transfer').catch((e: unknown) => e);
    expect((err as Error).message).toBe(`This coin carries Cat #1 and, on another sat, Inscription ${shortenIdentifier(INSCRIPTION)}. Moving it would move all of them.`);
  });

  it('names everything on the cat\'s sat first, then everything on another sat', async () => {
    const other = normalizeInscriptionId('d'.repeat(64) + 'i0');
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT), insc(other, SAT + 400));
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0', 'transfer').catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      `This coin carries Cat #1, Cat #2, Inscription ${shortenIdentifier(INSCRIPTION)} and, on another sat, Inscription ${shortenIdentifier(other)}. Moving it would move all of them.`,
    );
  });

  it('returns what moves: every asset on the cat\'s sat', async () => {
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT));
    await expect(assertCatUtxoMovable(portAnswering(content), 'o:0', 'transfer')).resolves.toEqual(content);
  });

  it('a failed read is unknown content, never "only the cat"', async () => {
    const failing: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('ord down'); } };
    await expect(assertCatUtxoMovable(failing, 'o:0', 'transfer')).rejects.toMatchObject({ reason: 'content-unknown', content: null });
  });
});

describe('inspectCatUtxoViaOrd', () => {
  const ORD = 'https://ord.ordpool.space';
  const CAT21ORD = 'https://ord.cat21.space';
  const ELECTRS = 'https://electrs.test';

  function route(ord: unknown, ordInscription: unknown = ordInscriptionFixture) {
    const spy = jest.fn((url: string) => {
      if (url.startsWith(ELECTRS)) return new Response(JSON.stringify(OUTSPEND_ANSWERS.unspent), { status: 200 });
      if (url.startsWith(`${CAT21ORD}/inscription/`)) return new Response(JSON.stringify(cat21OrdCatInscriptionFixture), { status: 200 });
      if (url.startsWith(`${ORD}/inscription/`)) return new Response(JSON.stringify(ordInscription), { status: 200 });
      if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify(cat21OrdOutputWithCatFixture), { status: 200 });
      return new Response(JSON.stringify(ord), { status: 200 });
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = spy as unknown as typeof fetch;
  }
  const ordOutput = (over: Record<string, unknown> = {}) =>
    ({ indexed: true, inscriptions: [], runes: {}, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges, value: cat21OrdOutputWithCatFixture.value, ...over });

  // The ord inscription is the captured stock-ord answer, placed on the cat's
  // output: its satpoint names that output, as ord reports an inscription that
  // shares the cat's sat. Both captured answers carry `satpoint` as
  // `<txid>:<vout>:<offset>`, the form compared here.
  const OUT = cat21OrdOutputWithCatFixture.outpoint;
  const onCatSat = { ...ordInscriptionFixture, satpoint: `${OUT}:0` };

  // Through the real readers: what reached the refusal decides its sentence.
  // A status the index answered and a request that never got an answer are
  // different next steps, and neither is "the indexes are behind".
  it('cat21-ord answering 503 to /output refuses with cause http-status 503', async () => {
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (url: string) => url.startsWith(ELECTRS)
      ? new Response(JSON.stringify(OUTSPEND_ANSWERS.unspent), { status: 200 })
      : url.startsWith(CAT21ORD)
        ? new Response('busy', { status: 503 })
        : new Response(JSON.stringify(ordOutput()), { status: 200 })) as unknown as typeof fetch;
    const port: CatUtxoContentPort = { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES }) };
    const err = await assertCatUtxoMovable(port, OUT, 'transfer').catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ kind: err.unknownCause?.kind, status: err.unknownCause?.kind === 'http-status' ? err.unknownCause.status : null, message: err.message })
      .toEqual({ kind: 'http-status', status: 503, message: 'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.' });
  });

  it('an aborted fetch (the page unloaded mid-read) refuses with cause read-failed, not the index sentence', async () => {
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async () => {
      throw new DOMException('The user aborted a request.', 'AbortError');
    }) as unknown as typeof fetch;
    const port: CatUtxoContentPort = { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES }) };
    const err = await assertCatUtxoMovable(port, OUT, 'transfer').catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ reason: err.reason, unknownCause: err.unknownCause, message: err.message }).toEqual({
      reason: 'content-unknown',
      unknownCause: { kind: 'read-failed', detail: 'The user aborted a request.' },
      message: 'This coin could not be read, so it cannot be moved safely. Try again.',
    });
  });

  it('reads each cat from cat21-ord and each ord inscription from ord, with number, satpoint and sat; runes from ord', async () => {
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id], runes: { 'UNCOMMON•GOODS': { amount: 1, divisibility: 0, symbol: '⧉' } } }), onCatSat);
    await expect(inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES }))
      .resolves.toEqual({
        indexed: true,
        assets: [
          { kind: 'cat', catId: catIdOfCat21OrdKey(cat21OrdCatInscriptionFixture.id), number: cat21OrdCatInscriptionFixture.number, satpoint: cat21OrdCatInscriptionFixture.satpoint, sat: cat21OrdCatInscriptionFixture.sat },
          { kind: 'inscription', inscriptionId: ordInscriptionFixture.id, number: ordInscriptionFixture.number, satpoint: `${OUT}:0`, sat: ordInscriptionFixture.sat },
        ],
        runeNames: ['UNCOMMON•GOODS'], runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
        rareSats: [], moreRareSats: false, spent: false, valueSats: 546,
      });
  });

  it('lists the rare sats of the output with their offset, and says when there are more than listed', async () => {
    const read = (firstSat: number, blocks: number) => {
      route(ordOutput({ sat_ranges: [[firstSat, firstSat + blocks * 5_000_000_000]] }), onCatSat);
      return inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES });
    };
    const one = await read(5_000_000_000 - 100, 1);
    expect([one.rareSats, one.moreRareSats]).toEqual([[{ sat: '5000000000', offset: 100, block: 1, kind: 'uncommon' }], false]);
    const many = await read(5_000_000_000, RARE_SAT_MAX_LISTED + 1);
    expect([many.rareSats.length, many.moreRareSats]).toEqual([RARE_SAT_MAX_LISTED, true]);
  });

  it('an ord running without --index-sats (no sat number) still places the inscription by satpoint, and it moves with the cat', async () => {
    const { sat: _sat, ...withoutSat } = onCatSat;
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id] }), withoutSat);
    const content = await inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(content.assets[1]).toEqual({ kind: 'inscription', inscriptionId: ordInscriptionFixture.id, number: ordInscriptionFixture.number, satpoint: `${OUT}:0`, sat: null });
    expect(catUtxoRefusal(content)).toBeNull();
  });

  it.each([
    ['without a satpoint', { ...onCatSat, satpoint: null }],
    ['with a satpoint on another output', ordInscriptionFixture],
  ])('an ord inscription %s stays in the list unplaced, and the UTXO is refused with it named', async (_name, answer) => {
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id] }), answer);
    const content = await inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(content.assets[1]).toMatchObject({ kind: 'inscription', inscriptionId: ordInscriptionFixture.id, satpoint: null });
    const err = await assertCatUtxoMovable({ inspectCatUtxo: async () => content }, OUT, 'transfer').catch((e: unknown) => e);
    expect((err as CatUtxoRefusedError).reason).toBe('content-unknown');
    expect((err as Error).message).toBe(
      `This coin carries Inscription ${shortenIdentifier(ordInscriptionFixture.id)}, and the index does not say where on the coin it sits, so it cannot be moved safely.`,
    );
  });

  it('an ord that has not indexed the output reads as not indexed', async () => {
    route(ordOutput({ indexed: false, sat_ranges: null }));
    const content = await inspectCatUtxoViaOrd(cat21OrdOutputWithCatFixture.outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(content.indexed).toBe(false);
  });
});

// --- the check inside the cores -------------------------------------------

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK);
const CAT_UTXO = { txid: 'a'.repeat(64), vout: 0, value: 546 };
/** Someone else's address (the generator point's x-only key): what goes there leaves the wallet. */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK);
const ports = (catUtxoContent: CatUtxoContentPort) => ({
  utxos: { spendableUtxos: async () => [{ txid: 'd'.repeat(64), vout: 0, value: 100_000 }] },
  scan: { classify: async () => 'clean' as const },
  catUtxoContent,
});
const RUNES_TOO = oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null });

describe('simulateTransfer reads the cat UTXO first', () => {
  const transfer = (port: CatUtxoContentPort) => simulateTransfer({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    ordinalsPublicKey: ORDINALS_PUB,
    ordinalsAddress: ORDINALS.address!,
    paymentPublicKey: PAYMENT_PUB,
    paymentAddress: PAYMENT_ADDR,
    catUtxo: CAT_UTXO,
    expectedCatId: 'a'.repeat(64),
    recipientAddress: FOREIGN.address!,
    feeRatePerVbyte: 10,
  }, ports(port));

  it('refuses a cat UTXO that also carries runes, and asks about exactly that outpoint', async () => {
    const port = portAnswering(RUNES_TOO);
    await expect(transfer(port)).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason: 'runes' });
    expect(port.asked).toEqual([`${CAT_UTXO.txid}:${CAT_UTXO.vout}`]);
  });

  it('builds when the cat UTXO holds one cat', async () => {
    await expect(transfer(portAnswering(oneCat()))).resolves.toMatchObject({ status: 'ready' });
  });

  it('builds with a bonus cat and an ord inscription on the cat\'s sat, and names both in the result', async () => {
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT));
    const sim = await transfer(portAnswering(content));
    expect(sim.status).toBe('ready');
    expect(sim.catUtxoContent.assets).toEqual(content.assets);
  });

  it('refuses an ord inscription on another sat, before any coin is chosen', async () => {
    await expect(transfer(portAnswering(withAssets(insc(INSCRIPTION, SAT + 400))))).rejects.toMatchObject({ reason: 'additional-inscriptions' });
  });
});

describe('simulateCreateBid reads the seller cat UTXO first', () => {
  const bid = (port: CatUtxoContentPort, names: NamedCoinContent | null) => simulateCreateBid({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    paymentPublicKey: PAYMENT_PUB,
    paymentAddress: PAYMENT_ADDR,
    buyerReceiveAddress: ORDINALS.address!,
    sellerPaymentAddress: PAYMENT_ADDR,
    targetCat: { ...CAT_UTXO, scriptPubKey: ORDINALS.script },
    expectedCatIds: names?.catIds ?? null,
    expectedInscriptionIds: names?.inscriptionIds ?? null,
    priceSats: 21_000,
    feeRatePerVbyte: 10,
  }, ports(port));

  it('refuses cats on two sats even when the buyer names both: the second is away from offset 0 (OFA-14)', async () => {
    await expect(bid(portAnswering(withAssets(cat(CAT_B, SAT + 1, 2))), { catIds: [CAT_A, CAT_B], inscriptionIds: [] }))
      .rejects.toMatchObject({ reason: 'offset-not-zero', catIds: [CAT_B], inscriptionIds: [] });
  });

  it('without names it lists cats on two sats, so the buyer sees both', async () => {
    const content = withAssets(cat(CAT_B, SAT + 1, 2));
    const sim = await bid(portAnswering(content), null);
    expect(sim.catUtxoContent.assets).toEqual(content.assets);
  });

  it('refuses cats on two sats when the buyer names one: the second cat\'s offset is reported first', async () => {
    await expect(bid(portAnswering(withAssets(cat(CAT_B, SAT + 1, 2))), { catIds: [CAT_A], inscriptionIds: [] }))
      .rejects.toMatchObject({ reason: 'offset-not-zero', catIds: [CAT_B], inscriptionIds: [], consentRequest: null });
  });

  it('builds with a bonus cat and an ord inscription on the cat\'s sat when all three are named, and names them to the buyer', async () => {
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT));
    const sim = await bid(portAnswering(content), { catIds: [CAT_A, CAT_B], inscriptionIds: [INSCRIPTION] });
    expect(sim.status).toBe('ready');
    expect(sim.catUtxoContent.assets).toEqual(content.assets);
  });

  it('builds when the seller UTXO holds one cat, named', async () => {
    await expect(bid(portAnswering(oneCat()), { catIds: [CAT_A], inscriptionIds: [] })).resolves.toMatchObject({ status: 'ready' });
  });

  it('a rare sat on the seller UTXO is no reason to refuse the buyer, with names and without', async () => {
    const rare = oneCat({ rareSats: [{ sat: String(SAT), offset: 0, block: 51, kind: 'uncommon' }] });
    await expect(bid(portAnswering(rare), { catIds: [CAT_A], inscriptionIds: [] })).resolves.toMatchObject({ status: 'ready' });
    await expect(bid(portAnswering(rare), null)).resolves.toMatchObject({ catUtxoContent: { rareSats: rare.rareSats } });
  });

  it('without names it lists runes on the seller UTXO with the rest', async () => {
    await expect(bid(portAnswering(oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null })), null))
      .resolves.toMatchObject({ catUtxoContent: { runeNames: ['UNCOMMON•GOODS'] } });
  });
});

describe('readBidAcceptContent: the part of ord\'s accept rule that needs no names', () => {
  const OUTPOINT = `${'9'.repeat(64)}:0`;

  it('returns everything on the UTXO, wherever on it each sits', async () => {
    const content = withAssets(cat(CAT_B, SAT + 61, 2), insc(INSCRIPTION, SAT + 400));
    const port = portAnswering(content);
    await expect(readBidAcceptContent(port, OUTPOINT, 'accept')).resolves.toEqual(content);
    expect(port.asked).toEqual([OUTPOINT]);
  });

  it.each<[string, CatUtxoContent, string]>([
    ['nothing on it', oneCat({ assets: [] }), 'nothing-on-input'],
    ['an index behind', oneCat({ indexed: false }), 'content-unknown'],
  ])('refuses %s', async (_name, content, reason) => {
    await expect(readBidAcceptContent(portAnswering(content), OUTPOINT, 'accept')).rejects.toMatchObject({ reason });
  });

  it('lists runes on it with the rest: they are named, and an accept confirms them', async () => {
    const content = oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null });
    await expect(readBidAcceptContent(portAnswering(content), OUTPOINT, 'accept')).resolves.toEqual(content);
  });
});

// A cat has no inscription id (HQ FAMILY_UX): no label and no refusal text
// names a cat by `<txid>i<n>`, on any reason that is about a cat.
it('a count in the sentence stays on one line with its word, in the text and in the label of its list', () => {
  const ids = Array.from({ length: 12 }, (_, i) => normalizeInscriptionId(`${'c'.repeat(64)}i${i}`));
  const err = new CatUtxoRefusedError(`${'f'.repeat(64)}:0`, { reason: 'offset-not-zero', content: null, unknownCause: null, catIds: [], inscriptionIds: ids, unitSatpoint: null });
  expect({ text: err.userMessage, label: err.userMessageCounts[0].label, ids: err.userMessageCounts[0].items.map((i) => i.id) }).toEqual({
    text: '12\u00a0inscriptions do not sit on the first sat of this coin. A coin like this cannot be traded for now.',
    label: '12\u00a0inscriptions', ids,
  });
});

describe('a cat is never named by an inscription id', () => {
  const INSCRIPTION_STYLE = /[0-9a-f]{64}i\d/i;
  const OUTPOINT = `${'9'.repeat(64)}:0`;

  it.each<[string, CatUtxoAsset, string]>([
    ['a numbered cat', cat(CAT_A, SAT, 1), 'Cat #1'],
    ['a cat without a number, its sat known', cat(CAT_A, SAT), `a cat on sat ${SAT}`],
    ['a cat without a number or a sat', { kind: 'cat', catId: CAT_A, number: null, satpoint: satpointOf(SAT), sat: null }, 'a cat whose number is not known'],
  ])('the label of %s', (_name, asset, label) => {
    expect(catUtxoAssetLabel(asset)).toBe(label);
  });

  const cases: Array<[string, () => Promise<unknown>]> = [
    ['cats on two sats (transfer)', () => assertCatUtxoMovable(portAnswering(withAssets(cat(CAT_B, SAT + 61))), OUTPOINT, 'transfer')],
    ['a cat without a satpoint (transfer)', () => assertCatUtxoMovable(portAnswering(oneCat({ assets: [{ kind: 'cat', catId: CAT_A, number: null, satpoint: null, sat: null }] })), OUTPOINT, 'transfer')],
    ['a cat named twice', () => assertBidAcceptable(portAnswering(oneCat()), OUTPOINT, { catIds: [CAT_A, CAT_A], inscriptionIds: [] }, 'accept')],
    ['a numbered cat not named', () => assertBidAcceptable(portAnswering(withAssets(cat(CAT_B, SAT, 2))), OUTPOINT, { catIds: [CAT_A], inscriptionIds: [] }, 'accept')],
    ['an unnumbered cat not named', () => assertBidAcceptable(portAnswering(withAssets(cat(CAT_B, SAT))), OUTPOINT, { catIds: [CAT_A], inscriptionIds: [] }, 'accept')],
    ['a named cat not on the coin', () => assertBidAcceptable(portAnswering(oneCat()), OUTPOINT, { catIds: [CAT_A, CAT_B], inscriptionIds: [] }, 'accept')],
    ['a cat away from offset 0', () => assertBidAcceptable(portAnswering(withAssets(cat(CAT_B, SAT + 61))), OUTPOINT, { catIds: [CAT_A, CAT_B], inscriptionIds: [] }, 'accept')],
  ];
  it.each(cases)('the refusal for %s names the cat without an inscription id, in the error and in the sentence', async (_name, outcome) => {
    const err = await outcome().catch((e: unknown) => e) as CatUtxoRefusedError;
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    expect({ message: INSCRIPTION_STYLE.test(err.message), userMessage: INSCRIPTION_STYLE.test(err.userMessage) })
      .toEqual({ message: false, userMessage: false });
  });

  it('a cat not on the coin is named by its mint txid, as a cat', async () => {
    const err = await assertBidAcceptable(portAnswering(oneCat()), OUTPOINT, { catIds: [CAT_A, CAT_B], inscriptionIds: [] }, 'accept')
      .catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ message: err.message, userMessage: err.userMessage }).toEqual({
      message: `outgoing input ${OUTPOINT} does not contain cat ${CAT_B}`,
      userMessage: `This coin does not carry the cat minted in ${CAT_B}.`,
    });
  });
});

describe('compareInscriptionIds: ord\'s order of inscription ids', () => {
  it('orders by the txid bytes in internal order, which is the displayed hex read from the end', () => {
    const endsLow = 'ff' + '00'.repeat(31) + 'i0';
    const endsHigh = '00'.repeat(31) + 'ff' + 'i0';
    expect([endsHigh, endsLow].sort(compareInscriptionIds)).toEqual([endsLow, endsHigh]);
  });

  it('orders one txid\'s ids by the index as a number', () => {
    const txid = 'd'.repeat(64);
    expect([`${txid}i10`, `${txid}i2`].sort(compareInscriptionIds)).toEqual([`${txid}i2`, `${txid}i10`]);
  });
});
