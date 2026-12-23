/**
 * @test-kind chain
 * Real:   seedPalindromeCoin, bitcoind, electrs, ord, cat21-ord
 * Faked:  nothing
 * Proves: five seeds in a row, each with the earliest coinbase of the one before spent, take the coinbase with the
 *         lowest height among every unspent mature one, read coin by coin
 */
import { expect, it } from '@jest/globals';
import { rpc, seedPalindromeCoin } from './regtest-helpers';

function lowestOfAll(): number {
  const unspent = JSON.parse(rpc('-rpcwallet=ordpool-e2e', 'listunspent', '100')) as Array<{ txid: string; vout: number }>;
  const heights: number[] = [];
  for (const c of unspent) {
    if (c.vout !== 0) continue;
    const tx = JSON.parse(rpc('getrawtransaction', c.txid, '1')) as { vin: Array<{ coinbase?: string }>; blockhash?: string };
    if (tx.vin[0]?.coinbase === undefined || !tx.blockhash) continue;
    heights.push((JSON.parse(rpc('getblockheader', tx.blockhash)) as { height: number }).height);
  }
  return Math.min(...heights);
}

it('takes the same coinbase as a search through every coin', async () => {
  const seen: Array<[number, number]> = [];
  for (let i = 0; i < 5; i++) {
    const expected = lowestOfAll();
    const coin = await seedPalindromeCoin({ address: rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim(), valueSats: 300_000 });
    seen.push([expected, coin.coinbaseHeight]);
  }
  process.stdout.write(`DURATION heights expected/taken: ${JSON.stringify(seen)}\n`);
  expect(seen.map(([, taken]) => taken)).toEqual(seen.map(([expected]) => expected));
  expect(new Set(seen.map(([, taken]) => taken)).size).toBe(5);

  // An earliest coinbase without a fitting palindrome: named, never replaced by another coin.
  const earliest = lowestOfAll();
  await expect(seedPalindromeCoin({ address: rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim(), valueSats: 4_999_999_000 }))
    .rejects.toThrow(`the coinbase of block ${earliest} (`);
});
