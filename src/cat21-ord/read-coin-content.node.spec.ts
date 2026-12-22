/**
 * @test-kind unit
 * Real:   readCoinContent and every reader below it, esploraFeeBumpPorts
 * Faked:  fetch, serving answers captured from both ords and electrs (`coin-answers.fixtures.ts`, `utxo-content.fixtures.ts`);
 *         ord's `/rune/<name>` body carries the fields of `RuneHtml` (ord `src/templates/rune.rs`) that are read
 * Proves: each asset comes with its offset, each rune with its id and exact balance; a coin spent by the waiting transaction is
 *         read in full, one spent by any other or in a block is not known, and neither is one an index has not caught up with;
 *         a transaction electrs does not know has no status
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { builtCoinAnswers, OUTSPEND_ANSWERS, routesForCoinAnswers, type CapturedCoinAnswers } from '../cat21-mint/coin-answers.fixtures.js';
import { notIndexedOutputFixture, rareSatOutputFixture, runeOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { esploraFeeBumpPorts } from '../fee-bump/esplora-fee-bump-ports.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { readCoinContent } from './read-coin-content.js';

const URLS = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', esploraApiUrl: 'https://esplora.test/api' };
const OPTIONS = { ...URLS, contentScan: SCAN_WITHOUT_PALINDROMES };
const OUTPOINT = `${'a'.repeat(64)}:1`;
const SPENDER = String(OUTSPEND_ANSWERS.mempool.txid);
const INSCRIPTION = `${'b'.repeat(64)}i0`;

afterEach(() => { jest.restoreAllMocks(); });

function serve(routes: Record<string, unknown>): void {
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const body = routes[String(input)];
    if (body === undefined) return new Response('not found', { status: 404 });
    return typeof body === 'string' ? new Response(body) : new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  });
}
const coin = (over: Partial<CapturedCoinAnswers> = {}) =>
  serve(routesForCoinAnswers({ ...builtCoinAnswers({ outpoint: OUTPOINT, value: 10_000, inscriptions: [{ id: INSCRIPTION, offset: 700 }] }), ...over }, URLS));
const read = (spender: string | null) => readCoinContent(OUTPOINT, spender, OPTIONS);

describe('readCoinContent', () => {
  it('an unspent coin, and one the waiting transaction spends: each asset with its offset', async () => {
    const content = { known: true, runes: [], moreRareSats: false, onSats: [{ offset: 700n, asset: { kind: 'inscription', id: INSCRIPTION, name: `Inscription ${INSCRIPTION}`, link: { kind: 'inscription', ref: INSCRIPTION } } }] };
    coin();
    expect(await read(null)).toEqual(content);
    coin({ outspend: OUTSPEND_ANSWERS.mempool });
    expect(await read(SPENDER)).toEqual(content);
  });

  it('spent by another transaction, not spent as expected, spent in a block, or without an answer: not known', async () => {
    const cases: Array<[Record<string, unknown>, string | null]> = [
      [OUTSPEND_ANSWERS.mempool, null], [OUTSPEND_ANSWERS.mempool, 'c'.repeat(64)], [OUTSPEND_ANSWERS.unspent, SPENDER], [OUTSPEND_ANSWERS.block, SPENDER], [{ spent: true }, SPENDER], [{}, null],
    ];
    for (const [outspend, spender] of cases) {
      coin({ outspend });
      expect(await read(spender)).toMatchObject({ known: false });
    }
    serve({});
    expect(await read(null)).toMatchObject({ known: false });
  });

  it('an index that has not caught up: not known', async () => {
    const { ord, cat21Ord } = notIndexedOutputFixture();
    coin({ ord: { ...ord }, cat21Ord: { ...cat21Ord } });
    expect(await read(null)).toMatchObject({ known: false, detail: expect.stringContaining('not indexed') });
  });

  it('a rare sat with its offset, one entry per sat', async () => {
    const { ord, cat21Ord } = rareSatOutputFixture();
    coin({ ord: { ...ord }, cat21Ord: { ...cat21Ord } });
    const content = await read(null);
    expect(content.known && content.onSats).toEqual([{ offset: 0n, asset: expect.objectContaining({ kind: 'rare-sat', link: { kind: 'sat', ref: String(ord.sat_ranges?.[0][0]) } }) }]);
  });

  it('a rune with its id and balance; an id ord does not give and a balance past 2^53 are null', async () => {
    const { ord, cat21Ord } = runeOutputFixture('A•RUNE');
    const answers = { ...builtCoinAnswers({ outpoint: OUTPOINT, value: 546 }), ord: { ...ord }, cat21Ord: { ...cat21Ord } };
    const runesWith = async (rune: unknown, amount?: number) => {
      const pile = { ...(ord.runes as Record<string, object>)['A•RUNE'], ...(amount === undefined ? {} : { amount }) };
      serve({ ...routesForCoinAnswers({ ...answers, ord: { ...ord, runes: { 'A•RUNE': pile } } }, URLS), [`${URLS.ordApiUrl}/rune/${encodeURIComponent('A•RUNE')}`]: rune });
      const content = await read(null);
      return content.known && content.runes.map((r) => [r.asset.id, r.id, r.amount]);
    };
    expect(await runesWith({ id: '840000:3' })).toEqual([['A•RUNE', { block: 840_000n, tx: 3n }, 100_000n]]);
    expect(await runesWith({ id: 'x' })).toEqual([['A•RUNE', null, 100_000n]]);
    expect(await runesWith({ id: '1:0' }, 2 ** 60)).toEqual([['A•RUNE', { block: 1n, tx: 0n }, null]]);
  });
});

describe('esploraFeeBumpPorts', () => {
  const api = URLS.esploraApiUrl;
  const ports = () => esploraFeeBumpPorts({ ...OPTIONS, esploraApiUrl: `${api}/` });

  it('reads status, transactions and later spends; an unknown transaction has no status', async () => {
    serve({
      [`${api}/tx/aa/status`]: { confirmed: true }, [`${api}/tx/bb/status`]: { confirmed: false }, [`${api}/tx/bb`]: { txid: 'bb' },
      // What electrs answers for a transaction it has never seen.
      [`${api}/tx/cc/status`]: { confirmed: false }, [`${api}/txs/outspends?txids=aa,bb`]: [[], []],
    });
    const p = ports();
    expect([await p.confirmation.isConfirmed('aa'), await p.confirmation.isConfirmed('bb')]).toEqual([true, false]);
    await expect(p.confirmation.isConfirmed('cc')).rejects.toThrow('404');
    expect(await p.descendants.outspends(['aa', 'bb'])).toEqual([[], []]);
    expect(await p.descendants.tx('bb')).toEqual({ txid: 'bb' });
  });

  it('stops reading a transaction that is longer than allowed', async () => {
    serve({ [`${api}/tx/aa/hex`]: 'ab'.repeat(10) });
    const limits = (maxHexLength: number) => ({ signal: new AbortController().signal, maxHexLength });
    expect(await ports().transactions.rawTransactionHex('aa', limits(20))).toBe('ab'.repeat(10));
    await expect(ports().transactions.rawTransactionHex('aa', limits(19))).rejects.toThrow('longer than 19');
  });
});
