/**
 * @test-kind unit
 * Real:   Slots, coinByCoin, checkCoins, selectFunding, scanActionInputs, scanWatchOnly,
 *         classifyOutpoint, UtxoContentScanner
 * Faked:  the scan port and the watch-only probe, held open by the test; `fetch`, answering the captured
 *         clean outputs of both indexes
 * Proves: at most five coins are checked at once, by one call and by everything that checks coins together;
 *         every coin is still checked; a check that fails, is cancelled or never answers gives its place
 *         back; a check cancelled while it waits never starts; coins that read their cats while they hold
 *         every place are checked to the end; a single check does not wait for a long list; the time limit
 *         of a check counts from its start, which its caller is told; a silent index is waited for once and one last
 *         try, however long the list, and every coin without an answer is told as not checked, never as clean;
 *         coins that hang do not end the check of the others
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { ContentScanPort } from './ports.js';
import { selectFunding } from './select-funding.js';
import { NoAnswerError, READ_TIMEOUT_MS } from './request-limit.js';
import { BACKGROUND_CHECKS_AT_ONCE, checkCoins, COIN_CHECKS_AT_ONCE, LAST_TRY_MS, Slots } from './slots.js';
import { makeWatchOnlyProbe } from '../wallet/xpub/make-watch-only-probe.js';
import { Network } from '../network.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { scanWatchOnly } from '../wallet/xpub/scan-watch-only.js';
import { scanActionInputs } from '../inscribe/action-input-check.js';
import { UtxoContentScanner } from '../cat21-mint/utxo-content-scanner.service.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { cat21OrdCatAnswerFixture } from '../cat21-mint/coin-answers.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

const turn = () => new Promise((r) => setTimeout(r, 0));

/** Work that stays open until the test lets it go, and how much of it was open at most. */
function heldWork() {
  const open: Array<() => void> = [];
  let running = 0;
  const seen = { peak: 0, started: 0 };
  return {
    seen,
    async hold(): Promise<void> {
      seen.started++;
      seen.peak = Math.max(seen.peak, ++running);
      await new Promise<void>((resolve) => open.push(resolve));
      running--;
    },
    /** Lets everything go, wave by wave, until `done` settles. */
    async drain<T>(done: Promise<T>): Promise<T> {
      let settled = false;
      const end = () => { settled = true; };
      done.then(end, end);
      while (!settled) {
        await turn();
        open.splice(0).forEach((go) => go());
      }
      return done;
    },
  };
}

const coins = Array.from({ length: 12 }, (_, i) => ({ txid: i.toString(16).repeat(64), vout: 0, value: 10_000 + i }));

describe('Slots', () => {
  it('starts the waiting work in its order, a place at a time, also after a failure', async () => {
    const slots = new Slots(2);
    const started: string[] = [];
    const end: Record<string, (error?: Error) => void> = {};
    const work = (name: string) => slots.run(() => {
      started.push(name);
      return new Promise<string>((resolve, reject) => { end[name] = (error) => (error ? reject(error) : resolve(name)); });
    });
    const a = work('a'), b = work('b'), c = work('c'), d = work('d');
    await turn();
    expect(started).toEqual(['a', 'b']);
    end.b(new Error('b broke'));
    await expect(b).rejects.toThrow('b broke');
    await turn();
    expect(started).toEqual(['a', 'b', 'c']);
    end.a(); end.c();
    await turn();
    end.d();
    expect(await Promise.all([a, c, d])).toEqual(['a', 'c', 'd']);
  });

  it('never starts work that is cancelled while it waits, and passes its place on', async () => {
    const slots = new Slots(1);
    const started: string[] = [];
    let endFirst = () => {};
    const first = slots.run(() => new Promise<void>((resolve) => { started.push('first'); endFirst = resolve; }));
    const cancel = new AbortController();
    const waiting = slots.run(async () => { started.push('waiting'); }, cancel.signal);
    const last = slots.run(async () => { started.push('last'); });
    cancel.abort(new Error('not needed'));
    await expect(waiting).rejects.toThrow('not needed');
    await expect(slots.run(async () => { started.push('too late'); }, cancel.signal)).rejects.toThrow('not needed');
    endFirst();
    await Promise.all([first, last]);
    expect(started).toEqual(['first', 'last']);
  });
});

