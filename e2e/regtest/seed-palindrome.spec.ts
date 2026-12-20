/**
 * The palindrome fixture, proven against live ord and cat21-ord.
 *
 * `seedPalindromeCoin` seeds a coin whose sats include a few-digit palindrome
 * and no block start. With the rare-palindrome check on, the scan names that
 * sat; with it off, the same coin is plain bitcoin. Consumers (cubes,
 * cat21-wallet, cat21-indexer) build their 'on' lanes on this helper.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';

import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Network } from '../../src/network';
import {
  ORD_STOCK_URL,
  ORD_URL,
  SeededPalindromeCoin,
  getStockOrdOutput,
  isFewDigitPalindrome,
  rpc,
  seedPalindromeCoin,
  waitForOrdStockReady,
  waitForOrdSync,
  MEMPOOL_API_URL,
} from './regtest-helpers';

const scanner = (rarePalindromes: 'on' | 'off') => new UtxoContentScanner({
  mempoolApiUrl: MEMPOOL_API_URL, cat21ApiUrl: '', ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL,
  contentScan: { network: Network.Regtest, rarePalindromes },
});

let coin: SeededPalindromeCoin;

beforeAll(async () => {
  await waitForOrdStockReady();
  const address = rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();
  coin = await seedPalindromeCoin({ address, valueSats: 300_000 });
  // The seed waits for stock ord; the scan reads cat21-ord too.
  await waitForOrdSync(Number(rpc('getblockcount').trim()));
});

describe('isFewDigitPalindrome', () => {
  it.each([[7, true], [121, true], [1221, true], [12321, true], [123321, true], [1234321, false], [10, false], [5_000_000_005, true]] as const)('%i: %s', (sat, expected) => {
    expect(isFewDigitPalindrome(sat)).toBe(expected);
  });
});

describe('seedPalindromeCoin', () => {
  it('seeds a coin of the asked value whose sats hold a few-digit palindrome', () => {
    expect({ value: coin.value, vout: coin.vout, palindrome: isFewDigitPalindrome(coin.sat) }).toEqual({ value: 300_000, vout: 1, palindrome: true });
  });

  it('with the check on, the scan names that sat as a palindrome', async () => {
    const answer = await scanner('on').classify(`${coin.txid}:${coin.vout}`);
    if (typeof answer !== 'object' || answer.verdict !== 'has-assets') throw new Error(`expected has-assets, got ${JSON.stringify(answer)}`);
    // A sat can be more than one form: on an early block its number is also a
    // paliblock. The seed's sat must be named in one of the few-digit forms.
    const kinds = (answer.assets?.rareSats ?? []).filter((r) => r.sat === String(coin.sat)).map((r) => r.kind);
    expect(kinds.filter((k) => /^palindrome-(1d|2d|3d)$/.test(k))).toHaveLength(1);
  });

  it('a second seed spends the next coinbase and also starts its coin on a palindrome', async () => {
    // Each seed spends the oldest unspent coinbase, so this one comes from a
    // later block than the first: the seed holds on two different coinbases,
    // whichever blocks earlier specs left over.
    const second = await seedPalindromeCoin({ address: rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim(), valueSats: 300_000 });
    await waitForOrdSync(Number(rpc('getblockcount').trim()));
    const firstSatOf = async (c: SeededPalindromeCoin) => (await getStockOrdOutput(`${c.txid}:${c.vout}`)).sat_ranges[0][0];
    expect({
      laterBlock: second.coinbaseHeight > coin.coinbaseHeight,
      palindromes: [isFewDigitPalindrome(coin.sat), isFewDigitPalindrome(second.sat)],
      startsOnIt: [await firstSatOf(coin) === coin.sat, await firstSatOf(second) === second.sat],
    }).toEqual({ laterBlock: true, palindromes: [true, true], startsOnIt: [true, true] });
  });

  it('with the check off, the same coin is plain bitcoin', async () => {
    await expect(scanner('off').classify(`${coin.txid}:${coin.vout}`)).resolves.toEqual({ verdict: 'clean' });
  });
});
