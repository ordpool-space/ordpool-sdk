/**
 * @test-kind unit
 * Real:   getCatsAtOutput, cat21OrdFetchReader
 * Faked:  fetch (the reader's IO), answering with cat21-ord bodies captured in cats-at-output.fixtures.ts
 *         (cat21-ord 486f5338, regtest, 2026-10-11; the spent output from ord.cat21.space, 2026-11-18)
 *         and variations of those bodies named per case
 * Proves: a cat's output reads as its cat number from /inscription, never the id's index; an output without
 *         cats reads as []; a 404 and a spent output (200, spent:true) as null; every other shape throws
 *         instead of shrinking the list; an output with many cats keeps at most CATS_AT_OUTPUT_CONCURRENCY
 *         /inscription requests open (a Cat21OrdReader at the IO boundary counts them) and starts none after
 *         a failure
 *
 * @jest-environment node
 */
import {
  cat21OrdCatInscriptionFixture,
  cat21OrdOutputNotFoundBody,
  cat21OrdOutputWithCatFixture,
  cat21OrdOutputWithoutCatsFixture,
  cat21OrdSpentOutputFixture,
} from './cats-at-output.fixtures';
import { cat21OrdFetchReader, CATS_AT_OUTPUT_CONCURRENCY, type Cat21OrdReader, getCatsAtOutput } from './cats-at-output';

const BASE = 'http://cat21-ord.test';
const CAT_TXID = '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37';
/** cat21-ord's key for the cat minted in CAT_TXID, as its `/output` lists it. */
const CAT_KEY = `${CAT_TXID}i0`;
const OTHER_ID = `${'cd'.repeat(32)}i0`;

/** A fetch answering `routes[url]`, a text 404 like cat21-ord's for anything else, recording each call. */
function fakeFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; accept: string | null }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, accept: new Headers(init?.headers).get('accept') });
    const route = routes[url];
    if (!route) return new Response(cat21OrdOutputNotFoundBody, { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { impl, calls };
}

describe('getCatsAtOutput', () => {
  it('reads the captured cat output as cat #2, the /inscription number, asking JSON of the given base', async () => {
    const f = fakeFetch({
      [`${BASE}/output/${CAT_TXID}:0`]: { body: cat21OrdOutputWithCatFixture },
      [`${BASE}/inscription/${CAT_KEY}`]: { body: cat21OrdCatInscriptionFixture },
    });
    expect(await getCatsAtOutput(cat21OrdFetchReader(`${BASE}/`, { fetch: f.impl }), CAT_TXID, 0)).toEqual([2]);
    expect(f.calls).toEqual([
      { url: `${BASE}/output/${CAT_TXID}:0`, accept: 'application/json' },
      { url: `${BASE}/inscription/${CAT_KEY}`, accept: 'application/json' },
    ]);
  });

  it('reads the captured change output as [] and looks nothing up', async () => {
    const f = fakeFetch({ [`${BASE}/output/${CAT_TXID}:1`]: { body: cat21OrdOutputWithoutCatsFixture } });
    expect(await getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), CAT_TXID, 1)).toEqual([]);
    expect(f.calls.map((c) => c.url)).toEqual([`${BASE}/output/${CAT_TXID}:1`]);
  });

  it('answers null for the 404 cat21-ord gives an output it never saw', async () => {
    const f = fakeFetch({});
    expect(await getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), 'ab'.repeat(32), 0)).toBeNull();
  });

  it('answers null for the 200 spent:true cat21-ord gives a spent output, and looks nothing up', async () => {
    const txid = cat21OrdSpentOutputFixture.transaction;
    const f = fakeFetch({ [`${BASE}/output/${txid}:11`]: { body: cat21OrdSpentOutputFixture } });

    expect(await getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), txid, 11)).toBeNull();
    expect(f.calls.map((c) => c.url)).toEqual([`${BASE}/output/${txid}:11`]);
  });

  it('asks for the txid in lower case', async () => {
    const f = fakeFetch({
      [`${BASE}/output/${CAT_TXID}:0`]: { body: cat21OrdOutputWithCatFixture },
      [`${BASE}/inscription/${CAT_KEY}`]: { body: cat21OrdCatInscriptionFixture },
    });
    expect(await getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), CAT_TXID.toUpperCase(), 0)).toEqual([2]);
  });

  it('several cats come back ascending and once each; a cursed (negative) number is kept, as /address keeps it', async () => {
    const f = fakeFetch({
      [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithCatFixture, cats: [CAT_KEY, OTHER_ID, CAT_KEY] } },
      [`${BASE}/inscription/${CAT_KEY}`]: { body: cat21OrdCatInscriptionFixture },
      [`${BASE}/inscription/${OTHER_ID}`]: { body: { ...cat21OrdCatInscriptionFixture, id: OTHER_ID, number: -1 } },
    });
    expect(await getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), CAT_TXID, 0)).toEqual([-1, 2]);
  });

  describe('throws instead of shrinking the list', () => {
    const cases: [string, Record<string, { status?: number; body: unknown }>, string][] = [
      ['an /output error other than 404',
        { [`${BASE}/output/${CAT_TXID}:0`]: { status: 500, body: 'boom' } },
        `cat21-ord ${BASE}/output/${CAT_TXID}:0 answered 500`],
      ['an /output body without a cats list',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithCatFixture, cats: undefined } } },
        'has no cats list'],
      ['a cats entry that is a number, not a cat key',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithCatFixture, cats: [2] } } },
        'lists 2, not a cat'],
      ['an /output cat21-ord reports as not indexed yet',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithoutCatsFixture, indexed: false } } },
        'has not indexed'],
      ['an /output without sat ranges',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithoutCatsFixture, sat_ranges: undefined } } },
        'has not indexed'],
      ['an /output with empty sat ranges',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: { ...cat21OrdOutputWithoutCatsFixture, sat_ranges: [] } } },
        'has not indexed'],
      ['an inscription id /inscription answers 404 for',
        { [`${BASE}/output/${CAT_TXID}:0`]: { body: cat21OrdOutputWithCatFixture } },
        `lists cat ${CAT_TXID}, which /inscription/${CAT_KEY} does not know`],
      ['an inscription whose number is not an integer',
        {
          [`${BASE}/output/${CAT_TXID}:0`]: { body: cat21OrdOutputWithCatFixture },
          [`${BASE}/inscription/${CAT_KEY}`]: { body: { ...cat21OrdCatInscriptionFixture, number: '2' } },
        },
        'has number "2", not a cat number'],
    ];
    it.each(cases)('%s', async (_name, routes, message) => {
      const f = fakeFetch(routes);
      await expect(getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), CAT_TXID, 0)).rejects.toThrow(message);
    });

    it.each([
      ['a txid that is not 64 hex', 'xyz', 0],
      ['a negative output index', CAT_TXID, -1],
      ['a fractional output index', CAT_TXID, 0.5],
    ])('%s, before any request', async (_name, txid, vout) => {
      const f = fakeFetch({});
      await expect(getCatsAtOutput(cat21OrdFetchReader(BASE, { fetch: f.impl }), txid, vout)).rejects.toThrow('getCatsAtOutput:');
      expect(f.calls).toEqual([]);
    });
  });
});

