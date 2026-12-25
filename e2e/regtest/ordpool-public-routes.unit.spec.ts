/**
 * @test-kind unit
 * Real:   ordpoolPublicQuery
 * Faked:  nothing
 * Proves: a query reaches esplora as the ordpool backend passes it on (the answers below are those of its own
 *         publicQuery and electrsQuery at ORDPOOL_PUBLIC_ROUTES_COMMIT): known parameters stay byte for byte,
 *         unknown, repeated and malformed ones are dropped, a paged history is refused with 501, more than 50
 *         outspends with 400
 */
import { describe, expect, it } from '@jest/globals';
import { ordpoolPublicQuery } from './ordpool-public-routes';

const TXID = 'aa'.repeat(32);
const TXS = '/address/bc1qx/txs';
const PAGING = { status: 501, body: 'paging needs the rbitcoin upstream' };
const txids = (n: number) => Array(n).fill(TXID).join(',');

describe('ordpoolPublicQuery', () => {
  it.each([
    ['no query', `/tx/${TXID}`],
    ['the history cursor', `${TXS}?after_txid=${TXID}`],
    ['a fee limit', '/txs/test?maxfeerate=0'],
    ['50 outspends', `/txs/outspends?txids=${txids(50)}`],
  ])('passes %s on as it is', (_, url) => {
    expect(ordpoolPublicQuery(url)).toEqual({ url });
  });

  it.each([
    ['an unknown parameter', `${TXS}?max_txs=500`, TXS],
    ['an unknown one written in escapes', `${TXS}?max%5Ftxs=500&after_txid=${TXID}`, `${TXS}?after_txid=${TXID}`],
    ['the cursor on /txs/chain, where it belongs in the path', `${TXS}/chain?after_txid=${TXID}`, `${TXS}/chain`],
    ['a malformed limit', `${TXS}?limit=1.5`, TXS],
    ['a limit given twice', `${TXS}?limit=10&limit=20`, TXS],
    ['an order in capitals', `${TXS}?order=ASC`, TXS],
    ['an offset of ten digits', `${TXS}?offset=1234567890`, TXS],
    ['the full length of a summary, which esplora answers anyway', `${TXS}/summary?limit=5000`, `${TXS}/summary`],
    ['a length above it', `${TXS}/summary/${TXID}?limit=9999`, `${TXS}/summary/${TXID}`],
  ])('drops %s', (_, asked, url) => {
    expect(ordpoolPublicQuery(asked)).toEqual({ url });
  });

  it.each([
    ['a limit', `${TXS}?limit=25`],
    ['an order', `${TXS}/chain?order=asc`],
    ['an offset beside a cursor', `${TXS}?after_txid=${TXID}&offset=50`],
    ['a shorter summary', `${TXS}/summary?limit=4999`],
  ])('refuses a history paged by %s', (_, url) => {
    expect(ordpoolPublicQuery(url)).toEqual(PAGING);
  });

  it('refuses more than 50 outspends at once', () => {
    expect(ordpoolPublicQuery(`/txs/outspends?txids=${txids(51)}`)).toEqual({ status: 400, body: 'at most 50 txids' });
  });
});
