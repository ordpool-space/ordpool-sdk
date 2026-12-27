/**
 * @test-kind unit
 * Real:   drain, runInSlices, palindromeSatSteps, rareSatSteps,
 *         classifyUtxoContent, UtxoContentScanner
 * Faked:  the clock (each reading is 1 ms later), `scheduler.yield`, and
 *         fetch (two ord answers in ord's `/output` shape)
 * Proves: a sliced search finds what the search in one go finds; it hands the
 *         thread back within SLICE_MS, inside a single wide range too, by
 *         `scheduler.yield` or a message and never by a timer; a stopped check
 *         rejects and is never clean; and while the check runs the coin is
 *         `scanning`, not clean
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { BACKGROUND_CHECKS_AT_ONCE } from '../cat21-core/slots.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { Network } from '../network.js';
import { assertAddressOnScanNetwork, ContentScanSetting, rarePalindromesOn } from './content-scan-setting.js';
import { palindromeSatSteps } from './sat-palindrome.js';
import { firstSatOfBlock, rareSatSteps } from './sat-rarity.helper.js';
import { drain, runInSlices, SLICE_MS, Steps } from './time-slices.js';
import { classifyUtxoContent } from './utxo-content.classify.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';

const REGTEST_ADDRESS = 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la';
/** Common sats only: 300 ranges, so the check pauses several times. */
const RANGES = Array.from({ length: 300 }, (_, i) => [5_000_000_001 + 2 * i, 5_000_000_002 + 2 * i] as [number, number]);
const ORD = { value: 300, inscriptions: [], runes: {}, sat_ranges: RANGES, address: REGTEST_ADDRESS };
const CAT21_ORD = { value: 300, cats: [], runes: null, sat_ranges: RANGES, address: REGTEST_ADDRESS };

const host = globalThis as { scheduler?: { yield?: () => Promise<void> } };
const realScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');

/** Replaces `scheduler.yield`; undefined takes it away. */
function hostYield(fn: (() => Promise<void>) | undefined): void {
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, writable: true, value: fn && { yield: fn } });
}

function* countTo(n: number): Steps<number> {
  for (let i = 0; i < n; i++) yield;
  return n;
}

beforeEach(() => {
  let now = 0;
  jest.spyOn(performance, 'now').mockImplementation(() => ++now);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (realScheduler) Object.defineProperty(globalThis, 'scheduler', realScheduler);
  else delete host.scheduler;
});

