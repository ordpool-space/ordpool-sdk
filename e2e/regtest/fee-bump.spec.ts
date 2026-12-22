/**
 * Raising the fee of a waiting transaction, against bitcoind, electrs and
 * both ords. Every coin and asset is real: a cat, an inscription, a rare sat
 * and a rune travel in one transaction, its fee is raised, the replacement is
 * mined, and the indexes say where each asset is. The reads are the ones a
 * wallet uses (`esploraFeeBumpPorts`), so they are proven on the way.
 *
 * The same stock ord judges `rune-allocation.ts`: it gets real runestones and
 * its balances are compared with the ones the SDK predicted.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { allocateRune } from '../../src/cat21-core/rune-allocation';
import { esploraFeeBumpPorts } from '../../src/fee-bump/esplora-fee-bump-ports';
import { executeFeeBump, previewFeeBump, type FeeBumpParams, type FeeBumpPlan, type FeeBumpPreview } from '../../src/fee-bump/fee-bump.core';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import {
  cat21OrdKeyOfMint, ELECTRS_URL, fundCommonSats, getStockOrdOutput, getStockOrdSatPlace, getUtxos, inscriptionId, mineBlocks, ORD_STOCK_URL, ORD_URL, postTx, rpc,
  seedDirtyCoin, waitForCat21OrdSatpoint, waitForElectrsSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockInscription, waitForOrdStockSatpoint, waitForOrdStockSync,
  waitForOrdSync, waitForUtxoAt,
} from './regtest-helpers';

const net = toScureNetwork(Network.Regtest);
const RBF = 0xfffffffd;

interface Coin { txid: string; vout: number; value: number }
interface Key { priv: Uint8Array; script: Uint8Array; address: string; publicKey: Uint8Array; taproot: boolean }

function keyOf(taproot: boolean): Key {
  const priv = secp256k1.utils.randomPrivateKey();
  const publicKey = taproot ? schnorr.getPublicKey(priv) : secp256k1.getPublicKey(priv, true);
  const payment = taproot ? btc.p2tr(publicKey, undefined, net) : btc.p2wpkh(publicKey, net);
  if (!payment.address) throw new Error('no address');
  return { priv, script: payment.script, address: payment.address, publicKey, taproot };
}
const foreign = (taproot: boolean): string => keyOf(taproot).address;

/** Signs a transaction over `inputs`; an output is an address or a script. */
function signed(inputs: Array<[Coin, Key]>, outputs: Array<[string | Uint8Array, number]>, lockTime = 0): string {
  const tx = new btc.Transaction({ lockTime, allowUnknownOutputs: true });
  for (const [c, key] of inputs) {
    tx.addInput({ txid: c.txid, index: c.vout, sequence: RBF, witnessUtxo: { script: key.script, amount: BigInt(c.value) }, ...(key.taproot ? { tapInternalKey: key.publicKey } : {}) });
  }
  for (const [to, value] of outputs) {
    if (typeof to === 'string') tx.addOutputAddress(to, BigInt(value), net);
    else tx.addOutput({ script: to, amount: BigInt(value) });
  }
  inputs.forEach(([, key], i) => { tx.signIdx(key.priv, i); });
  tx.finalize();
  return tx.hex;
}

async function cleanCoin(key: Key, sats: number): Promise<Coin> {
  await fundCommonSats(key.address, sats / 1e8);
  return waitForUtxoAt(key.address, sats);
}

