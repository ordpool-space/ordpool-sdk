import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { firstValueFrom, of } from 'rxjs';

import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { AUTO_SCAN_MAX_VALUE_SAT, UtxoContentScanner } from './utxo-content-scanner.service.js';
import { UtxoScanState } from './utxo-content.types.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture } from '../cat21-ord/cats-at-output.fixtures.js';
import { selectFunding } from '../cat21-core/select-funding.js';
import { expertRequiredCause } from '../cat21-fee/funding-safety.js';
import { cleanOutputFixture } from './utxo-content.fixtures.js';
import { cat21OrdCatAnswerFixture } from './coin-answers.fixtures.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

const CAT_DE = parseCatId('de'.repeat(32));

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const ordApiUrl = 'https://ord.test';
const cat21OrdApiUrl = 'https://cat21ord.test';
const cfg: Cat21SdkConfig = { mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl, cat21OrdApiUrl, contentScan: SCAN_WITHOUT_PALINDROMES };

/**
 * Genesis cat, with the two `GET /output/<outpoint>` bodies its hosts really
 * return. Kept verbatim because the hosts disagree on the cat key —
 * ord.ordpool.space says `inscriptions`, cat21-ord says `cats`, since it
 * rewrites its own JSON — and a hand-written pair would hide that.
 */
const OUTPOINT = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892:0';
/** cat21-ord's key for the cat, as its `/output` lists it, and the cat id behind it. */
const CAT_KEY = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892i0';
const CAT_ID = catIdOfCat21OrdKey(CAT_KEY);

/** ord reports this same number as the cat's `sat` on GET /cat/0. */
const GENESIS_SAT = 596964966600565;

type HttpGetResult = Record<string, unknown>;

function buildScanner(ordBody: HttpGetResult, cat21OrdBody: HttpGetResult, opts: { catLookup?: 'found' | 'not-found'; catAt?: { satpoint: string; sat: number } } = {}) {
  // Mock native fetch (the scanner's HTTP primitive) — return each host's
  // `GET /output/<outpoint>` body based on the URL, mirroring what the two ord
  // instances really answer; cat21-ord's `GET /inscription/<key>` answers the
  // captured cat record for that key (number 0, placed by `catAt`), or 404 with `not-found`.
  const fetchMock = jest.fn((input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(cat21OrdApiUrl) && url.includes('/inscription/')) {
      if (opts.catLookup === 'not-found') return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) } as unknown as Response);
      const key = url.split('/inscription/')[1];
      const at = opts.catAt ?? { satpoint: `${'aa'.repeat(32)}:0:0`, sat: null };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(cat21OrdCatAnswerFixture(key, 0, at.satpoint, at.sat)) } as unknown as Response);
    }
    const body = url.startsWith(cat21OrdApiUrl) ? cat21OrdBody : ordBody;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    } as unknown as Response);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  const scanner = new UtxoContentScanner(cfg);
  return { scanner, fetchMock };
}