describe('one call checks at most five coins at once, and every coin', () => {
  const port = (work: ReturnType<typeof heldWork>): ContentScanPort => ({ classify: async () => { await work.hold(); return 'clean'; } });

  it.each([
    ['selectFunding', (w: ReturnType<typeof heldWork>) => selectFunding(coins, 2_000, port(w))],
    ['scanActionInputs', (w: ReturnType<typeof heldWork>) => scanActionInputs(port(w), coins.map(({ txid, vout }) => ({ role: 'sat-source' as const, txid, vout, offset: 0 })))],
    ['scanWatchOnly', (w: ReturnType<typeof heldWork>) => scanWatchOnly({
      extendedPublicKey: 'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ',
      network: Network.Mainnet, scriptType: 'p2tr', gapLimit: coins.length,
      probe: async () => { await w.hold(); return { funded: false }; },
    })],
  ] as const)('%s', async (_name, check) => {
    const work = heldWork();
    await work.drain<unknown>(check(work));
    expect(work.seen).toEqual({ peak: COIN_CHECKS_AT_ONCE, started: coins.length });
  });
});

describe('everything that asks the indexes about coins shares the five places', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: SCAN_WITHOUT_PALINDROMES };
  const CLEAN = cleanOutputFixture();
  const cleanAnswer = (url: string) => new Response(JSON.stringify(url.startsWith(urls.ordApiUrl) ? CLEAN.ord : CLEAN.cat21Ord));

  it('two scanners and two callers of classifyOutpoint', async () => {
    const work = heldWork();
    globalThis.fetch = (async (input: string) => {
      // Each check asks both indexes at once; the one counted stands for the coin.
      if (input.startsWith(urls.ordApiUrl)) await work.hold();
      return cleanAnswer(input);
    }) as unknown as typeof fetch;
    const scanners = [0, 1].map(() => new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' }));
    const outpoints = coins.map((c) => `${c.txid}:0`);

    const answers = await work.drain(Promise.all([
      ...scanners.flatMap((s) => outpoints.map(async (o) => (await s.classify(o)) !== null)),
      ...outpoints.flatMap((o) => [classifyOutpoint(o, urls), classifyOutpoint(o, urls)].map(async (c) => (await c).clean)),
    ]));

    expect(answers).toEqual(new Array(48).fill(true));
    expect(work.seen).toEqual({ peak: COIN_CHECKS_AT_ONCE, started: 48 });
  });

  it('a scanner that is reset drops its waiting checks, and the next one gets their places', async () => {
    const work = heldWork();
    const asked: string[] = [];
    globalThis.fetch = (async (input: string) => {
      asked.push(input);
      if (input.startsWith(urls.ordApiUrl)) await work.hold();
      return cleanAnswer(input);
    }) as unknown as typeof fetch;
    const scanner = new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' });
    const before = coins.map((c) => scanner.classify(`${c.txid}:0`).then(() => 'answered', (e: Error) => e.message));
    await turn();
    scanner.reset();
    const after = scanner.classify(`${'e'.repeat(64)}:7`);
    expect(await work.drain(after)).toEqual({ verdict: 'clean' });
    // No check of the previous wallet gives a verdict, the started ones neither.
    expect((await Promise.all(before)).filter((m) => m.endsWith('is unknown: scan-failed'))).toHaveLength(coins.length);
    expect(asked.filter((a) => a.startsWith(urls.ordApiUrl))).toHaveLength(COIN_CHECKS_AT_ONCE + 1);
  });

  it('five coins with several cats each are checked to the end, while they hold every place', async () => {
    const work = heldWork();
    const cats = (outpoint: string) => ['1', '2', '3'].map((n) => `${n.repeat(8)}${outpoint.slice(0, 56)}i0`);
    globalThis.fetch = (async (input: string) => {
      const outpoint = input.split('/output/')[1];
      if (outpoint === undefined) {
        await work.hold();
        return new Response(JSON.stringify(cat21OrdCatAnswerFixture(input.split('/inscription/')[1], 7, `${'aa'.repeat(32)}:0:0`, null)));
      }
      return input.startsWith(urls.ordApiUrl) ? cleanAnswer(input) : new Response(JSON.stringify({ ...CLEAN.cat21Ord, cats: cats(outpoint) }));
    }) as unknown as typeof fetch;
    const scanner = new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' });
    const five = coins.slice(0, COIN_CHECKS_AT_ONCE).map((c) => `${c.txid}:0`);

    const answers = await work.drain(Promise.all([
      ...five.map(async (o) => { const a = await scanner.classify(o); return typeof a === 'string' ? [] : a.assets?.cats.map((c) => c.number); }),
      ...five.map(async (o) => (await classifyOutpoint(o, urls)).cats.map((c) => c.number)),
    ]));

    expect(answers).toEqual(new Array(10).fill([7, 7, 7]));
    expect(work.seen).toEqual({ peak: COIN_CHECKS_AT_ONCE, started: 30 });
  });

  it('a single check starts at once, however long the list that is being scanned in the background', async () => {
    const asked: string[] = [];
    const answer: Array<() => void> = [];
    globalThis.fetch = (async (input: string) => {
      if (input.startsWith(urls.ordApiUrl)) {
        asked.push(input.split('/output/')[1]);
        await new Promise<void>((resolve) => answer.push(resolve));
      }
      return cleanAnswer(input);
    }) as unknown as typeof fetch;
    const page = new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' });
    page.autoScan(Array.from({ length: 100 }, (_, i) => ({ txid: i.toString(16).padStart(64, '0'), vout: 1, value: 1_000 })));
    await turn();
    expect(asked).toHaveLength(BACKGROUND_CHECKS_AT_ONCE);
    const clicked = `${'c'.repeat(64)}:3`;
    const check = classifyOutpoint(clicked, urls);
    await turn();
    expect(asked.slice(BACKGROUND_CHECKS_AT_ONCE)).toEqual([clicked]);
    answer[BACKGROUND_CHECKS_AT_ONCE]();
    expect((await check).clean).toBe(true);
    page.reset();
    answer.forEach((go) => go());
    await turn();
  });

  it('the time limit counts from the start of a check, so coins that waited longer than it are answered', async () => {
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 60));
      init.signal!.throwIfAborted();
      return cleanAnswer(input);
    }) as unknown as typeof fetch;
    const from = performance.now();
    const starts: number[] = [];
    const checks = await Promise.all(Array.from({ length: 5 * COIN_CHECKS_AT_ONCE }, (_, vout) =>
      classifyOutpoint(`${'d'.repeat(64)}:${vout}`, { ...urls, timeoutMs: 200, onStart: () => { starts.push(performance.now() - from); } })));
    expect(checks.map((c) => c.clean)).toEqual(new Array(5 * COIN_CHECKS_AT_ONCE).fill(true));
    // The last ones started after the whole limit had passed since they were asked for, and were told when.
    expect(starts).toHaveLength(5 * COIN_CHECKS_AT_ONCE);
    expect(Math.max(...starts)).toBeGreaterThan(200);
  });

  it('a signal drops the checks that wait at once: they make no request and are not told to have started', async () => {
    let asked = 0;
    globalThis.fetch = ((_input: string, init: RequestInit) => {
      asked++;
      return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
    }) as unknown as typeof fetch;
    const stop = new AbortController();
    let started = 0;
    const checks = coins.map((c) => classifyOutpoint(`${c.txid}:0`, { ...urls, signal: stop.signal, onStart: () => { started++; } }).then(() => 'answered', (e: Error) => e.message));
    await turn();
    stop.abort(new Error('the account changed'));
    expect(await Promise.all(checks)).toEqual(coins.map(() => 'the account changed'));
    expect({ asked, started }).toEqual({ asked: 2 * COIN_CHECKS_AT_ONCE, started: COIN_CHECKS_AT_ONCE });
  });

  it('a scanner that is reset reads no further cat of the coins it was checking', async () => {
    const cats = Array.from({ length: 12 }, (_, i) => `${i.toString(16).repeat(64)}i0`);
    const read: string[] = [];
    globalThis.fetch = ((input: string, init: RequestInit) => {
      if (!input.includes('/inscription/')) return Promise.resolve(input.startsWith(urls.ordApiUrl) ? cleanAnswer(input) : new Response(JSON.stringify({ ...CLEAN.cat21Ord, cats })));
      read.push(input);
      return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
    }) as unknown as typeof fetch;
    const scanner = new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' });
    const check = scanner.classify(`${coins[0].txid}:0`).then(() => 'answered', (e: Error) => e.message);
    while (read.length < COIN_CHECKS_AT_ONCE) await turn();
    scanner.reset();
    expect(await check).toBe(`content of ${coins[0].txid}:0 is unknown: scan-failed`);
    await turn();
    expect(read).toHaveLength(COIN_CHECKS_AT_ONCE);
  });

  it('coins that never answer give their places back at the time limit', async () => {
    const good = `${'f'.repeat(64)}:0`;
    globalThis.fetch = ((input: string, init: RequestInit) => (input.includes(good)
      ? Promise.resolve(cleanAnswer(input))
      : new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); }))) as unknown as typeof fetch;
    const hung = coins.slice(0, COIN_CHECKS_AT_ONCE).map((c) => classifyOutpoint(`${c.txid}:0`, { ...urls, timeoutMs: 30 }).then(() => 'answered', (e: Error) => e.message));
    expect((await classifyOutpoint(good, urls)).clean).toBe(true);
    expect(await Promise.all(hung)).toEqual(new Array(COIN_CHECKS_AT_ONCE).fill('no complete answer within 30 ms'));
  });
});

