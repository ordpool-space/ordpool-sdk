/**
 * One-off capture, never on main: writes the verbatim JSON answers of stock
 * ord and cat21-ord for a rune coin (`/rune/<name>`, both `/output`s) and a
 * cat coin whose cat sits at offset 700 (both `/output`s, cat21-ord's
 * `/inscription/<key>`), between CAPTURE markers in the job log, so the
 * fixtures can be copied from a real run with its id and date.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { Network, toScureNetwork } from '../../src/network';
import { ORD_STOCK_URL, ORD_URL, seedCatCoin, seedRuneCoin, waitForOrdReady, waitForOrdStockReady } from './regtest-helpers';

const scure = toScureNetwork(Network.Regtest);
const freshAddress = () => btc.p2tr(secp256k1.getPublicKey(sha256(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address!;
const json = async (url: string) => {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  return { status: res.status, body: await res.text() };
};
const dump = async (label: string, urls: Record<string, string>) => {
  const out: Record<string, { status: number; body: string }> = {};
  for (const [name, url] of Object.entries(urls)) out[name] = await json(url);
  out['ord /status'] = await json(`${ORD_STOCK_URL}/status`);
  out['cat21-ord /status'] = await json(`${ORD_URL}/status`);
  process.stdout.write(`\nCAPTURE-BEGIN ${label} ${new Date().toISOString()}\n${JSON.stringify(out)}\nCAPTURE-END ${label}\n`);
  return out;
};

describe('capture a rune coin and a cat coin with the cat at offset 700', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('both coins, every answer 200', async () => {
    const r = await seedRuneCoin({ address: freshAddress(), valueSats: 10_000 });
    const unspaced = r.runeName.replace(/•/g, '');
    const ra = await dump('rune-coin', {
      [`ord /rune/${r.runeName}`]: `${ORD_STOCK_URL}/rune/${encodeURIComponent(r.runeName)}`,
      [`ord /rune/${unspaced}`]: `${ORD_STOCK_URL}/rune/${unspaced}`,
      [`ord /output/${r.txid}:${r.vout}`]: `${ORD_STOCK_URL}/output/${r.txid}:${r.vout}`,
      [`cat21-ord /output/${r.txid}:${r.vout}`]: `${ORD_URL}/output/${r.txid}:${r.vout}`,
    });
    const c = await seedCatCoin({ ordinalsAddress: freshAddress(), valueSats: 3_000, extras: { catOffset: 700 } });
    const rc = await dump('cat-at-offset-700', {
      [`ord /output/${c.txid}:0`]: `${ORD_STOCK_URL}/output/${c.txid}:0`,
      [`cat21-ord /output/${c.txid}:0`]: `${ORD_URL}/output/${c.txid}:0`,
      [`cat21-ord /inscription/${c.cat.id}`]: `${ORD_URL}/inscription/${c.cat.id}`,
    });
    expect([ra, rc].flatMap((x) => Object.values(x).map((v) => v.status)).every((s) => s === 200)).toBe(true);
  }, 900_000);
});
