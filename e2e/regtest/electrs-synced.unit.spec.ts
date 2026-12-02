/**
 * @test-kind unit
 * Real:   waitForElectrsBlock
 * Faked:  electrs, as a FetchLike answering by URL in the order ordpool-electrs
 *         Indexer::update serves them (header first, then the block's transactions)
 * Proves: the wait returns only once the block's txids answer 200, not when the
 *         height alone stands; a timeout names what was missing last
 */
import { FetchLike, waitForElectrsBlock } from './electrs-synced';

const URL_BASE = 'http://electrs.test';
const HASH = 'ab'.repeat(32);

/** electrs reporting `height`, and 404 on the block's txids for the first `txids404` asks. */
function electrs(height: number, txids404: number): { fetchFn: FetchLike; asked: string[] } {
  const asked: string[] = [];
  let txidAsks = 0;
  const fetchFn: FetchLike = async (url) => {
    asked.push(url.slice(URL_BASE.length));
    if (url === `${URL_BASE}/blocks/tip/height`) {
      return { ok: true, status: 200, text: async () => String(height) };
    }
    if (url === `${URL_BASE}/block/${HASH}/txids`) {
      txidAsks += 1;
      return txidAsks <= txids404
        ? { ok: false, status: 404, text: async () => 'Block not found' }
        : { ok: true, status: 200, text: async () => '[]' };
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchFn, asked };
}

describe('waitForElectrsBlock', () => {
  it('height reached but the block not written yet: keeps polling until its txids answer', async () => {
    const { fetchFn, asked } = electrs(105, 2);
    await waitForElectrsBlock({ electrsUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 5_000, pollMs: 1, fetchFn });
    expect(asked).toEqual([
      '/blocks/tip/height', `/block/${HASH}/txids`,
      '/blocks/tip/height', `/block/${HASH}/txids`,
      '/blocks/tip/height', `/block/${HASH}/txids`,
    ]);
  });

  it('a lower height does not ask for the block at all', async () => {
    const { fetchFn, asked } = electrs(104, 0);
    const err = await waitForElectrsBlock({
      electrsUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 0, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect([err, asked]).toEqual([
      `electrs didn't serve block 105 (${HASH}) within 0ms; last: tip height 104`,
      ['/blocks/tip/height'],
    ]);
  });

  it('a timeout while the block still answers 404 says so', async () => {
    const { fetchFn } = electrs(105, Number.POSITIVE_INFINITY);
    const err = await waitForElectrsBlock({
      electrsUrl: URL_BASE, height: 105, blockHash: HASH, timeoutMs: 20, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe(`electrs didn't serve block 105 (${HASH}) within 20ms; last: GET /block/${HASH}/txids -> HTTP 404`);
  });

  it('electrs refusing connections is waited out and named on timeout', async () => {
    const fetchFn: FetchLike = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:3002'); };
    const err = await waitForElectrsBlock({
      electrsUrl: URL_BASE, height: 1, blockHash: HASH, timeoutMs: 0, pollMs: 1, fetchFn,
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe(`electrs didn't serve block 1 (${HASH}) within 0ms; last: connect ECONNREFUSED 127.0.0.1:3002`);
  });
});