describe('getCatsAtOutput on an output with many cats', () => {
  // Ten cats, each minted in its own transaction, so each is cat21-ord's `<txid>i0`.
  const txids = Array.from({ length: 10 }, (_, i) => String(i).repeat(64));
  const ids = txids.map((txid) => `${txid}i0`);

  /**
   * A reader at the IO boundary: /output lists the ten ids, each /inscription is answered
   * a few event-loop turns later (cat number 100 + index, or a 404 for `missingId`),
   * recording how many requests are open at once.
   */
  function slowReader(missingId?: string) {
    const seen = { open: 0, maxOpen: 0, inscriptionCalls: 0 };
    const reader: Cat21OrdReader = {
      async getJson(path: string): Promise<unknown> {
        if (path.startsWith('/output/')) return { ...cat21OrdOutputWithCatFixture, cats: ids };
        seen.inscriptionCalls++;
        seen.open++;
        seen.maxOpen = Math.max(seen.maxOpen, seen.open);
        for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
        seen.open--;
        const id = path.slice('/inscription/'.length);
        if (id === missingId) return null;
        return { ...cat21OrdCatInscriptionFixture, id, number: 100 + ids.indexOf(id) };
      },
    };
    return { reader, seen };
  }

  it('keeps CATS_AT_OUTPUT_CONCURRENCY (4) /inscription requests open at most, and resolves all ten', async () => {
    const { reader, seen } = slowReader();
    const numbers = await getCatsAtOutput(reader, CAT_TXID, 0);
    expect([CATS_AT_OUTPUT_CONCURRENCY, seen.maxOpen, seen.inscriptionCalls]).toEqual([4, 4, 10]);
    expect(numbers).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
  });

  it('starts no further request once one id does not resolve, and rejects with that id', async () => {
    const { reader, seen } = slowReader(ids[0]);
    await expect(getCatsAtOutput(reader, CAT_TXID, 0)).rejects.toThrow(`lists cat ${txids[0]}, which /inscription/${ids[0]} does not know`);
    // The rejection arrives while the other three requests are still open. Let the event loop
    // run until they are answered and a worker would have taken the next id, then count.
    for (let turn = 0; turn < 40; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect([seen.open, seen.inscriptionCalls]).toEqual([0, 4]);
  });
});