describe('runInSlices', () => {
  it('hands back every SLICE_MS and resolves with the finished result', async () => {
    const yielded = jest.fn(async () => {});
    hostYield(yielded);
    await expect(runInSlices(countTo(10 * SLICE_MS))).resolves.toBe(10 * SLICE_MS);
    // One clock reading per step and one per new slice, 1 ms each.
    expect(yielded).toHaveBeenCalledTimes(10);
  });

  it('without scheduler.yield it hands back by a message, not by a timer a background tab slows down', async () => {
    hostYield(undefined);
    const Real = globalThis.MessageChannel;
    const channel = jest.spyOn(globalThis, 'MessageChannel').mockImplementation(() => new Real());
    const timer = jest.spyOn(globalThis, 'setTimeout');
    await expect(runInSlices(countTo(10 * SLICE_MS))).resolves.toBe(10 * SLICE_MS);
    expect(channel).toHaveBeenCalledTimes(10);
    expect(timer).toHaveBeenCalledTimes(0);
  });

  it('stopped between two slices: rejects with the reason and does no further step', async () => {
    const stop = new AbortController();
    hostYield(async () => { stop.abort(new Error('a newer scan')); });
    let steps = 0;
    function* counted(): Steps<string> {
      while (steps < 1_000) { steps++; yield; }
      return 'finished';
    }
    await expect(runInSlices(counted(), stop.signal)).rejects.toThrow('a newer scan');
    expect(steps).toBe(SLICE_MS);
  });

  it('already stopped: rejects before the first step', async () => {
    await expect(runInSlices(countTo(0), AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped');
  });
});

describe('a host whose AbortSignal has no throwIfAborted (jsdom)', () => {
  const withoutMethod = (signal: AbortSignal): AbortSignal => {
    Object.defineProperty(signal, 'throwIfAborted', { value: undefined });
    return signal;
  };

  it('a search that is not stopped finishes', async () => {
    hostYield(async () => {});
    await expect(runInSlices(countTo(3 * SLICE_MS), withoutMethod(new AbortController().signal))).resolves.toBe(3 * SLICE_MS);
  });

  it('a stopped one rejects with the reason, before the first step and between two slices', async () => {
    const stop = new AbortController();
    hostYield(async () => { stop.abort(new Error('a newer scan')); });
    await expect(runInSlices(countTo(10 * SLICE_MS), withoutMethod(stop.signal))).rejects.toThrow('a newer scan');
    await expect(runInSlices(countTo(0), withoutMethod(stop.signal))).rejects.toThrow('a newer scan');
  });
});

describe('the searches pause', () => {
  const pauses = (steps: Steps<unknown>): number => {
    let n = 0;
    while (!steps.next().done) n++;
    return n;
  };

  it('the palindrome search inside one wide range: the first block, 5 * 10^9 sats', () => {
    // 104,999 halves (1 to 10 digits) in steps of 256.
    const block0: Array<[bigint, bigint]> = [[0n, 5_000_000_000n]];
    expect(pauses(palindromeSatSteps(block0, 1_000_000))).toBe(expectedPauses(5_000_000_000, 256));
  });

  it('the block-start search inside one wide range: 1,000 blocks', () => {
    // One step for the range, one per block start, a pause every 64.
    expect(pauses(rareSatSteps([[0n, firstSatOfBlock(1_000)]], 10_000))).toBe(Math.floor(1_001 / 64));
  });

  it('both between narrow ranges', () => {
    expect(pauses(rareSatSteps(RANGES, 1_000))).toBe(Math.floor(300 / 64));
    expect(pauses(palindromeSatSteps(RANGES, 1_000))).toBe(Math.floor(300 / 256));
  });
});

/** Pauses over all halves of the numbers below `end`, counted from the definition: one half per palindrome candidate. */
function expectedPauses(end: number, perStep: number): number {
  let halves = 0;
  for (let length = 1; length <= String(end - 1).length; length++) {
    const scale = 10 ** Math.floor(length / 2);
    const lo = length === 1 ? 0 : 10 ** (length - 1);
    const hi = Math.min(end - 1, 10 ** length - 1);
    halves += Math.floor(hi / scale) - Math.floor(lo / scale) + 1;
  }
  return Math.floor(halves / perStep);
}

describe('a coin whose check is stopped', () => {
  it('classifyUtxoContent rejects, with both indexes saying the coin is empty', async () => {
    const stop = new AbortController();
    hostYield(async () => { stop.abort(new Error('a newer scan')); });
    await expect(classifyUtxoContent(ORD, CAT21_ORD, SCAN_WITHOUT_PALINDROMES, stop.signal)).rejects.toThrow('a newer scan');
  });

  it('the same coin, not stopped, is clean: the check itself is what the rejection withholds', async () => {
    hostYield(async () => {});
    await expect(classifyUtxoContent(ORD, CAT21_ORD, SCAN_WITHOUT_PALINDROMES)).resolves.toMatchObject({ clean: true, rarityChecked: true });
  });

  it('sliced and in one go find the same rare sats on one coin', async () => {
    hostYield(async () => {});
    const ranges: Array<[number, number]> = [[4_999_999_000, 5_000_001_000], [0, 2_000], [1_234_321_000, 1_234_325_000]];
    const c = await classifyUtxoContent({ ...ORD, sat_ranges: ranges }, CAT21_ORD, { network: Network.Regtest, rarePalindromes: 'on' });
    const expected = [
      ...drain(rareSatSteps(ranges, 1_000))!.map((h) => `${h.offset} ${h.sat} ${h.rarity}`),
      ...drain(palindromeSatSteps(ranges, 1_000))!.map((h) => `${h.offset} ${h.sat} ${h.kind}`),
    ].sort();
    expect(expected.length).toBeGreaterThan(2);
    expect(c.rareSats.map((r) => `${r.offset} ${r.sat} ${r.kind}`).sort()).toEqual(expected);
  });
});

describe('the scanner while a check runs', () => {
  const OUTPOINT = `${'a'.repeat(64)}:0`;
  function scanner(): UtxoContentScanner {
    globalThis.fetch = jest.fn((input: string | URL | Request) =>
      Promise.resolve(new Response(JSON.stringify(String(input).startsWith('https://cat21ord.test') ? CAT21_ORD : ORD), { status: 200 })),
    ) as unknown as typeof fetch;
    return new UtxoContentScanner({
      mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: SCAN_WITHOUT_PALINDROMES,
    });
  }
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('is `scanning` at every pause and clean only after the last one', async () => {
    const s = scanner();
    const atPause: string[] = [];
    hostYield(async () => { atPause.push(s.getState(OUTPOINT).kind); });
    await expect(s.classify(OUTPOINT)).resolves.toEqual({ verdict: 'clean' });
    expect(atPause).toEqual(['scanning']);
    expect(s.getState(OUTPOINT)).toEqual({ kind: 'scanned-clean' });
  });

  it('reset() stops it: the caller is refused, and the stopped scan writes no state', async () => {
    const s = scanner();
    hostYield(async () => { s.reset(); });
    await expect(s.classify(OUTPOINT)).rejects.toThrow(`content of ${OUTPOINT} is unknown: scan-failed`);
    expect(s.getState(OUTPOINT)).toEqual({ kind: 'not-scanned' });
  });

  it('reset() ends the auto-scan queue: the coins still waiting are not read', async () => {
    const s = scanner();
    hostYield(async () => { s.reset(); });
    const utxos = Array.from({ length: 40 }, (_, vout) => ({ txid: 'b'.repeat(64), vout, value: 10_000 }));
    s.autoScan(utxos);
    await s.classify(OUTPOINT).catch(() => undefined);
    await new Promise((resolve) => { setImmediate(resolve); });
    // Read before the reset: the coin a caller waits for, and the ones the background scan had begun.
    const read = (globalThis.fetch as unknown as jest.Mock).mock.calls.map(([url]) => String(url).split('/output/')[1]);
    const begun = utxos.slice(0, BACKGROUND_CHECKS_AT_ONCE).map((u) => `${u.txid}:${u.vout}`);
    expect(read.sort()).toEqual([OUTPOINT, ...begun].flatMap((o) => [o, o]).sort());
  });
});
