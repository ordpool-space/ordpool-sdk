/**
 * @test-kind chain
 * Real:   every helper that hands out a coin, bitcoind, electrs, cat21-ord, stock ord
 * Faked:  nothing; fetch is listened to, its answers are passed on unchanged
 * Proves: a helper returns only after both ords have reported the tip, so a content scan right after it never
 *         meets an index that does not know the coin
 */
import { afterEach, beforeAll, beforeEach, expect, it } from '@jest/globals';

import {
  ORD_STOCK_URL, ORD_URL,
  fundCommonSats, fundUninscribed, rpc, seedCatCoin, seedInscribedCoin, seedListedCat, seedPalindromeCoin, seedRareSatCoin, seedRuneCoin,
  sendFromCleanFunderCoin, waitForOrdReady, waitForOrdStockReady,
} from './regtest-helpers';

const newAddress = () => rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();

const realFetch = globalThis.fetch;
/** The highest block each ord has reported since the test began. */
let reported: { stock: number; cat21: number };

beforeAll(async () => {
  await waitForOrdReady();
  await waitForOrdStockReady();
});

beforeEach(() => {
  reported = { stock: -1, cat21: -1 };
  globalThis.fetch = async (input, init) => {
    const res = await realFetch(input, init);
    const ord = String(input) === `${ORD_STOCK_URL}/status` ? 'stock' : String(input) === `${ORD_URL}/status` ? 'cat21' : null;
    if (ord !== null && res.ok) {
      const { height } = (await res.clone().json()) as { height?: number };
      if (typeof height === 'number') reported[ord] = Math.max(reported[ord], height);
    }
    return res;
  };
});

afterEach(() => { globalThis.fetch = realFetch; });

it.each<[string, () => Promise<unknown>]>([
  ['seedInscribedCoin', () => seedInscribedCoin({ address: newAddress(), valueSats: 10_000 })],
  ['seedInscribedCoin with inscriptionAt', () => seedInscribedCoin({ address: newAddress(), valueSats: 10_000, inscriptionAt: 1_000 })],
  ['seedRuneCoin left at ord\'s own address', () => seedRuneCoin()],
  ['seedRuneCoin', () => seedRuneCoin({ address: newAddress(), valueSats: 10_000 })],
  ['seedRareSatCoin', () => seedRareSatCoin({ address: newAddress() })],
  ['seedRareSatCoin with rareAt', () => seedRareSatCoin({ address: newAddress(), valueSats: 10_000, rareAt: 1_000 })],
  ['seedPalindromeCoin', () => seedPalindromeCoin({ address: newAddress(), valueSats: 300_000 })],
  ['seedListedCat', () => seedListedCat({ ordinalsAddress: newAddress() })],
  ['seedCatCoin', () => seedCatCoin({ ordinalsAddress: newAddress() })],
  ['seedCatCoin with catOffset', () => seedCatCoin({ ordinalsAddress: newAddress(), valueSats: 10_000, extras: { catOffset: 1_000 } })],
  ['fundCommonSats', () => fundCommonSats(newAddress(), 0.001)],
  ['fundUninscribed', () => fundUninscribed()],
  ['sendFromCleanFunderCoin', () => sendFromCleanFunderCoin({ [newAddress()]: '0.001' })],
])('%s returns once both ords have the tip', async (_, seed) => {
  await seed();
  const tip = Number(rpc('getblockcount'));
  expect({ stock: reported.stock >= tip, cat21: reported.cat21 >= tip }).toEqual({ stock: true, cat21: true });
});
