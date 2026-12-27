/**
 * @test-kind unit
 * Real:   readActionInputs, UtxoContentScanner's coin read
 * Faked:  the scan, which names an inscription on every coin; `fetch`, which keeps a request open or refuses it; the clock;
 *         the answer of the coins that are read
 * Proves: with an index that falls silent after the scan, the coins of a batch are waited for once and one last
 *         time, however many there are, and each of them is told as unchecked; one
 *         coin that hangs does not keep the others from being read, and a refusal is an answer
 */
import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

import { inscriptionOffFirstSat } from '../cat21-core/cat-utxo-content.fixtures.js';
import { READ_TIMEOUT_MS } from '../cat21-core/request-limit.js';
import { LAST_TRY_MS } from '../cat21-core/slots.js';
import { UtxoContentScanner } from '../cat21-mint/utxo-content-scanner.service.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { readActionInputs } from './inscribe-asset-consent.js';

const originalFetch = globalThis.fetch;
beforeEach(() => { jest.useFakeTimers(); });
afterEach(async () => {
  await jest.advanceTimersByTimeAsync(2 * READ_TIMEOUT_MS);
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

const COINS = Array.from({ length: 6 }, (_, vout) => ({ role: 'satpoint' as const, txid: 'e'.repeat(64), vout, offset: 0 }));
const assets = (outpoint: string) => ({ inscriptionIds: [`${Number(outpoint.split(':')[1]).toString(16).padStart(64, '0')}i0`], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false });

/** Six coins read after such a scan: what each is told as, the coins ord was asked about, and the seconds it took. */
async function read(answer: (vout: number) => 'silent' | 'refused' | 'placed') {
  const asked: number[] = [];
  globalThis.fetch = ((input: string, init: RequestInit) => {
    const vout = Number(input.split(':').pop());
    if (input.startsWith('https://ord.test/output/')) asked.push(vout);
    if (answer(vout) === 'refused') return Promise.resolve(new Response('busy', { status: 503 }));
    return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
  }) as unknown as typeof fetch;
  const indexes = new UtxoContentScanner({ ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', mempoolApiUrl: 'https://esplora.test', cat21ApiUrl: '', contentScan: SCAN_WITHOUT_PALINDROMES });
  const placed = inscriptionOffFirstSat((o) => assets(o).inscriptionIds[0]);
  const from = Date.now();
  let seconds: number | null = null;
  const work = readActionInputs(
    { classify: async (o) => ({ verdict: 'has-assets', assets: assets(o) }) },
    { inspectCatUtxo: (o) => (answer(Number(o.split(':')[1])) === 'placed' ? placed : indexes).inspectCatUtxo(o) },
    COINS,
  ).finally(() => { seconds = (Date.now() - from) / 1_000; });
  for (let waited = 0; seconds === null && waited < 30 * 60; waited++) await jest.advanceTimersByTimeAsync(1_000);
  return { unchecked: (await work).leavings.map((l) => l.unchecked), asked, seconds };
}

it('a silent index is waited for once: every coin of the batch is told as unchecked', async () => {
  expect(await read(() => 'silent')).toEqual({ unchecked: COINS.map(() => true), asked: [0, 1], seconds: (READ_TIMEOUT_MS + LAST_TRY_MS) / 1_000 });
});

it('one coin that hangs does not keep the others from being read', async () => {
  expect(await read((vout) => (vout === 0 ? 'silent' : 'placed'))).toEqual({ unchecked: [true, false, false, false, false, false], asked: [0], seconds: READ_TIMEOUT_MS / 1_000 });
});

it('a refusal is an answer: every coin is asked about', async () => {
  expect((await read(() => 'refused')).asked).toEqual([0, 1, 2, 3, 4, 5]);
});
