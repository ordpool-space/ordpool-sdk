/**
 * @jest-environment node
 *
 * HTTP-touching spec: mocks `fetch`/`Response` (native in node, quirky under
 * jsdom). Same per-file node directive as the other network specs.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { assetDetailOfClassification, classifyOutpoint } from './classify-outpoint.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture } from '../../cat21-ord/cats-at-output.fixtures.js';
import { cleanOutputFixture } from '../../cat21-mint/utxo-content.fixtures.js';
import { cat21OrdCatAnswerFixture } from '../../cat21-mint/coin-answers.fixtures.js';
import { catIdOfCat21OrdKey } from '../../cat21-ord/cat21-ord-cat-key.js';
import { SCAN_WITHOUT_PALINDROMES } from '../../testing/content-scan.js';

/** The captured clean answers (utxo-content.fixtures.ts); each case overrides only the fields it is about. */
const CLEAN = cleanOutputFixture();
const ORD = 'https://ord.ordpool.space';
const CAT21ORD = 'https://ord.cat21.space';
const OUTPOINT = 'aa'.repeat(32) + ':0';

/** Route a mocked fetch by which ord host + path the URL hits. */
function routeFetch(ordBody: unknown, cat21Body: unknown, opts: { ordStatus?: number; cat21Status?: number; catLookup?: 'found' | 'not-found'; catAt?: { satpoint: string; sat: number } } = {}) {
  const spy = jest.fn((url: string) => {
    // cat21-ord's `GET /inscription/<key>`: the captured cat record for that key (number 0, placed by `catAt`), or 404.
    if (url.startsWith(CAT21ORD) && url.includes('/inscription/')) {
      if (opts.catLookup === 'not-found') return new Response('not found', { status: 404 });
      const at = opts.catAt ?? { satpoint: `${'aa'.repeat(32)}:0:0`, sat: null };
      return new Response(JSON.stringify(cat21OrdCatAnswerFixture(url.split('/inscription/')[1], 0, at.satpoint, at.sat)), { status: 200 });
    }
    if (url.startsWith(ORD)) return new Response(JSON.stringify(ordBody), { status: opts.ordStatus ?? 200 });
    if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify(cat21Body), { status: opts.cat21Status ?? 200 });
    return new Response('nope', { status: 404 });
  });
  (globalThis as unknown as { fetch: typeof fetch }).fetch = spy as unknown as typeof fetch;
  return spy;
}

afterEach(() => { jest.restoreAllMocks(); });

describe('classifyOutpoint', () => {
  it('is clean when neither ord reports any content (mid-block range, no assets)', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: {}, sat_ranges: [[1_000_000_000, 1_000_000_010]] },
      { ...CLEAN.cat21Ord, cats: [], sat_ranges: [[1_000_000_000, 1_000_000_010]] },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect(c.clean).toBe(true);
    expect(c.outpoint).toBe(OUTPOINT);
    expect(c.inscriptionIds).toEqual([]);
    expect(c.catIds).toEqual([]);
    expect(c.rareSat).toBeNull();
  });

  it('is NOT clean when the full ord reports an inscription', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: ['bb'.repeat(32) + 'i0'], runes: null, sat_ranges: [[1_000_000_000, 1_000_000_010]] },
      { ...CLEAN.cat21Ord, cats: [], sat_ranges: [[1_000_000_000, 1_000_000_010]] },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect(c.clean).toBe(false);
    expect(c.inscriptionIds).toEqual(['bb'.repeat(32) + 'i0']);
  });

  it('is NOT clean when cat21-ord reports a cat, and reads catSat from the cat\'s own record', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: {}, sat_ranges: [[1_000_000_000, 1_000_000_010]] },
      { ...CLEAN.cat21Ord, cats: ['cc'.repeat(32) + 'i0'], sat_ranges: [[596_964_966_600_565, 596_964_966_600_566]] },
      { catAt: { satpoint: `${OUTPOINT}:0`, sat: 596_964_966_600_565 } },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect(c.clean).toBe(false);
    expect(c.catIds).toEqual(['cc'.repeat(32)]);
    expect(c.catSat).toBe(596_964_966_600_565);
  });

  it('leaves catSat null when the cat\'s record is not found: the same record gives its position', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: {}, sat_ranges: [[1_000_000_000, 1_000_000_010]] },
      { ...CLEAN.cat21Ord, cats: ['cc'.repeat(32) + 'i0'], sat_ranges: [[596_964_966_600_565, 596_964_966_600_566]] },
      { catLookup: 'not-found' },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect({ clean: c.clean, number: c.cats[0]?.number, catSat: c.catSat }).toEqual({ clean: false, number: null, catSat: null });
  });

  it('is NOT clean when the range holds a rare sat (sat 0 = mythic)', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: null, sat_ranges: [[0, 1]] },
      { ...CLEAN.cat21Ord, cats: [], sat_ranges: [[1_000_000_000, 1_000_000_010]] },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect(c.clean).toBe(false);
    expect(c.rareSat).not.toBeNull();
  });

  it('is NOT clean when a rune is present', async () => {
    routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: { 'UNCOMMON•GOODS': { amount: '1' } }, sat_ranges: [[1_000_000_000, 1_000_000_010]] },
      { ...CLEAN.cat21Ord, cats: [], sat_ranges: [[1_000_000_000, 1_000_000_010]] },
    );

    const c = await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect(c.clean).toBe(false);
    expect(c.runes).not.toBeNull();
  });

  it('requests /output with Accept: application/json from both ords', async () => {
    const spy = routeFetch(
      { ...CLEAN.ord, inscriptions: [], runes: null, sat_ranges: [] },
      { ...CLEAN.cat21Ord, cats: [], sat_ranges: [[1_000_000_000, 1_000_000_010]] },
    );

    await classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    const urls = spy.mock.calls.map((c) => (c as [string])[0]);
    expect(urls).toContain(`${ORD}/output/${OUTPOINT}`);
    expect(urls).toContain(`${CAT21ORD}/output/${OUTPOINT}`);
  });

  it('throws when either ord returns a non-2xx', async () => {
    routeFetch({ inscriptions: [] }, { cats: [] }, { ordStatus: 502 });

    await expect(classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES }))
      .rejects.toThrow(/returned 502/);
  });
});