describe('UtxoContentScanner rare sats', () => {
  it('carries every rare sat on the output, with its offset, into the content', async () => {
    // Two epoch-0 block starts in one range: block 1 at 5_000_000_000 and block 2 at 10_000_000_000.
    const { scanner } = buildScanner(
      { value: 546, inscriptions: [], runes: null, sat_ranges: [[4_999_999_998, 10_000_000_001]] },
      { value: 546, cats: [], sat_ranges: [[4_999_999_998, 10_000_000_001]] },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error('expected assets');
    expect(state.content.rareSats).toEqual([
      { sat: '5000000000', offset: 2, block: 1, kind: 'uncommon' },
      { sat: '10000000000', offset: 5_000_000_002, block: 2, kind: 'uncommon' },
    ]);
  });
});

describe('UtxoContentScanner catSat', () => {
  it('reports the sat the cat sits on, from its own record', async () => {
    const { scanner } = buildScanner(
      { value: 546, inscriptions: [], runes: null, sat_ranges: [[GENESIS_SAT, 596964966601111]] },
      { value: 546, cats: [CAT_KEY] },
      { catAt: { satpoint: `${OUTPOINT}:0`, sat: GENESIS_SAT } },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    expect(state.kind).toBe('scanned-with-assets');
    if (state.kind !== 'scanned-with-assets') return;
    expect(state.content.catIds).toEqual([CAT_ID]);
    // The record's sat, the same number ord answers for GET /cat/0.
    expect(state.content.catSat).toBe(GENESIS_SAT);
  });

  it('leaves catSat null when the cat\'s record is not found: the same record gives its position', async () => {
    const { scanner } = buildScanner(
      { value: 546, inscriptions: [], runes: null, sat_ranges: [[GENESIS_SAT, 596964966601111]] },
      { value: 546, cats: [CAT_KEY] },
      { catLookup: 'not-found' },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error('expected assets');
    expect({ catIds: state.content.catIds, number: state.content.cats[0]?.number, catSat: state.content.catSat })
      .toEqual({ catIds: [CAT_ID], number: null, catSat: null });
  });

  it('leaves catSat null when the outpoint holds no cat', async () => {
    const { scanner } = buildScanner(
      // A plain inscription still makes this "with assets", so the branch is
      // reached with an empty cat list rather than short-circuiting to clean.
      { value: 546, inscriptions: [`${'b'.repeat(64)}i0`], runes: null, sat_ranges: [[GENESIS_SAT, 1]] },
      { value: 546, cats: [] }
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error('expected assets');
    expect(state.content.catIds).toEqual([]);
    expect(state.content.catSat).toBeNull();
  });

  it('leaves catSat null only when NEITHER instance has sat ranges', async () => {
    const { scanner } = buildScanner(
      // Neither the full ord nor cat21-ord returned sat ranges for this
      // output. The cat is still flagged; only the sat link is unavailable.
      { value: 546, inscriptions: [], runes: null },
      { value: 546, cats: [CAT_KEY] }
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error('expected assets');
    expect(state.content.catIds).toEqual([CAT_ID]);
    expect(state.content.catSat).toBeNull();
  });

  it('routes an output NEITHER ord has indexed to scan-failed, not to clean', async () => {
    // Both instances answer 200 with no sat ranges, which is what ord returns
    // for an output whose block it has not finished indexing. That body is
    // byte-identical to a genuinely empty output, so reading it as clean is how
    // a freshly-confirmed asset-bearing coin gets spent for fees.
    const { scanner } = buildScanner(
      { value: 546, inscriptions: [], runes: null },
      { value: 546, cats: [] },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    expect(state.kind).toBe('scan-failed');
    if (state.kind !== 'scan-failed') throw new Error('expected scan-failed');
    // The message says "unknown", not "has assets": the caller and any human
    // reading a log need to know this is no-answer rather than a detection.
    expect(state.message).toContain('has not indexed');
  });

  it('reads every sat range of an output with hundreds of them, so a rare sat in any of them is found', async () => {
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < 500; i++) ranges.push([5_000_000_001 + i * 2, 5_000_000_002 + i * 2]);
    ranges.push([5_000_000_000, 5_000_000_001]);
    const { scanner } = buildScanner(
      { value: 546, inscriptions: [], runes: {}, sat_ranges: ranges, address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la' },
      { value: 546, cats: [], sat_ranges: [[5_000_000_000, 5_000_000_546]], address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la' },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error(`expected assets, got ${state.kind}`);
    expect(state.content.rareSats).toEqual([{ sat: '5000000000', offset: 500, block: 1, kind: 'uncommon' }]);
    expect(state.content.incomplete).toBe(false);
  });

  it('takes catSat from the cat\'s record in cat21-ord also when the full ord has not indexed the output', async () => {
    const { scanner } = buildScanner(
      // Full ord lagging: no sat ranges for this output yet.
      { value: 546, inscriptions: [], runes: null },
      // cat21-ord (--index-sats) is the cat indexer and has the cat's record.
      { value: 546, cats: [CAT_KEY], sat_ranges: [[GENESIS_SAT, 596964966601111]] },
      { catAt: { satpoint: `${OUTPOINT}:0`, sat: GENESIS_SAT } },
    );

    const state = await firstValueFrom(scanner.scan(OUTPOINT));

    if (state.kind !== 'scanned-with-assets') throw new Error('expected assets');
    expect(state.content.catIds).toEqual([CAT_ID]);
    expect(state.content.catSat).toBe(GENESIS_SAT);
  });
});

describe('UtxoContentScanner.classify (ContentScanPort adapter)', () => {
  function makeScanner(): UtxoContentScanner {
    return new UtxoContentScanner(cfg);
  }
  it('scanned-clean => clean', async () => {
    const scanner = makeScanner();
    jest.spyOn(scanner, 'scan').mockReturnValue(of<UtxoScanState>({ kind: 'scanned-clean' }));
    expect(await scanner.classify('aa:0')).toEqual({ verdict: 'clean' });
  });

  it('scanned-with-assets => has-assets, carrying WHAT was found', async () => {
    const scanner = makeScanner();
    jest.spyOn(scanner, 'scan').mockReturnValue(
      of<UtxoScanState>({
        kind: 'scanned-with-assets',
        content: {
          outpoint: 'aa:0',
          inscriptionIds: ['abc123i0'],
          runes: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
          catIds: [CAT_DE],
          cats: [{ catId: CAT_DE, number: 1234, sat: null }],
          catSat: 1857900000000000,
          rareSat: { sat: '1857900000000000', block: 371, rarity: 'uncommon' }, rareSats: [{ sat: '1857900000000000', offset: 0, block: 371, kind: 'uncommon' }], moreRareSats: false, incomplete: false,
        },
      }),
    );
    // The names, not just the flag: nobody can consent to losing an asset they
    // cannot see, and this adapter is the single place that already knows.
    expect(await scanner.classify('aa:0')).toEqual({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: ['abc123i0'],
        runeNames: ['UNCOMMON•GOODS'],
        // And how much of it: a line says what would be lost.
        runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
        catIds: [CAT_DE],
        cats: [{ catId: CAT_DE, number: 1234, sat: null }],
        // The sat the cats sit on, for a cat whose number is unknown.
        catSat: 1857900000000000,
        rareSat: { sat: '1857900000000000', block: 371, rarity: 'uncommon' }, rareSats: [{ sat: '1857900000000000', offset: 0, block: 371, kind: 'uncommon' }], moreRareSats: false, incomplete: false,
      },
    });
  });

  it('scan-failed rejects, so the coin is bucketed as unknown content, never as clean or as named assets', async () => {
    const scanner = makeScanner();
    jest.spyOn(scanner, 'scan').mockReturnValue(of<UtxoScanState>({ kind: 'scan-failed', message: 'ord down' }));
    await expect(scanner.classify('aa:0')).rejects.toThrow('content of aa:0 is unknown: scan-failed');
  });

  it('seam: a scan-failed coin through selectFunding blocks with cause unknown-content', async () => {
    // Load-bearing seam test: the scanner and the funding policy are proven
    // apart; this pins that the scanner's answer reaches the policy as
    // "content unknown", not as "carries unnamed assets".
    const scanner = makeScanner();
    jest.spyOn(scanner, 'scan').mockReturnValue(of<UtxoScanState>({ kind: 'scan-failed', message: 'ord down' }));
    const coin = { txid: 'e'.repeat(64), vout: 0, value: 20_000 };
    const rec = await selectFunding([coin], 2_000, scanner, undefined, 'separate-payment-address');
    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.bucket).toBe('failed');
    expect(expertRequiredCause(rec)).toBe('unknown-content');
  });
});

describe('UtxoContentScanner cache: a failed scan is not a verdict', () => {
  /** Count real HTTP attempts; the cache is what decides whether one happens. */
  function countingFetch(fail: boolean): { calls: () => number } {
    let calls = 0;
    globalThis.fetch = (async (url: string) => {
      calls += 1;
      if (fail) throw new Error('ord unreachable');
      // The captured clean answers (utxo-content.fixtures.ts), each instance its own.
      const clean = cleanOutputFixture();
      return { ok: true, status: 200, json: async () => (String(url).startsWith(cat21OrdApiUrl) ? clean.cat21Ord : clean.ord) };
    }) as unknown as typeof globalThis.fetch;
    return { calls: () => calls };
  }

  it('RE-ATTEMPTS an outpoint whose previous scan failed', async () => {
    const { calls } = countingFetch(true);
    const scanner = new UtxoContentScanner(cfg);
    await firstValueFrom(scanner.scan('bb:0'));
    const afterFirst = calls();
    expect(scanner.getState('bb:0').kind).toBe('scan-failed');

    // A failure describes the last ATTEMPT, not the outpoint: ord being briefly
    // unreachable, or not yet having indexed the output, both resolve on their
    // own. Serving that from cache would freeze the coin for the scanner's
    // whole lifetime.
    await firstValueFrom(scanner.scan('bb:0'));
    expect(calls()).toBeGreaterThan(afterFirst);
  });

  it('does NOT re-attempt an outpoint that scanned cleanly', async () => {
    // Contents cannot change once ord has processed the block that created the
    // output, so re-fetching is pure cost.
    const { calls } = countingFetch(false);
    const scanner = new UtxoContentScanner(cfg);
    await firstValueFrom(scanner.scan('cc:0'));
    const afterFirst = calls();
    await firstValueFrom(scanner.scan('cc:0'));
    expect(calls()).toBe(afterFirst);
  });
});

describe('UtxoContentScanner autoScan gates', () => {
  const clean = { value: 1_000, inscriptions: [], runes: null, sat_ranges: [[1, 2]] };
  const coin = (value: number, id: string) => ({ txid: id.repeat(64).slice(0, 64), vout: 0, value });

  /** Outpoints the scanner actually fetched, deduped across the two hosts. */
  const scanned = (fetchMock: { mock: { calls: unknown[][] } }): string[] => [
    ...new Set(
      fetchMock.mock.calls
        .map((c) => String(c[0]).split('/output/')[1])
        .filter((x): x is string => !!x),
    ),
  ];

  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('skips coins ABOVE the ceiling: a big coin is scanned on demand, not in the background', async () => {
    const { scanner, fetchMock } = buildScanner(clean, { value: 1_000, cats: [] });
    scanner.autoScan([coin(1_000, 'a'), coin(AUTO_SCAN_MAX_VALUE_SAT + 1, 'b')]);
    await settle();
    expect(scanned(fetchMock)).toEqual([`${'a'.repeat(64)}:0`]);
  });

  it('skips coins BELOW the funding floor: dust can never be selected, so scanning it buys nothing', async () => {
    const { scanner, fetchMock } = buildScanner(clean, { value: 1_000, cats: [] });
    // 546 cannot cover postage + a positive fee at any rate, so it is below the
    // floor for every plan; 5_000 covers.
    scanner.autoScan([coin(546, 'c'), coin(5_000, 'd')], 1_000);
    await settle();
    expect(scanned(fetchMock)).toEqual([`${'d'.repeat(64)}:0`]);
  });

  it('scans everything under the ceiling when no floor is known yet', async () => {
    const { scanner, fetchMock } = buildScanner(clean, { value: 1_000, cats: [] });
    scanner.autoScan([coin(546, 'e'), coin(5_000, 'f')]);
    await settle();
    expect(scanned(fetchMock).sort()).toEqual(
      [`${'e'.repeat(64)}:0`, `${'f'.repeat(64)}:0`].sort(),
    );
  });
});

describe('UtxoContentScanner cat numbers', () => {
  /** cat #2 as captured from regtest cat21-ord (cats-at-output.fixtures.ts). */
  const REGTEST_CAT_KEY = cat21OrdCatInscriptionFixture.id;
  const REGTEST_CAT_ID = catIdOfCat21OrdKey(REGTEST_CAT_KEY);
  const REGTEST_OUTPOINT = cat21OrdOutputWithCatFixture.outpoint;
  const SECOND_OUTPOINT = `${'e'.repeat(64)}:0`;

  /** A fetch answering per URL; `inscription` decides cat21-ord's /inscription answer. */
  function routedScanner(inscription: () => { status: number; body: unknown }) {
    const calls: string[] = [];
    const fetchMock = jest.fn((input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      const answer = (status: number, body: unknown) =>
        Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as unknown as Response);
      if (url.includes('/inscription/')) {
        const r = inscription();
        return answer(r.status, r.body);
      }
      if (url.startsWith(cat21OrdApiUrl)) return answer(200, cat21OrdOutputWithCatFixture);
      return answer(200, { value: 546, inscriptions: [], runes: {}, sat_ranges: cat21OrdOutputWithCatFixture.sat_ranges, address: cat21OrdOutputWithCatFixture.address });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return { scanner: new UtxoContentScanner(cfg), calls };
  }
  const inscriptionCalls = (calls: string[]) => calls.filter((u) => u.includes('/inscription/'));

  it('names each cat by its number from cat21-ord /inscription, and the port detail carries it', async () => {
    const { scanner, calls } = routedScanner(() => ({ status: 200, body: cat21OrdCatInscriptionFixture }));

    const detail = await scanner.classify(REGTEST_OUTPOINT);

    expect(detail).toEqual({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: [],
        runeNames: [],
        catIds: [REGTEST_CAT_ID],
        cats: [{ catId: REGTEST_CAT_ID, number: 2, sat: cat21OrdCatInscriptionFixture.sat }],
        // The sat the cat's captured record gives it on this output.
        catSat: cat21OrdCatInscriptionFixture.sat,
        rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
        runeBalances: null,
      },
    });
    expect(inscriptionCalls(calls)).toEqual([`${cat21OrdApiUrl}/inscription/${REGTEST_CAT_KEY}`]);
  });

  it.each([
    ['answers 500', { status: 500, body: 'boom' }],
    ['answers without an integer number', { status: 200, body: { ...cat21OrdCatInscriptionFixture, number: '2' } }],
  ])('a lookup that %s leaves the number null and the coin an asset coin', async (_label, answer) => {
    const { scanner } = routedScanner(() => answer);

    const state = await firstValueFrom(scanner.scan(REGTEST_OUTPOINT));

    expect(state.kind === 'scanned-with-assets' ? state.content.cats : state).toEqual([{ catId: REGTEST_CAT_ID, number: null, sat: answer.status === 200 ? cat21OrdCatInscriptionFixture.sat : null }]);
  });

  it('a record once read is cached for its output: after reset the same output asks nothing; the same cat on another output is read for where it sits there', async () => {
    const { scanner, calls } = routedScanner(() => ({ status: 200, body: cat21OrdCatInscriptionFixture }));
    await firstValueFrom(scanner.scan(REGTEST_OUTPOINT));
    scanner.reset();
    const same = await firstValueFrom(scanner.scan(REGTEST_OUTPOINT));
    const afterSame = inscriptionCalls(calls).length;

    const other = await firstValueFrom(scanner.scan(SECOND_OUTPOINT));

    expect({
      same: same.kind === 'scanned-with-assets' ? same.content.cats : same,
      afterSame,
      // The captured record places the cat on REGTEST_OUTPOINT, so on another output no sat is claimed.
      other: other.kind === 'scanned-with-assets' ? other.content.cats : other,
      total: inscriptionCalls(calls).length,
    }).toEqual({
      same: [{ catId: REGTEST_CAT_ID, number: 2, sat: cat21OrdCatInscriptionFixture.sat }],
      afterSame: 1,
      other: [{ catId: REGTEST_CAT_ID, number: 2, sat: null }],
      total: 2,
    });
  });

  it('a failed lookup is not cached: the next scan asks again and gets the number', async () => {
    let attempt = 0;
    const { scanner, calls } = routedScanner(() => (attempt++ === 0 ? { status: 500, body: 'boom' } : { status: 200, body: cat21OrdCatInscriptionFixture }));
    await firstValueFrom(scanner.scan(REGTEST_OUTPOINT));

    const second = await firstValueFrom(scanner.scan(SECOND_OUTPOINT));

    expect(second.kind === 'scanned-with-assets' ? second.content.cats : second).toEqual([{ catId: REGTEST_CAT_ID, number: 2, sat: null }]);
    expect(inscriptionCalls(calls)).toHaveLength(2);
  });
});
