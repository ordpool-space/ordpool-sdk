/**
 * @jest-environment node
 *
 * Covers:  bidCatBundle
 * Faked:   `fetch`, answering the captured cat21-ord bodies
 *          (`cats-at-output.fixtures.ts`) and an ord `/output` without
 *          inscriptions, for the contract cases; content literals in
 *          `inspectCatUtxoViaOrd`'s shape for the rest
 * Proves:  the bundle a bid carries equals, under the marketplace backend's
 *          own comparison, the cats `getCatsAtOutput` reads for the same coin
 *          (the backend's live side), and the headline is among them; a coin
 *          the bundle cannot describe exactly is refused with a typed reason
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { serializeCats } from '../cat21-listing/build-listing-message.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture } from '../cat21-ord/cats-at-output.fixtures.js';
import { cat21OrdFetchReader, getCatsAtOutput } from '../cat21-ord/cats-at-output.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { bidCatBundle } from './bid-cat-bundle.js';
import type { CatUtxoAsset, CatUtxoContent } from './cat-utxo-content.js';

/**
 * The marketplace backend's bundle comparison, copied verbatim from
 * cat21-indexer `backend/src/modules/shared/array-utils.ts` at 36eb36d
 * (`bids.service.ts` refuses a bid as `cats-bundle-drift` when it is false).
 * Equal length, then equal after an ascending sort.
 */
function catsArraysEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((v, i) => v === sb[i]);
}

const ORD = 'https://ord.ordpool.space';
const CAT21ORD = 'https://ord.cat21.space';
const OUT = cat21OrdOutputWithCatFixture.outpoint;
const [TXID, VOUT] = [OUT.split(':')[0], Number(OUT.split(':')[1])];
/** A cat21-ord `/inscription` answer: the captured shape, read for its id and number. */
type CatAnswer = { id: string; number: number };
const CAPTURED_CAT: CatAnswer = cat21OrdCatInscriptionFixture;

/**
 * A second cat on the captured output, in the captured `/inscription`
 * shape: the bonus cat a lockTime-21 move mints onto the cat's sat. Its id
 * and number are this test's; every other field is the capture's.
 */
const BONUS_CAT: CatAnswer = { ...cat21OrdCatInscriptionFixture, id: 'b'.repeat(64) + 'i0', number: 7 };

/** Routes every read to the captured answers, with `cats` as this coin's cat list on cat21-ord's `/output`. */
function serveCoin(cats: CatAnswer[]): void {
  const byId = new Map<string, CatAnswer>(cats.map((c) => [c.id, c]));
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (url: string) => {
    const inscription = /\/inscription\/(.+)$/.exec(url);
    if (url.startsWith(CAT21ORD) && inscription) return new Response(JSON.stringify(byId.get(inscription[1])), { status: 200 });
    if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify({ ...cat21OrdOutputWithCatFixture, cats: cats.map((c) => c.id) }), { status: 200 });
    return new Response(JSON.stringify({ indexed: true, inscriptions: [], runes: null, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges }), { status: 200 });
  }) as unknown as typeof fetch;
}

const liveCats = () => getCatsAtOutput(cat21OrdFetchReader(CAT21ORD), TXID, VOUT);
const content = () => inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD });

afterEach(() => { jest.restoreAllMocks(); });

describe('bidCatBundle against the marketplace backend\'s check (getCatsAtOutput + catsArraysEqual)', () => {
  it.each([
    ['one cat (the captured coin)', [CAPTURED_CAT], CAPTURED_CAT.id, 2],
    ['a cat and its bonus cat, headline the cat', [CAPTURED_CAT, BONUS_CAT], CAPTURED_CAT.id, 2],
    ['a cat and its bonus cat, headline the bonus cat', [CAPTURED_CAT, BONUS_CAT], BONUS_CAT.id, 7],
  ] as const)('%s: the bundle passes the backend\'s comparison and the headline is a member', async (_name, cats, headline, headlineNumber) => {
    serveCoin([...cats]);
    const bundle = bidCatBundle(await content(), headline);
    const live = await liveCats();
    expect(bundle).toEqual({ ok: true, cats: [...cats].map((c) => c.number).sort((a, b) => a - b), headlineCatNumber: headlineNumber });
    if (!bundle.ok || live === null) throw new Error('unreachable: asserted above');
    expect(catsArraysEqual(live, bundle.cats)).toBe(true);
    expect(bundle.cats).toContain(bundle.headlineCatNumber);
    // The same bundle serialises for a listing without a throw (headline membership, sorted, deduped).
    expect(serializeCats(bundle.cats, bundle.headlineCatNumber)).toBe(bundle.cats.join(','));
  });

  it('a bundle that leaves out the bonus cat would be drift: the backend\'s comparison fails on it', async () => {
    serveCoin([CAPTURED_CAT, BONUS_CAT]);
    const live = await liveCats();
    expect(catsArraysEqual(live ?? [], [CAPTURED_CAT.number])).toBe(false);
  });
});

describe('bidCatBundle refusals', () => {
  const at = (id: string, number: number | null, kind: CatUtxoAsset['kind'] = 'cat'): CatUtxoAsset =>
    ({ kind, id, number, satpoint: `${OUT}:0`, sat: null });
  const coin = (assets: CatUtxoAsset[], indexed = true): CatUtxoContent => ({ indexed, assets, runeNames: [], runeBalances: null });
  const A = 'a'.repeat(64) + 'i0';
  const B = 'b'.repeat(64) + 'i0';
  const C = 'c'.repeat(64) + 'i0';

  it('leaves ord inscriptions out: the bundle names cats only', () => {
    expect(bidCatBundle(coin([at(A, 2), at(C, 99, 'inscription')]), A)).toEqual({ ok: true, cats: [2], headlineCatNumber: 2 });
  });

  it('lists each cat once, ascending, and accepts the headline in another spelling', () => {
    expect(bidCatBundle(coin([at(B, 7), at(A, 2), at(A, 2)]), A.toUpperCase().replace('I0', 'i0'))).toEqual({ ok: true, cats: [2, 7], headlineCatNumber: 2 });
  });

  it.each<[string, CatUtxoContent, string, string, string[]]>([
    ['an index behind', coin([at(A, 2)], false), A, 'content-unknown', []],
    ['no cat on the coin', coin([at(C, 99, 'inscription')]), A, 'no-cats', []],
    ['the headline not on the coin', coin([at(A, 2)]), B, 'headline-cat-not-on-coin', [B]],
    ['a headline that is not an inscription id', coin([at(A, 2)]), 'cat #2', 'headline-cat-not-on-coin', ['cat #2']],
    ['a cat without its number', coin([at(A, 2), at(B, null)]), A, 'cat-number-unknown', [B]],
  ])('%s: refused', (_name, c, headline, reason, catIds) => {
    expect(bidCatBundle(c, headline)).toEqual({ ok: false, reason, catIds });
  });
});
