/**
 * @jest-environment node
 *
 * Covers:  bidCatBundle
 * Faked:   `fetch`, answering the captured cat21-ord bodies
 *          (`cats-at-output.fixtures.ts`) and an ord `/output` without
 *          inscriptions, for the contract cases; content literals in
 *          `inspectCatUtxoViaOrd`'s shape for the rest
 * Proves:  the bundle a bid carries equals, under the orderbook backend's
 *          own comparison, the cats `getCatsAtOutput` reads for the same coin
 *          (the backend's live side), and the headline is among them; a coin
 *          the bundle cannot describe exactly is refused with a typed reason
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { serializeCats } from '../cat21-ask/build-ask-message.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture } from '../cat21-ord/cats-at-output.fixtures.js';
import { catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import { cat21OrdFetchReader, getCatsAtOutput } from '../cat21-ord/cats-at-output.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { bidCatBundle } from './bid-cat-bundle.js';
import { normalizeInscriptionId, parseCatId, type CatId, type CatUtxoAsset, type CatUtxoContent } from './cat-utxo-content.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { OUTSPEND_ANSWERS } from '../cat21-mint/coin-answers.fixtures.js';

/**
 * The orderbook backend's bundle comparison, copied verbatim from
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
const ELECTRS = 'https://electrs.test';
const OUT = cat21OrdOutputWithCatFixture.outpoint;
const [TXID, VOUT] = [OUT.split(':')[0], Number(OUT.split(':')[1])];
/** A cat21-ord `/inscription` answer for a cat: the captured shape, read for its key and number. */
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
    if (url.startsWith(ELECTRS)) return new Response(JSON.stringify(OUTSPEND_ANSWERS.unspent), { status: 200 });
    const inscription = /\/inscription\/(.+)$/.exec(url);
    if (url.startsWith(CAT21ORD) && inscription) return new Response(JSON.stringify(byId.get(inscription[1])), { status: 200 });
    if (url.startsWith(CAT21ORD)) return new Response(JSON.stringify({ ...cat21OrdOutputWithCatFixture, cats: cats.map((c) => c.id) }), { status: 200 });
    return new Response(JSON.stringify({ indexed: true, inscriptions: [], runes: {}, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges }), { status: 200 });
  }) as unknown as typeof fetch;
}

const liveCats = () => getCatsAtOutput(cat21OrdFetchReader(CAT21ORD), TXID, VOUT);
const content = () => inspectCatUtxoViaOrd(OUT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ELECTRS, contentScan: SCAN_WITHOUT_PALINDROMES });

afterEach(() => { jest.restoreAllMocks(); });

describe('bidCatBundle against the orderbook backend\'s check (getCatsAtOutput + catsArraysEqual)', () => {
  it.each([
    ['one cat (the captured coin)', [CAPTURED_CAT], catIdOfCat21OrdKey(CAPTURED_CAT.id), 2],
    ['a cat and its bonus cat, headline the cat', [CAPTURED_CAT, BONUS_CAT], catIdOfCat21OrdKey(CAPTURED_CAT.id), 2],
    ['a cat and its bonus cat, headline the bonus cat', [CAPTURED_CAT, BONUS_CAT], catIdOfCat21OrdKey(BONUS_CAT.id), 7],
  ] as const)('%s: the bundle passes the backend\'s comparison and the headline is a member', async (_name, cats, headline, headlineNumber) => {
    serveCoin([...cats]);
    const bundle = bidCatBundle(await content(), headline);
    const live = await liveCats();
    expect(bundle).toEqual({ ok: true, cats: [...cats].map((c) => c.number).sort((a, b) => a - b), headlineCatNumber: headlineNumber });
    if (!bundle.ok || live === null) throw new Error('unreachable: asserted above');
    expect(catsArraysEqual(live, bundle.cats)).toBe(true);
    expect(bundle.cats).toContain(bundle.headlineCatNumber);
    // The same bundle serialises for an ask without a throw (headline membership, sorted, deduped).
    expect(serializeCats(bundle.cats, bundle.headlineCatNumber)).toBe(bundle.cats.join(','));
  });

  it('a bundle that leaves out the bonus cat would be drift: the backend\'s comparison fails on it', async () => {
    serveCoin([CAPTURED_CAT, BONUS_CAT]);
    const live = await liveCats();
    expect(catsArraysEqual(live ?? [], [CAPTURED_CAT.number])).toBe(false);
  });
});

describe('bidCatBundle refusals', () => {
  const at = (catId: CatId, number: number | null): CatUtxoAsset => ({ kind: 'cat', catId, number, satpoint: `${OUT}:0`, sat: null });
  const insc = (number: number): CatUtxoAsset =>
    ({ kind: 'inscription', inscriptionId: normalizeInscriptionId('c'.repeat(64) + 'i0'), number, satpoint: `${OUT}:0`, sat: null });
  const coin = (assets: CatUtxoAsset[], indexed = true): CatUtxoContent => ({ indexed, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false});
  const A = parseCatId('a'.repeat(64));
  const B = parseCatId('b'.repeat(64));

  it('leaves ord inscriptions out: the bundle names cats only', () => {
    expect(bidCatBundle(coin([at(A, 2), insc(99)]), A)).toEqual({ ok: true, cats: [2], headlineCatNumber: 2 });
  });

  it('lists each cat once, ascending, and accepts the headline in another spelling', () => {
    expect(bidCatBundle(coin([at(B, 7), at(A, 2), at(A, 2)]), A.toUpperCase() as CatId)).toEqual({ ok: true, cats: [2, 7], headlineCatNumber: 2 });
  });

  it.each<[string, CatUtxoContent, CatId, string, string[]]>([
    ['an index behind', coin([at(A, 2)], false), A, 'content-unknown', []],
    ['no cat on the coin', coin([insc(99)]), A, 'no-cats', []],
    ['the headline not on the coin', coin([at(A, 2)]), B, 'headline-cat-not-on-coin', [B]],
    ['a headline that is not a cat id', coin([at(A, 2)]), 'cat #2' as CatId, 'headline-cat-not-on-coin', ['cat #2']],
    ['a headline in inscription style (`<txid>i0`)', coin([at(A, 2)]), `${A}i0` as CatId, 'headline-cat-not-on-coin', [`${A}i0`]],
    ['a cat without its number', coin([at(A, 2), at(B, null)]), A, 'cat-number-unknown', [B]],
  ])('%s: refused', (_name, c, headline, reason, catIds) => {
    expect(bidCatBundle(c, headline)).toEqual({ ok: false, reason, catIds });
  });
});
