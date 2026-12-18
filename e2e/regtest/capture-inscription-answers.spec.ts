/**
 * One-off capture, never on main: writes the verbatim JSON answers of stock
 * ord and cat21-ord (`/output/<outpoint>` and `/inscription/<id>`) for coins
 * the SDK fixtures describe, between CAPTURE markers in the job log, so the
 * fixtures can be copied from a real run with its id and date.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { Network, toScureNetwork } from '../../src/network';
import { ORD_STOCK_URL, ORD_URL, seedCatCoin, seedInscribedCoin, waitForOrdReady, waitForOrdStockReady } from './regtest-helpers';

const scure = toScureNetwork(Network.Regtest);
const freshAddress = () => btc.p2tr(secp256k1.getPublicKey(sha256(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address!;
const json = async (url: string) => {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  return { status: res.status, body: await res.text() };
};
const dump = async (label: string, outpoint: string, ids: { ord: string[]; cat21Ord: string[] }) => {
  const out: Record<string, { status: number; body: string }> = {
    [`ord /output/${outpoint}`]: await json(`${ORD_STOCK_URL}/output/${outpoint}`),
    [`cat21-ord /output/${outpoint}`]: await json(`${ORD_URL}/output/${outpoint}`),
  };
  for (const id of ids.ord) out[`ord /inscription/${id}`] = await json(`${ORD_STOCK_URL}/inscription/${id}`);
  for (const id of ids.cat21Ord) out[`cat21-ord /inscription/${id}`] = await json(`${ORD_URL}/inscription/${id}`);
  out['ord /status'] = await json(`${ORD_STOCK_URL}/status`);
  out['cat21-ord /status'] = await json(`${ORD_URL}/status`);
  process.stdout.write(`\nCAPTURE-BEGIN ${label} ${new Date().toISOString()}\n${JSON.stringify(out)}\nCAPTURE-END ${label}\n`);
  return out;
};

describe('capture /output and /inscription answers for the SDK fixtures', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('an inscribed coin, a cat coin with an inscription at 1000, a cat coin with an inscription on the cat sat', async () => {
    const a = await seedInscribedCoin({ address: freshAddress(), valueSats: 10_000 });
    const ra = await dump('inscribed-at-0', `${a.txid}:${a.vout}`, { ord: [a.inscriptionId], cat21Ord: [] });
    const b = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 3_000, extras: { inscriptionAt: 1_000 } });
    const rb = await dump('cat-with-inscription-at-1000', `${b.txid}:0`, { ord: b.inscriptions.map((i) => i.id), cat21Ord: [b.cat.id] });
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 600, extras: { inscriptionOnCatSat: true } });
    const rc = await dump('cat-with-inscription-on-cat-sat', `${c.txid}:0`, { ord: c.inscriptions.map((i) => i.id), cat21Ord: [c.cat.id] });
    expect([ra, rb, rc].flatMap((r) => Object.values(r).map((v) => v.status)).every((s) => s === 200)).toBe(true);
  }, 900_000);
});
