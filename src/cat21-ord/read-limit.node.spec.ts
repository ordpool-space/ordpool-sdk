/**
 * @test-kind unit
 * Real:   every reader of a coin: classifyOutpoint, inspectCatUtxoViaOrd, getCatsAtOutput over cat21OrdFetchReader,
 *         catsAtAddress, makeWatchOnlyProbe, fetchJsonAsync, fetchText
 * Faked:  the clock, and fetch: the servers in captured shapes, each answer after a set time, ended by its signal
 * Proves: a server that stops answering, before or in the middle of its answer, fails the read after the limit of
 *         one request; a coin that takes many requests is read to the end, however long all of them take together
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { firstValueFrom } from 'rxjs';

import { READ_TIMEOUT_MS } from '../cat21-core/request-limit.js';
import { fetchJsonAsync, fetchText } from '../cat21-mint/http-fetch.helper.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { catsAtAddress } from '../wallet/xpub/cats-at-address.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { makeWatchOnlyProbe } from '../wallet/xpub/make-watch-only-probe.js';
import { cat21OrdFetchReader, getCatsAtOutput } from './cats-at-output.js';
import { INSCRIPTION_READS_AT_ONCE, inspectCatUtxoViaOrd } from './inspect-cat-utxo.js';

const TXID = 'a'.repeat(64);
const OUTPOINT = `${TXID}:0`;
const HOSTS = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', esploraApiUrl: 'https://esplora.test/api' };
const OPTIONS = { ...HOSTS, contentScan: SCAN_WITHOUT_PALINDROMES };
const IDS = Array.from({ length: INSCRIPTION_READS_AT_ONCE * 5 }, (_, i) => `${(i + 1).toString(16).padStart(64, '0')}i0`);
const NEVER = Infinity;

/** Waits `ms`, or rejects with the signal's reason, as fetch and its body do. */
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (ms !== NEVER) setTimeout(resolve, ms);
  signal.addEventListener('abort', () => reject(signal.reason));
});

/** Every server; `head` and `body` say how long a URL takes to start and to finish its answer. */
function serve(time: (url: string) => { head?: number; body?: number }) {
  const { ord, cat21Ord } = cleanOutputFixture();
  const answer = (url: string): unknown => {
    if (url.includes('/outspend/')) return { spent: false };
    if (url.includes('/address/')) return url.startsWith(HOSTS.esploraApiUrl) ? [] : { cat_numbers: [] };
    if (url.includes('/output/')) return url.startsWith(HOSTS.cat21OrdApiUrl) ? cat21Ord : { ...ord, inscriptions: IDS };
    return { satpoint: `${OUTPOINT}:0`, sat: null, number: 1 };
  };
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const signal = init?.signal as AbortSignal;
    const { head = 1, body = 1 } = time(url);
    await wait(head, signal);
    const json = async () => { await wait(body, signal); return answer(url); };
    return { ok: true, status: 200, json, text: async () => JSON.stringify(await json()) } as Response;
  });
}

const settled = (read: Promise<unknown>) => {
  const state: { outcome: 'open' | 'read' | string } = { outcome: 'open' };
  read.then(() => { state.outcome = 'read'; }, (err: Error) => { state.outcome = err.message; });
  return state;
};

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

/** Each reader, with the part of the URL whose server stops. */
const READERS: Array<[string, string, () => Promise<unknown>]> = [
  ['classifyOutpoint, ord', 'ord.test/output', () => classifyOutpoint(OUTPOINT, OPTIONS)],
  ['classifyOutpoint, cat21-ord', 'cat21ord.test/output', () => classifyOutpoint(OUTPOINT, OPTIONS)],
  ['inspectCatUtxoViaOrd, one inscription', `/inscription/${IDS[20]}`, () => inspectCatUtxoViaOrd(OUTPOINT, OPTIONS)],
  ['inspectCatUtxoViaOrd, electrs', '/outspend/', () => inspectCatUtxoViaOrd(OUTPOINT, OPTIONS)],
  ['getCatsAtOutput', '/output/', () => getCatsAtOutput(cat21OrdFetchReader(HOSTS.cat21OrdApiUrl), TXID, 0)],
  ['catsAtAddress', '/address/', () => catsAtAddress('bc1pcat', HOSTS)],
  ['makeWatchOnlyProbe, electrs', '/utxo', () => makeWatchOnlyProbe(OPTIONS)('bcrt1qw5pw5evmamu6dm5qze7a8yg07wmamvzpq3huc3')],
  ['fetchJsonAsync (the scanner)', '/output/', () => fetchJsonAsync(`${HOSTS.ordApiUrl}/output/${OUTPOINT}`)],
  ['fetchText (a transaction as hex)', '/hex', () => firstValueFrom(fetchText(`${HOSTS.esploraApiUrl}/tx/${TXID}/hex`))],
];

describe.each(READERS)('%s', (_name, stops, read) => {
  it.each([['before its answer', { head: NEVER }], ['in the middle of its answer', { body: NEVER }]])('a server that stops %s fails the read at the limit', async (_when, time) => {
    serve((url) => (url.includes(stops) ? time : {}));
    const state = settled(read());
    await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
    const before = state.outcome;
    await jest.advanceTimersByTimeAsync(1000);
    expect([before, state.outcome]).toEqual(['open', `no complete answer within ${READ_TIMEOUT_MS} ms`]);
  });
});

describe('a coin that takes many requests', () => {
  it('is read to the end when every answer comes in time, although all together take longer than the limit', async () => {
    const each = READ_TIMEOUT_MS * 0.6;
    serve(() => ({ head: each }));
    const started = Date.now();
    const read = inspectCatUtxoViaOrd(OUTPOINT, OPTIONS).then((c) => ({ assets: c.assets.length, took: Date.now() - started }));
    await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS * 10);
    const { assets, took } = await read;
    expect(assets).toBe(IDS.length);
    expect(took).toBeGreaterThan(READ_TIMEOUT_MS * 3);
  });

  it('its caller sets the limit of one request', async () => {
    serve((url) => (url.includes(IDS[39]) ? { head: NEVER } : {}));
    const state = settled(inspectCatUtxoViaOrd(OUTPOINT, { ...OPTIONS, timeoutMs: 500 }));
    await jest.advanceTimersByTimeAsync(1000);
    expect(state.outcome).toBe('no complete answer within 500 ms');
  });
});

describe('the caller\'s signal', () => {
  it('ends a running read with its own reason', async () => {
    serve(() => ({ head: NEVER }));
    const stop = new AbortController();
    const state = settled(classifyOutpoint(OUTPOINT, { ...OPTIONS, signal: stop.signal }));
    await jest.advanceTimersByTimeAsync(10);
    const before = state.outcome;
    stop.abort(new Error('dialog closed'));
    await jest.advanceTimersByTimeAsync(0);
    expect([before, state.outcome]).toEqual(['open', 'dialog closed']);
  });

  it('leaves no timer and no listener behind once the answer is read', async () => {
    serve(() => ({}));
    const stop = new AbortController();
    const added = jest.spyOn(stop.signal, 'addEventListener');
    const removed = jest.spyOn(stop.signal, 'removeEventListener');
    const read = catsAtAddress('bc1pcat', { ...HOSTS, signal: stop.signal });
    await jest.advanceTimersByTimeAsync(10);
    expect([await read, jest.getTimerCount(), removed.mock.calls.length]).toEqual([[], 0, added.mock.calls.length]);
  });
});
