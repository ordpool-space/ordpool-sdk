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
  ORD_STOCK_URL, ORD_URL, fundCommonSats, getUtxos, mineBlocks, ordStockCreateWallet, ordStockWalletInscribe,
  waitForElectrsSync, waitForOrdStockInscription, waitForOrdStockSync, writeOrdStockFile,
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
  it('prints an inscribed coin on common sats', async () => {
    process.stdout.write(`STATUS-ORD ${await raw(ORD_STOCK_URL, '/status')}\nSTATUS-CAT21ORD ${await raw(ORD_URL, '/status')}\n`);
    const ordinals = btc.p2tr(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true).subarray(1, 33), undefined, scure, true).address!;
    // Fund ord's own wallet through fundCommonSats (change at vout 0 takes the
    // block's first sat), so the inscription lands on a common sat.
    const wallet = `capture-inscribed-${Date.now().toString(36)}`;
    await fundCommonSats(ordStockCreateWallet(wallet), 0.01);
    const path = `/tmp/capture-inscribed-${Date.now()}.txt`;
    writeOrdStockFile(path, new TextEncoder().encode('captured inscription for utxo-content.fixtures.ts'));
    const { reveal } = ordStockWalletInscribe(wallet, path, 2, ['--postage', '10000sat', '--destination', ordinals]);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    await waitForOrdStockSync(tip);
    await waitForOrdStockInscription(`${reveal}i0`);
    await dump('inscribed', `${reveal}:0`, { INSCRIPTION: `${reveal}i0` });
    const [coin] = (await getUtxos(ordinals)).filter((u) => u.txid === reveal);
    expect(coin.value).toBe(10_000);
  });
});
