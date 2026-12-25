/**
 * @test-kind unit
 * Real:   waitForEsploraBlock
 * Faked:  esplora, as a FetchLike answering by URL in the order ordpool-electrs
 *         Indexer::update serves them (header first, then the block's transactions,
 *         then the history), in the shapes of the Esplora API
 * Proves: the wait returns only once the block's coinbase is in the history of its
 *         address, not when the height or the transactions alone stand; a timeout names what was missing last; the compiled
 *         ordpool-sdk/e2e barrel exports it with explicit parameters
 */
import * as path from 'node:path';

import { FetchLike, waitForEsploraBlock } from './esplora-synced';

const URL_BASE = 'http://electrs.test';
const HASH = 'ab'.repeat(32);

const COINBASE = 'cb'.repeat(32);
const MINER = 'bcrt1qminer';
const HISTORY = `/address/${MINER}/txs/chain`;
/** What a pass asks for once the height and the block's transactions are there. */
const THEN_HISTORY = [`/tx/${COINBASE}`, HISTORY];

/** esplora reporting `height`, 404 on the block's txids for the first `txids404` asks, and a history without the block for the first `behind`. */
function esplora(height: number, txids404: number, behind = 0): { fetchFn: FetchLike; asked: string[] } {
  const asked: string[] = [];
  let txidAsks = 0;
  let historyAsks = 0;
  const fetchFn: FetchLike = async (url) => {
    asked.push(url.slice(URL_BASE.length));
    if (url === `${URL_BASE}/blocks/tip/height`) {
      return { ok: true, status: 200, text: async () => String(height) };
    }
    if (url === `${URL_BASE}/block/${HASH}/txids`) {
      txidAsks += 1;
      return txidAsks <= txids404
        ? { ok: false, status: 404, text: async () => 'Block not found' }
        : { ok: true, status: 200, text: async () => JSON.stringify([COINBASE, 'dd'.repeat(32)]) };
    }
    if (url === `${URL_BASE}/tx/${COINBASE}`) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ txid: COINBASE, vout: [{ scriptpubkey_address: MINER }, {}] }) };
    }
    if (url === `${URL_BASE}${HISTORY}`) {
      historyAsks += 1;
      return { ok: true, status: 200, text: async () => JSON.stringify([...(historyAsks <= behind ? [] : [{ txid: COINBASE }]), { txid: 'ee'.repeat(32) }]) };
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchFn, asked };
}

describe('waitForEsploraBlock', () => {
  it('height reached but the block not written yet: keeps polling until its txids answer', async () => {
    const { fetchFn, asked } = esplora(105, 2);
    await waitForEsploraBlock({ esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 5_000, pollMs: 1, fetchFn });
    expect(asked).toEqual([
      '/blocks/tip/height', `/block/${HASH}/txids`,
      '/blocks/tip/height', `/block/${HASH}/txids`,
      '/blocks/tip/height', `/block/${HASH}/txids`, ...THEN_HISTORY,
    ]);
  });

  it('transactions written but the history not yet: keeps polling, so no spender in the block is read as unconfirmed', async () => {
    const { fetchFn, asked } = esplora(105, 0, 2);
    await waitForEsploraBlock({ esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 5_000, pollMs: 1, fetchFn });
    expect(asked.filter((a) => a === HISTORY).length).toBe(3);
  });

  it('a timeout while the history is behind names it', async () => {
    const { fetchFn } = esplora(105, 0, Number.POSITIVE_INFINITY);
    const err = await waitForEsploraBlock({
      esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 20, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe(`the Esplora server didn't serve block 105 (${HASH}) within 20ms; last: coinbase ${COINBASE} not in the history of ${MINER} yet`);
  });

  it('a lower height does not ask for the block at all', async () => {
    const { fetchFn, asked } = esplora(104, 0);
    const err = await waitForEsploraBlock({
      esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 0, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect([err, asked]).toEqual([
      `the Esplora server didn't serve block 105 (${HASH}) within 0ms; last: tip height 104`,
      ['/blocks/tip/height'],
    ]);
  });

  it('a timeout while the block still answers 404 says so', async () => {
    const { fetchFn } = esplora(105, Number.POSITIVE_INFINITY);
    const err = await waitForEsploraBlock({
      esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 20, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe(`the Esplora server didn't serve block 105 (${HASH}) within 20ms; last: GET /block/${HASH}/txids -> HTTP 404`);
  });

  it('esplora refusing connections is waited out and named on timeout', async () => {
    const fetchFn: FetchLike = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:3002'); };
    const err = await waitForEsploraBlock({
      esploraUrl: URL_BASE, height: 1, blockHash: HASH, timeoutMs: 0, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe(`the Esplora server didn't serve block 1 (${HASH}) within 0ms; last: connect ECONNREFUSED 127.0.0.1:3002`);
  });
});

describe('waitForEsploraBlock: a tip answer that is not a height', () => {
  /** esplora whose tip endpoint answers `tip`, while the block's txids already answer 200. */
  const tipAnswer = (tip: { ok: boolean; status: number; body: string }): { fetchFn: FetchLike; asked: string[] } => {
    const asked: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      asked.push(url.slice(URL_BASE.length));
      return url.endsWith('/blocks/tip/height')
        ? { ok: tip.ok, status: tip.status, text: async () => tip.body }
        : { ok: true, status: 200, text: async () => '[]' };
    };
    return { fetchFn, asked };
  };

  it.each([
    ['HTTP 500 with an error body', { ok: false, status: 500, body: 'Internal Server Error' }, 'GET /blocks/tip/height -> HTTP 500'],
    ['HTTP 404', { ok: false, status: 404, body: 'Not Found' }, 'GET /blocks/tip/height -> HTTP 404'],
    ['200 with a body that is no number', { ok: true, status: 200, body: 'starting' }, 'tip height starting'],
    ['200 with an empty body', { ok: true, status: 200, body: '' }, 'tip height '],
  ])('%s keeps waiting, never asks for the block, and the timeout names the tip', async (_name, tip, last) => {
    const { fetchFn, asked } = tipAnswer(tip);
    const err = await waitForEsploraBlock({
      esploraUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 20, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect([err, [...new Set(asked)]]).toEqual([
      `the Esplora server didn't serve block 105 (${HASH}) within 20ms; last: ${last}`,
      ['/blocks/tip/height'],
    ]);
  });
});

describe('waitForEsploraBlock through the ordpool-sdk/e2e barrel', () => {
  it('is exported compiled and runs with the caller\'s own esplora URL', async () => {
    // The compiled barrel is what a consumer imports (cat21-wallet's chain harness).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const barrel = require(path.resolve(__dirname, '../../dist-e2e/index.js')) as { waitForEsploraBlock: typeof waitForEsploraBlock };
    const { fetchFn, asked } = esplora(105, 1);
    const target = { esploraUrl: URL_BASE, height: 105, blockHash: HASH, pollMs: 1, fetchFn };
    const err = await barrel.waitForEsploraBlock({ ...target, timeoutMs: 0 }).then(() => null, (e: Error) => e.message);
    await barrel.waitForEsploraBlock({ ...target, timeoutMs: 5_000 });
    expect([err, asked]).toEqual([
      `the Esplora server didn't serve block 105 (${HASH}) within 0ms; last: GET /block/${HASH}/txids -> HTTP 404`,
      ['/blocks/tip/height', `/block/${HASH}/txids`, '/blocks/tip/height', `/block/${HASH}/txids`, ...THEN_HISTORY],
    ]);
  });
});