describe('an index that is silent', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(async () => {
    // Requests still open hold places every test shares; they end at their limit.
    await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  const MANY = Array.from({ length: 200 }, (_, vout) => ({ txid: 'e'.repeat(64), vout, value: 10_000 }));
  const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: SCAN_WITHOUT_PALINDROMES };
  const CLEAN = cleanOutputFixture();
  /** The indexes: `answers` says which output they know something about, the others never get an answer. */
  function indexes(answers: (vout: number) => 'clean' | 'slow' | 'refused' | 'silent') {
    const asked = new Set<number>();
    globalThis.fetch = ((input: string, init: RequestInit) => {
      if (input.includes('/utxo')) return Promise.resolve(new Response(JSON.stringify(MANY)));
      if (!input.includes('/output/')) return Promise.resolve(new Response(JSON.stringify({ cat_numbers: [] })));
      const vout = Number(input.split(':').pop());
      asked.add(vout);
      const answer = answers(vout);
      if (answer === 'refused') return Promise.resolve(new Response('busy', { status: 503 }));
      if (answer !== 'silent') return new Promise((r) => setTimeout(r, answer === 'slow' ? 9_000 : 0)).then(() => new Response(JSON.stringify(input.startsWith(urls.ordApiUrl) ? CLEAN.ord : CLEAN.cat21Ord)));
      return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
    }) as unknown as typeof fetch;
    return asked;
  }
  /** What `work` answers, and after how many milliseconds. */
  async function timed<T>(work: Promise<T>): Promise<{ answer: T; ms: number }> {
    const from = Date.now();
    let ms: number | null = null;
    const answer = work.then((value) => { ms = Date.now() - from; return value; });
    for (let waited = 0; ms === null && waited < 30 * 60_000; waited += 1_000) await jest.advanceTimersByTimeAsync(1_000);
    if (ms === null) throw new Error('no answer within half an hour');
    return { answer: await answer, ms };
  }
  const scanner = () => new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' });
  const ONCE = READ_TIMEOUT_MS + LAST_TRY_MS;

  it('selectFunding: no coin of 200 is clean after one wait and one last try', async () => {
    const asked = indexes(() => 'silent');
    const { answer, ms } = await timed(selectFunding(MANY, 2_000, scanner()));
    expect([answer.status, new Set(answer.candidates.map((c) => c.bucket))]).toEqual(['expert-required', new Set(['failed'])]);
    expect({ ms, asked: asked.size }).toEqual({ ms: ONCE, asked: 2 * COIN_CHECKS_AT_ONCE });
  });

  it('scanActionInputs: each of 200 is told as failed', async () => {
    indexes(() => 'silent');
    const { answer, ms } = await timed(scanActionInputs(scanner(), MANY.map(({ txid, vout }) => ({ role: 'sat-source' as const, txid, vout, offset: 0 }))));
    expect([answer.length, new Set(answer), ms]).toEqual([MANY.length, new Set(['failed']), ONCE]);
  });

  it('makeWatchOnlyProbe: nothing is spendable', async () => {
    indexes(() => 'silent');
    const probe = makeWatchOnlyProbe({ ...urls, esploraApiUrl: 'https://esplora.test' });
    const { answer, ms } = await timed(probe('bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080').catch((e: Error) => e.message));
    expect({ answer, ms }).toEqual({ answer: { funded: false, fundedSats: 0, hasCat: false }, ms: ONCE });
  });

  it('autoScan: the coins it did not ask about stay unscanned, and the next call takes them up', async () => {
    let isBack = false;
    const asked = indexes(() => (isBack ? 'clean' : 'silent'));
    const page = scanner();
    page.autoScan(MANY);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect([asked.size, page.getState(`${MANY[0].txid}:0`).kind, page.getState(`${MANY[199].txid}:199`).kind]).toEqual([2 * BACKGROUND_CHECKS_AT_ONCE, 'scan-failed', 'not-scanned']);
    isBack = true;
    page.autoScan(MANY);
    await jest.advanceTimersByTimeAsync(1_000);
    expect([asked.size, page.getState(`${MANY[199].txid}:199`).kind]).toEqual([MANY.length, 'scanned-clean']);
  });

  it('the first five hang and the others are answered slowly: every other coin is checked', async () => {
    const asked = indexes((vout) => (vout < COIN_CHECKS_AT_ONCE ? 'silent' : 'slow'));
    const { answer } = await timed(selectFunding(MANY, 2_000, scanner()));
    expect([answer.status, answer.candidates.filter((c) => c.bucket === 'failed').map((c) => c.vout), asked.size]).toEqual(['auto', [0, 1, 2, 3, 4], MANY.length]);
  });

  it('a refusal is an answer: every coin is asked about', async () => {
    const asked = indexes(() => 'refused');
    const { answer } = await timed(selectFunding(MANY, 2_000, scanner()));
    expect([answer.status, asked.size]).toEqual(['expert-required', MANY.length]);
  });

  it('the next call asks again', async () => {
    let isBack = false;
    indexes(() => (isBack ? 'clean' : 'silent'));
    const scan = scanner();
    await timed(selectFunding(MANY, 2_000, scan));
    // The last requests of the first call are still open; they end at their own limit.
    await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    isBack = true;
    expect((await timed(selectFunding(MANY, 2_000, scan))).answer.status).toBe('auto');
  });

  it('selectFunding: a scan answer that cannot be read is told as failed, and the others count', async () => {
    const broken = { classify: async (outpoint: string) => (outpoint.endsWith(':0') ? undefined as unknown as 'clean' : 'clean' as const) };
    const { candidates } = await selectFunding(MANY.slice(0, 2), 2_000, broken);
    expect(candidates.map((c) => c.bucket)).toEqual(['failed', 'clean']);
  });

  it('checkCoins: answers and failures in the order of the list, also of a check that throws at once', async () => {
    const boom = new Error('boom');
    const answers = checkCoins([1, 2, 3], (n) => { if (n === 2) throw boom; return Promise.resolve(n * 10); });
    expect(await answers).toEqual([{ status: 'fulfilled', value: 10 }, { status: 'rejected', reason: boom }, { status: 'fulfilled', value: 30 }]);
    expect(await checkCoins([], () => Promise.reject(new NoAnswerError('never asked')))).toEqual([]);
  });
});
