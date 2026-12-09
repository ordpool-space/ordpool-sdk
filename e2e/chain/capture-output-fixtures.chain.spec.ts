/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, cat21-ord (--index-cat21), stock ord, at the build-pins.env shas
 * Faked:  nothing
 * Proves: nothing; a one-off capture run that prints the unchanged /output answers of both ords for
 *         one coin per content kind, for src/cat21-mint/utxo-content.fixtures.ts
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { toScureNetwork, Network } from '../../src/network';
import {
  ORD_STOCK_URL, ORD_URL, fundCommonSats, getUtxos, seedInscribedCoin, seedListedCat, seedRareSatCoin, seedRuneCoin,
} from '../regtest/regtest-helpers';

const scure = toScureNetwork(Network.Regtest);

async function raw(base: string, path: string): Promise<string> {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
  return `${res.status} ${await res.text()}`;
}

async function dump(kind: string, outpoint: string, extra: Record<string, string> = {}): Promise<void> {
  const lines = [
    `CAPTURE-BEGIN ${kind} ${outpoint} ${new Date().toISOString()}`,
    `ORD ${await raw(ORD_STOCK_URL, `/output/${outpoint}`)}`,
    `CAT21ORD ${await raw(ORD_URL, `/output/${outpoint}`)}`,
    ...Object.entries(extra).map(([k, v]) => `${k} ${v}`),
    `CAPTURE-END ${kind}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

describe('capture /output fixtures', () => {
  it('prints one coin per content kind', async () => {
    process.stdout.write(`STATUS-ORD ${await raw(ORD_STOCK_URL, '/status')}\nSTATUS-CAT21ORD ${await raw(ORD_URL, '/status')}\n`);
    const ordinals = btc.p2tr(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true).subarray(1, 33), undefined, scure, true).address!;

    const cleanAddr = btc.p2wpkh(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true), scure).address!;
    await fundCommonSats(cleanAddr, 0.001);
    const [clean] = await getUtxos(cleanAddr);
    await dump('clean', `${clean.txid}:${clean.vout}`);

    const insc = await seedInscribedCoin({ address: ordinals, valueSats: 10_000 });
    await dump('inscribed', `${insc.txid}:${insc.vout}`, { INSCRIPTION: insc.inscriptionId });

    const cat = await seedListedCat({ ordinalsAddress: ordinals });
    await dump('cat', `${cat.txid}:${cat.vout}`, { CATINSCRIPTION: await raw(ORD_URL, `/inscription/${cat.inscriptionId}`) });

    const rune = await seedRuneCoin({ address: ordinals });
    await dump('rune', `${rune.txid}:${rune.vout}`, { RUNE: rune.runeName });

    const rare = await seedRareSatCoin({ address: ordinals });
    await dump('rare-sat', `${rare.txid}:${rare.vout}`, { RARITY: rare.rarity });
    expect(clean.value).toBe(100_000);
  });
});
