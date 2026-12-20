/**
 * The seed helpers the asset-safety lanes build on put every asset exactly
 * where they say, and report its satpoint and sat as the indexes do: an
 * inscription (stock ord), a cat (cat21-ord), a rare sat, a cat coin with a
 * rune, with an ord inscription on the cat's own sat, with one away from it,
 * a cat away from the coin's first sat, and a coin no index knows yet. Each case reads the indexes again here, so a
 * seed that stopped checking its own postcondition still fails.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import {
  ORD_STOCK_URL,
  ORD_URL,
  getCat21OrdOutputCats,
  getOrdInscription,
  getStockOrdInscription,
  getStockOrdOutputInscriptions,
  getStockOrdSatPlace,
  waitForCat21OrdSatpoint,
  seedCatCoin,
  seedDirtyCoin,
  seedInscribedCoin,
  seedListedCat,
  seedRareSatCoin,
  seedUnindexedCoin,
  waitForOrdReady,
  waitForOrdStockReady,
  MEMPOOL_API_URL,
} from './regtest-helpers';

const scure = toScureNetwork(Network.Regtest);
const freshAddress = () => btc.p2tr(secp256k1.getPublicKey(sha256(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address!;
const stockPlace = async (id: string) => {
  const r = await getStockOrdInscription(id) as { satpoint?: string; sat?: number };
  return { satpoint: r.satpoint, sat: r.sat };
};
const catPlace = async (id: string) => {
  const r = await getOrdInscription(id);
  return { satpoint: r.satpoint, sat: r.sat };
};

describe('seed helpers report where each asset sits, as the indexes do', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('seedInscribedCoin: the inscription on the first sat, satpoint and sat as stock ord reports them', async () => {
    const c = await seedInscribedCoin({ address: freshAddress(), valueSats: 3_000 });
    expect({ satpoint: c.satpoint, sat: c.sat }).toEqual(await stockPlace(c.inscriptionId));
    expect(c.satpoint).toBe(`${c.txid}:${c.vout}:0`);
  }, 600_000);

  it('seedListedCat: the cat on the first sat, satpoint and sat as cat21-ord reports them', async () => {
    const c = await seedListedCat({ ordinalsAddress: freshAddress(), valueSats: 9_000 });
    expect({ satpoint: c.satpoint, sat: c.sat }).toEqual(await catPlace(c.inscriptionId));
    expect(c.satpoint).toBe(`${c.txid}:0:0`);
    // The cat's place by its key from cat21-ord, the index that knows cats.
    expect((await waitForCat21OrdSatpoint(c.inscriptionId, c.satpoint)).satpoint).toBe(c.satpoint);
  }, 600_000);

  it.each(['inscription', 'cat', 'rareSat'] as const)('seedDirtyCoin %s: satpoint and sat on the first sat', async (asset) => {
    const c = await seedDirtyCoin({ asset, address: freshAddress(), valueSats: 3_000 });
    expect(c.satpoint).toBe(`${c.outpoint}:0`);
    if (asset === 'inscription') expect({ satpoint: c.satpoint, sat: c.sat }).toEqual(await stockPlace(c.assetId));
    if (asset === 'cat') expect({ satpoint: c.satpoint, sat: c.sat }).toEqual(await catPlace(c.assetId));
    if (asset === 'rareSat') expect(c.sat).toBe(Number(c.assetId));
    // Stock ord places an inscribed or a rare sat by its number, at the address it was seeded to.
    if (asset !== 'cat' && c.sat !== null) expect(await getStockOrdSatPlace(c.sat)).toMatchObject({ satpoint: c.satpoint, address: c.address });
  }, 600_000);

  it('seedCatCoin with a rune: the cat on the first sat, the rune on the output, nothing else', async () => {
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), extras: { rune: true } });
    const out = await fetch(`${ORD_STOCK_URL}/output/${c.txid}:0`, { headers: { Accept: 'application/json' } }).then((r) => r.json()) as { runes?: Record<string, unknown>; inscriptions?: string[] };
    expect({
      cat: c.cat.satpoint, catIndexed: (await catPlace(c.cat.id)).satpoint, cats: await getCat21OrdOutputCats(`${c.txid}:0`),
      runes: Object.keys(out.runes ?? {}), inscriptions: out.inscriptions ?? [], value: c.value,
    }).toEqual({
      cat: `${c.txid}:0:0`, catIndexed: `${c.txid}:0:0`, cats: [c.cat.id],
      runes: [c.runeName], inscriptions: [], value: 546,
    });
  }, 600_000);

  it('seedCatCoin with an ord inscription on the cat\'s sat: both at offset 0, each index agreeing', async () => {
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 600, extras: { inscriptionOnCatSat: true } });
    const [inscription] = c.inscriptions;
    expect({
      cat: (await catPlace(c.cat.id)).satpoint, inscription: (await stockPlace(inscription.id)).satpoint,
      sameSat: (await catPlace(c.cat.id)).sat === (await stockPlace(inscription.id)).sat, onOutput: await getStockOrdOutputInscriptions(`${c.txid}:0`),
    }).toEqual({ cat: `${c.txid}:0:0`, inscription: `${c.txid}:0:0`, sameSat: true, onOutput: [inscription.id] });
  }, 600_000);

  it('seedCatCoin with an ord inscription away from the cat: the cat at offset 0, the inscription at the offset asked for', async () => {
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 3_000, extras: { inscriptionAt: 1_000 } });
    const [inscription] = c.inscriptions;
    expect({ cat: (await catPlace(c.cat.id)).satpoint, inscription: (await stockPlace(inscription.id)).satpoint, value: c.value })
      .toEqual({ cat: `${c.txid}:0:0`, inscription: `${c.txid}:0:1000`, value: 3_000 });
  }, 600_000);

  it('seedInscribedCoin with inscriptionAt: the inscription at the offset asked for on a plain coin at the address, stock ord agreeing, nothing else on it', async () => {
    const address = freshAddress();
    const c = await seedInscribedCoin({ address, valueSats: 20_000, inscriptionAt: 5_000 });
    expect({
      place: await stockPlace(c.inscriptionId), reported: c.satpoint, value: c.value, address: c.address,
      inscriptions: await getStockOrdOutputInscriptions(`${c.txid}:0`), cats: await getCat21OrdOutputCats(`${c.txid}:0`),
    }).toEqual({
      place: { satpoint: `${c.txid}:0:5000`, sat: c.sat }, reported: `${c.txid}:0:5000`, value: 20_000, address,
      inscriptions: [c.inscriptionId], cats: [],
    });
  }, 600_000);

  it('seedRareSatCoin with rareAt: the notable sat at the offset asked for on a plain coin at the address, stock ord agreeing', async () => {
    const address = freshAddress();
    const c = await seedRareSatCoin({ address, valueSats: 20_000, rareAt: 7_000 });
    const place = await getStockOrdSatPlace(c.sat);
    expect({ satpoint: place.satpoint, rarity: place.rarity, address: place.address, value: c.value, inscriptions: await getStockOrdOutputInscriptions(`${c.txid}:0`) })
      .toEqual({ satpoint: `${c.txid}:0:7000`, rarity: 'uncommon', address, value: 20_000, inscriptions: [] });
  }, 600_000);

  // The filler and the moved coin can have the same value: each coin is
  // taken by the transaction that made it, never by its value.
  it('seedRareSatCoin with rareAt 546 (the filler as large as the seeded coin): one input each, the sat at 546', async () => {
    const address = freshAddress();
    const c = await seedRareSatCoin({ address, valueSats: 2_500, rareAt: 546 });
    const place = await getStockOrdSatPlace(c.sat);
    expect({ satpoint: place.satpoint, rarity: place.rarity, value: c.value }).toEqual({ satpoint: `${c.txid}:0:546`, rarity: 'uncommon', value: 2_500 });
  }, 600_000);

  it('seedCatCoin with catOffset 546 on a 1 092-sat coin (the filler as large as the rest): the cat at 546', async () => {
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 1_092, extras: { catOffset: 546 } });
    expect({ satpoint: (await catPlace(c.cat.id)).satpoint, value: c.value }).toEqual({ satpoint: `${c.txid}:0:546`, value: 1_092 });
  }, 600_000);

  it('seedInscribedCoin with inscriptionAt 1 000 000 on a 2 000 000-sat coin: the fee coin covers the larger coin', async () => {
    const address = freshAddress();
    const c = await seedInscribedCoin({ address, valueSats: 2_000_000, inscriptionAt: 1_000_000 });
    expect({ satpoint: c.satpoint, value: c.value, inscriptions: await getStockOrdOutputInscriptions(`${c.txid}:0`) })
      .toEqual({ satpoint: `${c.txid}:0:1000000`, value: 2_000_000, inscriptions: [c.inscriptionId] });
  }, 600_000);

  it('seedCatCoin with catOffset: the cat at the offset asked for, cat21-ord agreeing, the only cat on the coin, nothing else on it', async () => {
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 3_000, extras: { catOffset: 700 } });
    const place = await catPlace(c.cat.id);
    expect({
      satpoint: place.satpoint, reported: c.cat.satpoint, sat: place.sat === c.cat.sat, value: c.value,
      cats: await getCat21OrdOutputCats(`${c.txid}:0`), inscriptions: await getStockOrdOutputInscriptions(`${c.txid}:0`),
    }).toEqual({
      satpoint: `${c.txid}:0:700`, reported: `${c.txid}:0:700`, sat: true, value: 3_000,
      cats: [c.cat.id], inscriptions: [],
    });
  }, 600_000);

  it('seedUnindexedCoin: the wallet sees it, and the SDK scan cannot call it clean', async () => {
    const address = freshAddress();
    const c = await seedUnindexedCoin({ address, valueSats: 20_000 });
    const scanner = new UtxoContentScanner({
      mempoolApiUrl: MEMPOOL_API_URL, cat21ApiUrl: '', ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES,
    });
    const verdict = await scanner.classify(`${c.txid}:${c.vout}`).then((v) => v, () => 'refused');
    expect(verdict).not.toBe('clean');
  }, 600_000);
});