describe('classifyOutpoint cat numbers', () => {
  const CAT_KEY = cat21OrdCatInscriptionFixture.id;
  const CAT_ID = catIdOfCat21OrdKey(CAT_KEY);

  /** cat21-ord answers the captured regtest bodies; `inscription` decides /inscription. */
  function route(inscription: { status: number; body: unknown }) {
    const spy = jest.fn((url: string) => {
      if (url.startsWith(`${CAT21ORD}/inscription/`)) return new Response(JSON.stringify(inscription.body), { status: inscription.status });
      if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify(cat21OrdOutputWithCatFixture), { status: 200 });
      return new Response(JSON.stringify({ ...CLEAN.ord, inscriptions: [], runes: null, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges }), { status: 200 });
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = spy as unknown as typeof fetch;
    return spy;
  }
  const inscriptionCalls = (spy: ReturnType<typeof route>) =>
    spy.mock.calls.map(([url]) => url).filter((url) => url.includes('/inscription/'));

  it('names each cat by its number from cat21-ord /inscription', async () => {
    const spy = route({ status: 200, body: cat21OrdCatInscriptionFixture });

    const c = await classifyOutpoint(cat21OrdOutputWithCatFixture.outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect({ clean: c.clean, cats: c.cats }).toEqual({ clean: false, cats: [{ catId: CAT_ID, number: 2, sat: cat21OrdCatInscriptionFixture.sat }] });
    expect(inscriptionCalls(spy)).toEqual([`${CAT21ORD}/inscription/${CAT_KEY}`]);
  });

  it.each([
    ['answers 500', { status: 500, body: 'boom' }],
    ['answers without an integer number', { status: 200, body: { ...cat21OrdCatInscriptionFixture, number: '2' } }],
  ])('a lookup that %s gives number null and the coin stays not clean', async (_label, answer) => {
    route(answer);

    const c = await classifyOutpoint(cat21OrdOutputWithCatFixture.outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });

    expect({ clean: c.clean, cats: c.cats }).toEqual({ clean: false, cats: [{ catId: CAT_ID, number: null, sat: answer.status === 200 ? cat21OrdCatInscriptionFixture.sat : null }] });
  });

  it('catNumbers: false asks nothing and lists the cats without numbers', async () => {
    const spy = route({ status: 200, body: cat21OrdCatInscriptionFixture });

    const c = await classifyOutpoint(cat21OrdOutputWithCatFixture.outpoint, {
      ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES, catNumbers: false,
    });

    expect({ cats: c.cats, lookups: inscriptionCalls(spy) }).toEqual({ cats: [{ catId: CAT_ID, number: null, sat: null }], lookups: [] });
  });
});

describe('assetDetailOfClassification', () => {
  const base = {
    outpoint: 'aa:0', clean: false, indexed: true, rarityChecked: true, networkChecked: true, spent: false,
    inscriptionIds: ['abc123i0'], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
  };

  it('carries every rune with the amount ord reports, so a line says what would be lost', () => {
    expect(assetDetailOfClassification({
      ...base,
      runes: { 'TEST•RUNE': { amount: 100000, divisibility: 2, symbol: '@' }, 'BAD•RUNE': { amount: 1.5, divisibility: 0 } },
    })).toEqual({
      inscriptionIds: ['abc123i0'],
      runeNames: ['TEST•RUNE', 'BAD•RUNE'],
      runeBalances: { 'TEST•RUNE': { amount: '100000', divisibility: 2, symbol: '@' } },
      catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
    });
  });

  it('carries every rare sat', () => {
    const rareSats = [{ sat: '5000000000', offset: 2, block: 1, kind: 'uncommon' as const }];
    expect(assetDetailOfClassification({ ...base, runes: null, rareSats }).rareSats).toEqual(rareSats);
  });

  it('no runes map: no names, balances null', () => {
    expect(assetDetailOfClassification({ ...base, runes: null })).toMatchObject({ runeNames: [], runeBalances: null });
  });
});
