/**
 * @jest-environment node
 *
 * Covers:  catUtxoRefusal, assertCatUtxoMovable, inspectCatUtxoViaOrd,
 *          compareInscriptionIds, readOfferAcceptContent, and the check inside
 *          simulateTransfer and simulateCreateOffer (ord's accept rule through
 *          acceptOffer: ord-wallet-parity.contract.spec, OFA-04 / OFA-11)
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
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture, ordInscriptionFixture } from '../cat21-ord/cats-at-output.fixtures.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import {
  CatUtxoAsset,
  CatUtxoContent,
  CatUtxoContentPort,
  CatUtxoRefusedError,
  CatUtxoUnknownCause,
  assertCatUtxoMovable,
  catUtxoRefusal,
  catUtxoAwareFailure,
  compareInscriptionIds,
  readOfferAcceptContent,
} from './cat-utxo-content.js';
import { simulateTransfer } from './transfer.core.js';
import { simulateCreateOffer } from './create-offer.core.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

const CAT_A = 'a'.repeat(64) + 'i0';
const CAT_B = 'b'.repeat(64) + 'i0';
const INSCRIPTION = 'c'.repeat(64) + 'i0';

const SAT = 1_000_000;
const cat = (id: string, sat: number, number: number | null = null): CatUtxoAsset => ({ kind: 'cat', id, number, satpoint: satpointOf(sat), sat });
const insc = (id: string, sat: number): CatUtxoAsset => ({ kind: 'inscription', id, number: 7, satpoint: satpointOf(sat), sat });
const oneCat = (over: Partial<CatUtxoContent> = {}): CatUtxoContent => ({
  indexed: true, assets: [cat(CAT_A, SAT, 1)], runeNames: [], runeBalances: null, ...over,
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
      { kind: 'cat', id: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(546), sat: null },
    ] }), 'multiple-cats'],
    ['a cat and an ord inscription with no sat number on one satpoint', oneCat({ assets: [
      { kind: 'cat', id: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'inscription', id: INSCRIPTION, number: 7, satpoint: satpointOf(0), sat: null },
    ] }), null],
    ['a cat and an ord inscription with no sat number on two satpoints', oneCat({ assets: [
      { kind: 'cat', id: CAT_A, number: 1, satpoint: satpointOf(0), sat: null },
      { kind: 'inscription', id: INSCRIPTION, number: 7, satpoint: satpointOf(546), sat: null },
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
    ['runes', oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null }), 'This coin also carries runes (UNCOMMON•GOODS, amount unknown). Moving it would move them too.', null],
  ])('the refusal sentence for %s names no outpoint and carries its cause', async (_name, answer, sentence, unknownCause) => {
    const port: CatUtxoContentPort = answer instanceof Error
      ? { inspectCatUtxo: async () => { throw answer; } }
      : portAnswering(answer);
    const err = await assertCatUtxoMovable(port, OUTPOINT).catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ message: err.message, outpoint: err.outpoint, unknownCause: err.unknownCause })
      .toEqual({ message: sentence, outpoint: OUTPOINT, unknownCause });
  });

  it('an asset without a satpoint on this output is unknown content with the cause "unplaced"', async () => {
    const content = oneCat({ assets: [{ kind: 'cat', id: CAT_A, number: 1, satpoint: null, sat: null }] });
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0').catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ reason: err.reason, unknownCause: err.unknownCause }).toEqual({ reason: 'content-unknown', unknownCause: { kind: 'unplaced' } });
  });

  it('names what is on the coin in the error (cats, inscriptions, runes)', async () => {
    const content = withAssets(cat(CAT_B, SAT + 1, 2));
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0').catch((e: unknown) => e);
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
      errorMessage: (err as Error).message, userMessage: (err as Error).message, failureCode: 'cat-utxo-refused',
    });
  });

  // Every refusal that has a list names what is on the coin: a refusal without
  // names informs nobody (HQ rule on funding notices).
  it('names every unplaced asset (no satpoint) in the refusal, by cat number and inscription id', async () => {
    const content = oneCat({ assets: [
      { kind: 'cat', id: CAT_A, number: 1, satpoint: null, sat: null },
      { kind: 'inscription', id: INSCRIPTION, number: 7, satpoint: null, sat: null },
    ] });
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0').catch((e: unknown) => e);
    expect((err as CatUtxoRefusedError).reason).toBe('content-unknown');
    expect((err as CatUtxoRefusedError).content?.assets).toEqual(content.assets);
    expect((err as Error).message).toBe(
      `This coin carries Cat #1, inscription ${INSCRIPTION}, and the index does not say where on the coin they sit, so it cannot be moved safely.`,
    );
  });

  it('names the cat and the inscription on another sat in the refusal', async () => {
    const err = await assertCatUtxoMovable(portAnswering(withAssets(insc(INSCRIPTION, SAT + 400))), 'o:0').catch((e: unknown) => e);
    expect((err as Error).message).toBe(`This coin carries Cat #1 and, on another sat, inscription ${INSCRIPTION}. Moving it would move all of them.`);
  });

  it('names everything on the cat\'s sat first, then everything on another sat', async () => {
    const other = 'd'.repeat(64) + 'i0';
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT), insc(other, SAT + 400));
    const err = await assertCatUtxoMovable(portAnswering(content), 'o:0').catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      `This coin carries Cat #1, Cat #2, inscription ${INSCRIPTION} and, on another sat, inscription ${other}. Moving it would move all of them.`,
    );
  });

  it('returns what moves: every asset on the cat\'s sat', async () => {
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT));
    await expect(assertCatUtxoMovable(portAnswering(content), 'o:0')).resolves.toEqual(content);
  });

  it('a failed read is unknown content, never "only the cat"', async () => {
    const failing: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('ord down'); } };
    await expect(assertCatUtxoMovable(failing, 'o:0')).rejects.toMatchObject({ reason: 'content-unknown', content: null });
  });
});

describe('inspectCatUtxoViaOrd', () => {
  const ORD = 'https://ord.ordpool.space';
  const CAT21ORD = 'https://ord.cat21.space';

  function route(ord: unknown, ordInscription: unknown = ordInscriptionFixture) {
    const spy = jest.fn((url: string) => {
      if (url.startsWith(`${CAT21ORD}/inscription/`)) return new Response(JSON.stringify(cat21OrdCatInscriptionFixture), { status: 200 });
      if (url.startsWith(`${ORD}/inscription/`)) return new Response(JSON.stringify(ordInscription), { status: 200 });
      if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify(cat21OrdOutputWithCatFixture), { status: 200 });
      return new Response(JSON.stringify(ord), { status: 200 });
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = spy as unknown as typeof fetch;
  }
  const ordOutput = (over: Record<string, unknown> = {}) =>
    ({ indexed: true, inscriptions: [], runes: null, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges, ...over });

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
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (url: string) => url.startsWith(CAT21ORD)
      ? new Response('busy', { status: 503 })
      : new Response(JSON.stringify(ordOutput()), { status: 200 })) as unknown as typeof fetch;
    const port: CatUtxoContentPort = { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD }) };
    const err = await assertCatUtxoMovable(port, OUT).catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ kind: err.unknownCause?.kind, status: err.unknownCause?.kind === 'http-status' ? err.unknownCause.status : null, message: err.message })
      .toEqual({ kind: 'http-status', status: 503, message: 'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.' });
  });

  it('an aborted fetch (the page unloaded mid-read) refuses with cause read-failed, not the index sentence', async () => {
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async () => {
      throw new DOMException('The user aborted a request.', 'AbortError');
    }) as unknown as typeof fetch;
    const port: CatUtxoContentPort = { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD }) };
    const err = await assertCatUtxoMovable(port, OUT).catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ reason: err.reason, unknownCause: err.unknownCause, message: err.message }).toEqual({
      reason: 'content-unknown',
      unknownCause: { kind: 'read-failed', detail: 'The user aborted a request.' },
      message: 'This coin could not be read, so it cannot be moved safely. Try again.',
    });
  });

  it('reads each cat from cat21-ord and each ord inscription from ord, with number, satpoint and sat; runes from ord', async () => {
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id], runes: { 'UNCOMMON•GOODS': { amount: 1, divisibility: 0, symbol: '⧉' } } }), onCatSat);
    await expect(inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD }))
      .resolves.toEqual({
        indexed: true,
        assets: [
          { kind: 'cat', id: cat21OrdCatInscriptionFixture.id, number: cat21OrdCatInscriptionFixture.number, satpoint: cat21OrdCatInscriptionFixture.satpoint, sat: cat21OrdCatInscriptionFixture.sat },
          { kind: 'inscription', id: ordInscriptionFixture.id, number: ordInscriptionFixture.number, satpoint: `${OUT}:0`, sat: ordInscriptionFixture.sat },
        ],
        runeNames: ['UNCOMMON•GOODS'], runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
      });
  });

  it('an ord running without --index-sats (no sat number) still places the inscription by satpoint, and it moves with the cat', async () => {
    const { sat: _sat, ...withoutSat } = onCatSat;
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id] }), withoutSat);
    const content = await inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD });
    expect(content.assets[1]).toEqual({ kind: 'inscription', id: ordInscriptionFixture.id, number: ordInscriptionFixture.number, satpoint: `${OUT}:0`, sat: null });
    expect(catUtxoRefusal(content)).toBeNull();
  });

  it.each([
    ['without a satpoint', { ...onCatSat, satpoint: null }],
    ['with a satpoint on another output', ordInscriptionFixture],
  ])('an ord inscription %s stays in the list unplaced, and the UTXO is refused with it named', async (_name, answer) => {
    route(ordOutput({ inscriptions: [ordInscriptionFixture.id] }), answer);
    const content = await inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD });
    expect(content.assets[1]).toMatchObject({ kind: 'inscription', id: ordInscriptionFixture.id, satpoint: null });
    const err = await assertCatUtxoMovable({ inspectCatUtxo: async () => content }, OUT).catch((e: unknown) => e);
    expect((err as CatUtxoRefusedError).reason).toBe('content-unknown');
    expect((err as Error).message).toBe(
      `This coin carries inscription ${ordInscriptionFixture.id}, and the index does not say where on the coin it sits, so it cannot be moved safely.`,
    );
  });

  it('an ord that has not indexed the output reads as not indexed', async () => {
    route(ordOutput({ indexed: false, sat_ranges: null }));
    const content = await inspectCatUtxoViaOrd(cat21OrdOutputWithCatFixture.outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD });
    expect(content.indexed).toBe(false);
  });
});

// --- the check inside the cores -------------------------------------------

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK);
const CAT_UTXO = { txid: 'a'.repeat(64), vout: 0, value: 546 };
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
    recipientAddress: ORDINALS.address!,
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

describe('simulateCreateOffer reads the seller cat UTXO first', () => {
  const offer = (port: CatUtxoContentPort, expectedInscriptionIds: readonly string[] | null) => simulateCreateOffer({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    paymentPublicKey: PAYMENT_PUB,
    paymentAddress: PAYMENT_ADDR,
    buyerReceiveAddress: ORDINALS.address!,
    sellerPaymentAddress: PAYMENT_ADDR,
    targetCat: { ...CAT_UTXO, scriptPubKey: ORDINALS.script },
    expectedInscriptionIds,
    priceSats: 21_000,
    feeRatePerVbyte: 10,
  }, ports(port));

  it('refuses cats on two sats even when the buyer names both: the second is away from offset 0 (OFA-14)', async () => {
    await expect(offer(portAnswering(withAssets(cat(CAT_B, SAT + 1, 2))), [CAT_A, CAT_B]))
      .rejects.toMatchObject({ reason: 'offset-not-zero', inscriptionIds: [CAT_B] });
  });

  it('without names it lists cats on two sats, so the buyer sees both', async () => {
    const content = withAssets(cat(CAT_B, SAT + 1, 2));
    const sim = await offer(portAnswering(content), null);
    expect(sim.catUtxoContent.assets).toEqual(content.assets);
  });

  it('refuses cats on two sats when the buyer names one', async () => {
    await expect(offer(portAnswering(withAssets(cat(CAT_B, SAT + 1, 2))), [CAT_A]))
      .rejects.toMatchObject({ reason: 'unexpected-inscriptions', inscriptionIds: [CAT_B] });
  });

  it('builds with a bonus cat and an ord inscription on the cat\'s sat when all three are named, and names them to the buyer', async () => {
    const content = withAssets(cat(CAT_B, SAT, 2), insc(INSCRIPTION, SAT));
    const sim = await offer(portAnswering(content), [CAT_A, CAT_B, INSCRIPTION]);
    expect(sim.status).toBe('ready');
    expect(sim.catUtxoContent.assets).toEqual(content.assets);
  });

  it('builds when the seller UTXO holds one cat, named', async () => {
    await expect(offer(portAnswering(oneCat()), [CAT_A])).resolves.toMatchObject({ status: 'ready' });
  });

  it('without names it still refuses runes on the seller UTXO', async () => {
    await expect(offer(portAnswering(oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null })), null)).rejects.toMatchObject({ reason: 'runes' });
  });
});

describe('readOfferAcceptContent: the part of ord\'s accept rule that needs no names', () => {
  const OUTPOINT = `${'9'.repeat(64)}:0`;

  it('returns everything on the UTXO, wherever on it each sits', async () => {
    const content = withAssets(cat(CAT_B, SAT + 61, 2), insc(INSCRIPTION, SAT + 400));
    const port = portAnswering(content);
    await expect(readOfferAcceptContent(port, OUTPOINT)).resolves.toEqual(content);
    expect(port.asked).toEqual([OUTPOINT]);
  });

  it.each<[string, CatUtxoContent, string]>([
    ['nothing on it', oneCat({ assets: [] }), 'no-inscriptions'],
    ['runes on it', oneCat({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null }), 'runes'],
    ['an index behind', oneCat({ indexed: false }), 'content-unknown'],
  ])('refuses %s', async (_name, content, reason) => {
    await expect(readOfferAcceptContent(portAnswering(content), OUTPOINT)).rejects.toMatchObject({ reason });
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