async function mineAndIndex(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

/** Sends the original and waits until electrs has it in its mempool. */
async function sendAndSee(raw: string): Promise<string> {
  const txid = await postTx(raw);
  for (let i = 0; !(await fetch(`${ELECTRS_URL}/tx/${txid}`)).ok; i++) {
    if (i > 200) throw new Error(`electrs never showed ${txid}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return txid;
}

/** A wallet with a payment and an ordinals address, and everything a bump needs, against the stack. */
function wallet() {
  const pay = keyOf(false);
  const ord = keyOf(true);
  const reads = esploraFeeBumpPorts({ ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, esploraApiUrl: ELECTRS_URL, contentScan: SCAN_WITHOUT_PALINDROMES });
  const ports = {
    ...reads,
    utxos: { spendableUtxos: (address: string) => getUtxos(address) },
    sign: {
      sign: async (psbt: Uint8Array) => {
        const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownOutputs: true });
        for (let i = 0; i < tx.inputsLength; i++) tx.signIdx(tx.getInput(i).tapInternalKey ? ord.priv : pay.priv, i);
        tx.finalize();
        return { hex: tx.hex, weight: tx.weight };
      },
    },
    broadcast: { broadcast: async (raw: string) => ({ txid: await postTx(raw), channel: 'mempool' as const }) },
  };
  const params = (txid: string, feeRatePerVbyte: number, origin: FeeBumpParams['origin'] = 'wallet-dialog'): FeeBumpParams => ({
    txid, origin, feeRatePerVbyte, network: Network.Regtest, paymentAddress: pay.address,
    ownAddresses: [pay, ord].map(({ address, publicKey }) => ({ address, publicKey })),
  });
  return { pay, ord, ports, params };
}

function planned(p: FeeBumpPreview): FeeBumpPlan {
  if (!p.ok) throw new Error(`refused: ${JSON.stringify(p.refusal)}`);
  return p;
}

const inMempool = (txid: string) => (JSON.parse(rpc('getrawmempool')) as string[]).includes(txid);

beforeAll(async () => {
  await waitForOrdReady();
  await waitForOrdStockReady();
});

describe('a cat, an inscription, a rare sat and a rune in one waiting transaction', () => {
  it.each(['smaller-output', 'added-coin'] as const)('%s pays the higher fee, and every asset is where the original put it', async (way) => {
    const { pay, ord, ports, params } = wallet();
    const seed = (asset: 'cat' | 'inscription' | 'rareSat' | 'rune') => seedDirtyCoin({ asset, address: ord.address, valueSats: 10_000 });
    const cat = await seed('cat');
    const inscription = await seed('inscription');
    const rareSat = await seed('rareSat');
    const rune = await seed('rune');
    const first = await cleanCoin(pay, 10_000);
    const fee = await cleanCoin(pay, way === 'smaller-output' ? 200_000 : 5_000);
    const amount = (await getStockOrdOutput(rune.outpoint)).runes?.[rune.assetId]?.amount;

    const original = await sendAndSee(signed(
      [[first, pay], [cat, ord], [inscription, ord], [rareSat, ord], [rune, ord], [fee, pay]],
      [[foreign(false), 10_000], [foreign(true), 10_000], [ord.address, 10_000], [ord.address, 10_000], [foreign(false), 10_000],
        ...(way === 'smaller-output' ? [[pay.address, 195_000] as [string, number]] : [])],
      21,
    ));
    if (way === 'added-coin') await fundCommonSatsBeside(pay, 100_000, original);

    const shown = planned(await previewFeeBump(params(original, 40), ports));
    expect(shown.way).toBe(way);
    const sent = await executeFeeBump(params(original, 40), ports, shown);
    expect([inMempool(sent.txid), inMempool(original)]).toEqual([true, false]);
    const entry = JSON.parse(rpc('getmempoolentry', sent.txid)) as { vsize: number; fees: { base: number } };
    expect(Math.round(entry.fees.base * 1e8)).toBe(shown.feeSats.after);
    expect(entry.vsize).toBeLessThanOrEqual(shown.vsize);

    await mineAndIndex();
    await waitForCat21OrdSatpoint(cat.assetId, `${sent.txid}:1:0`);
    await waitForCat21OrdSatpoint(cat21OrdKeyOfMint(sent.txid), `${sent.txid}:0:0`);
    await waitForOrdStockSatpoint(inscription.assetId, `${sent.txid}:2:0`);
    expect((await getStockOrdSatPlace(Number(rareSat.assetId))).satpoint).toBe(`${sent.txid}:3:0`);
    expect((await getStockOrdOutput(`${sent.txid}:0`)).runes?.[rune.assetId]?.amount).toBe(amount);
  });
});

/** A confirmed clean coin that arrives while `waiting` stays in the mempool. */
async function fundCommonSatsBeside(key: Key, sats: number, waiting: string): Promise<void> {
  // A block without the waiting transaction: lower its priority below everything.
  rpc('prioritisetransaction', waiting, '0', '-100000000');
  await fundCommonSats(key.address, sats / 1e8);
  rpc('prioritisetransaction', waiting, '0', '100000000');
  if (!inMempool(waiting)) throw new Error('the waiting transaction was mined');
}

it('an inscription whose sat the original pays as fee comes home to the added change', async () => {
  const { pay, ord, ports, params } = wallet();
  const first = await cleanCoin(pay, 20_000);
  const inscription = await seedDirtyCoin({ asset: 'inscription', address: ord.address, valueSats: 10_000 });
  await cleanCoin(pay, 100_000);
  const original = await sendAndSee(signed([[first, pay], [inscription, ord]], [[foreign(false), 19_000]]));
  const shown = planned(await previewFeeBump(params(original, 100), ports));
  expect(shown.assets).toMatchObject([{ asset: { id: inscription.assetId }, before: { kind: 'fee' }, after: { kind: 'output', vout: 1, position: 1_000n } }]);
  const sent = await executeFeeBump(params(original, 100), ports, shown);
  await mineAndIndex();
  await waitForOrdStockSatpoint(inscription.assetId, `${sent.txid}:1:1000`);
});

it('a commit whose reveal is held back: not raised for a website, and the reveal still makes the inscription', async () => {
  const { pay, ports, params } = wallet();
  const coin = await cleanCoin(pay, 100_000);
  const revealer = keyOf(true);
  const text = new TextEncoder();
  const leaf = btc.Script.encode([revealer.publicKey, 'CHECKSIG', 0, 'IF', text.encode('ord'), text.encode('\u0001'), text.encode('text/plain'), 0, text.encode('held back'), 'ENDIF']);
  const commit = btc.p2tr(revealer.publicKey, { script: leaf }, net, true);
  const [controlBlock] = commit.tapLeafScript?.[0] ?? [];
  if (!commit.address || !controlBlock) throw new Error('no commit address');

  const original = await sendAndSee(signed([[coin, pay]], [[commit.address, 20_000], [pay.address, 79_000]]));
  const reveal = new btc.Transaction({ allowUnknownInputs: true });
  reveal.addInput({ txid: original, index: 0, sequence: RBF, witnessUtxo: { script: commit.script, amount: 20_000n } });
  reveal.addOutputAddress(foreign(true), 10_000n, net);
  const digest = reveal.preimageWitnessV1(0, [commit.script], btc.SigHash.DEFAULT, [20_000n], undefined, leaf, 0xc0);
  reveal.updateInput(0, { finalScriptWitness: [schnorr.sign(digest, revealer.priv), leaf, btc.TaprootControlBlock.encode(controlBlock)] });

  for (const origin of ['website', 'unknown'] as const) {
    expect(await previewFeeBump(params(original, 40, origin), ports)).toEqual({ ok: false, refusal: { reason: 'follow-up-possible' } });
  }
  const revealTxid = await sendAndSee(reveal.hex);
  // Once the reveal is out, nobody can raise the commit.
  expect(await previewFeeBump(params(original, 40), ports)).toEqual({ ok: false, refusal: { reason: 'descendant-reveal', txid: revealTxid } });
  await mineAndIndex();
  await waitForOrdStockInscription(inscriptionId(revealTxid));
});

describe('rune-allocation.ts against ord', () => {
  /** Ord's LEB128 varint. */
  const varint = (n: bigint): number[] => { const out: number[] = []; let v = n; while (v >= 128n) { out.push(Number(v & 127n) | 128); v >>= 7n; } return [...out, Number(v)]; };
  const stone = (...numbers: bigint[]): Uint8Array => { const payload = numbers.flatMap(varint); return Uint8Array.from([0x6a, 0x5d, payload.length, ...payload]); };

  it('edicts, the rest by pointer, all shared, and a cenotaph: ord gives each output what the SDK predicts', async () => {
    const key = keyOf(true);
    const seeded = await seedDirtyCoin({ asset: 'rune', address: key.address, valueSats: 200_000 });
    const rune = (await (await fetch(`${ORD_STOCK_URL}/rune/${encodeURIComponent(seeded.assetId)}`, { headers: { Accept: 'application/json' } })).json()) as { id: string };
    const [block, tx] = rune.id.split(':').map(BigInt);
    const id = { block, tx };
    let coins: Coin[] = [seeded];
    let balance = BigInt((await getStockOrdOutput(seeded.outpoint)).runes?.[seeded.assetId]?.amount ?? 0);
    expect(balance).toBeGreaterThan(1_000n);

    // Output 0 is the runestone; outputs 1 to 3 pay `key`; output 4 means all of them. Tag 22 is the pointer, tag 0 starts the edicts.
    const stones: Array<[string, Uint8Array]> = [
      ['two edicts, the rest to the first output', stone(0n, block, tx, 7n, 2n, 0n, 0n, 11n, 3n)],
      ['an edict and a pointer', stone(22n, 3n, 0n, block, tx, 500n, 2n)],
      ['an amount for every output', stone(0n, block, tx, 100n, 4n)],
      ['everything shared, the remainder one by one', stone(0n, block, tx, 0n, 4n)],
      ['an edict for more than there is', stone(0n, block, tx, balance * 2n, 3n)],
      ['a pointer past the outputs: malformed, everything is burned', stone(22n, 9n)],
    ];
    for (const [what, script] of stones) {
      const total = coins.reduce((sum, c) => sum + c.value, 0);
      const each = Math.floor((total - 3_000) / 3);
      const raw = signed(coins.map((c) => [c, key]), [[script, 0], [key.address, each], [key.address, each], [key.address, each]]);
      const predicted = allocateRune([script, key.script, key.script, key.script].map((s) => hex.encode(s)), id, balance);
      if (!predicted) throw new Error(`${what}: no prediction`);
      const txid = await postTx(raw);
      await mineAndIndex();
      const ord = await Promise.all([1, 2, 3].map(async (vout) => BigInt((await getStockOrdOutput(`${txid}:${vout}`)).runes?.[seeded.assetId]?.amount ?? 0)));
      expect([what, ...ord]).toEqual([what, ...[1, 2, 3].map((vout) => predicted.outputs.find((o) => o.vout === vout)?.amount ?? 0n)]);
      balance = ord.reduce((a, b) => a + b, 0n);
      coins = [1, 2, 3].map((vout) => ({ txid, vout, value: each }));
    }
    expect(balance).toBe(0n);
  });
});
