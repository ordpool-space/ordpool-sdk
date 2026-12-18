/**
 * @test-kind unit
 * Real:   createBatchChildInscribeTransactions, assertParentsReturnHome
 * Faked:  nothing; parents are fixed outpoints at one taproot address
 * Proves: a child or batch reveal gives every parent back exactly as it came:
 *         parent i is input i, output i carries exactly its value to the
 *         script it was found at, and the running sums of inputs and outputs
 *         agree up to the last parent, so under ord's first-in-first-out sat
 *         assignment no sat of any other input lands in a parent's output and
 *         every sat of a parent's coin (with whatever is on it) goes home.
 *         The guard refuses a reveal with the commit in front, a value off by
 *         one, the parents swapped, or a parent sent to another script.
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { assertParentsReturnHome, type ChildRevealParent } from './inscription-child-reveal.helper.js';
import { createBatchChildInscribeTransactions, type BatchParent } from './inscription-batch.helper.js';

const NETWORK = Network.Mainnet;
const scureNetwork = toScureNetwork(NETWORK);
const owner = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xef)), undefined, scureNetwork, true);
const elsewhere = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0x11)), undefined, scureNetwork, true);
const payment = btc.p2wpkh(new Uint8Array(33).fill(2), scureNetwork);

function parent(n: number, value: number): BatchParent {
  return {
    id: `${String(n).repeat(64)}i0`,
    utxo: { txid: String(n).repeat(64), vout: 0, value, scriptPubKey: owner.script, tapInternalKey: schnorr.getPublicKey(new Uint8Array(32).fill(0xef)) },
    returnAddress: owner.address!,
  };
}

describe('a real batch reveal gives every parent back as it came', () => {
  const parents = [parent(1, 546), parent(2, 2_000)];
  const built = createBatchChildInscribeTransactions({
    mode: 'separate-outputs',
    inscriptions: [{ body: new TextEncoder().encode('a'), contentType: 'text/plain' }, { body: new TextEncoder().encode('b'), contentType: 'text/plain' }],
    parents,
    recipientAddress: owner.address!,
    paymentOutput: { txid: 'f'.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } },
    paymentPublicKey: new Uint8Array(33).fill(2),
    paymentAddress: payment.address!,
    feeRatePerVbyte: 3,
    network: NETWORK,
  });
  const reveal = btc.Transaction.fromPSBT(built.revealPsbt, { allowUnknownInputs: true });

  it.each(parents.map((p, i) => [i, p] as const))('parent %i: input i, output i of its value at its script', (i, p) => {
    const input = reveal.getInput(i);
    const output = reveal.getOutput(i);
    expect({
      outpoint: `${hex.encode(input.txid!)}:${input.index}`,
      value: Number(output.amount),
      script: hex.encode(output.script!),
    }).toEqual({ outpoint: `${p.utxo.txid}:${p.utxo.vout}`, value: p.utxo.value, script: hex.encode(p.utxo.scriptPubKey) });
  });

  it('the running sums agree through the last parent, so no other input reaches a parent output', () => {
    const inSum = (k: number) => parents.slice(0, k + 1).reduce((s, p) => s + p.utxo.value, 0);
    const outSum = (k: number) => Array.from({ length: k + 1 }, (_, i) => Number(reveal.getOutput(i).amount)).reduce((a, b) => a + b, 0);
    expect(parents.map((_, k) => outSum(k))).toEqual(parents.map((_, k) => inSum(k)));
    expect(() => assertParentsReturnHome(reveal, parents)).not.toThrow();
  });
});

describe('the builder runs the guard on the reveal it built', () => {
  it('a parent whose return address is not where it was found is never built', () => {
    expect(() => createBatchChildInscribeTransactions({
      mode: 'separate-outputs',
      inscriptions: [{ body: new TextEncoder().encode('a'), contentType: 'text/plain' }],
      parents: [{ ...parent(1, 546), returnAddress: elsewhere.address! }],
      recipientAddress: owner.address!,
      paymentOutput: { txid: 'f'.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } },
      paymentPublicKey: new Uint8Array(33).fill(2),
      paymentAddress: payment.address!,
      feeRatePerVbyte: 3,
      network: NETWORK,
    })).toThrow('reveal output 0 does not return parent 0 to the script it was found at');
  });
});

describe('assertParentsReturnHome refuses a reveal that would not give the parents back', () => {
  const parents: ChildRevealParent[] = [parent(1, 546), parent(2, 2_000)];
  const COMMIT = { txid: 'c'.repeat(64), index: 0, witnessUtxo: { script: owner.script, amount: 10_000n } };
  const input = (p: ChildRevealParent) => ({ txid: p.utxo.txid, index: p.utxo.vout, witnessUtxo: { script: p.utxo.scriptPubKey, amount: BigInt(p.utxo.value) } });
  function reveal(inputs: Array<ReturnType<typeof input> | typeof COMMIT>, outputs: Array<{ script: Uint8Array; amount: bigint }>) {
    const tx = new btc.Transaction({ allowUnknownOutputs: true });
    for (const i of inputs) tx.addInput(i);
    for (const o of outputs) tx.addOutput(o);
    return tx;
  }
  const home = (p: ChildRevealParent, delta = 0n) => ({ script: p.utxo.scriptPubKey, amount: BigInt(p.utxo.value) + delta });

  it('the right shape passes', () => {
    expect(() => assertParentsReturnHome(reveal([input(parents[0]), input(parents[1]), COMMIT], [home(parents[0]), home(parents[1])]), parents)).not.toThrow();
  });

  it.each([
    ['the commit input in front', () => reveal([COMMIT, input(parents[0]), input(parents[1])], [home(parents[0]), home(parents[1])]), 'reveal input 0 is not parent 0'],
    ['a parent output one sat short', () => reveal([input(parents[0]), input(parents[1]), COMMIT], [home(parents[0], -1n), home(parents[1])]), 'reveal output 0 carries 545 sats, parent 0 has 546'],
    ['a parent output one sat over', () => reveal([input(parents[0]), input(parents[1]), COMMIT], [home(parents[0]), home(parents[1], 1n)]), 'reveal output 1 carries 2001 sats, parent 1 has 2000'],
    ['the parents swapped', () => reveal([input(parents[1]), input(parents[0]), COMMIT], [home(parents[1]), home(parents[0])]), 'reveal input 0 is not parent 0'],
    ['a parent sent to another script', () => reveal([input(parents[0]), input(parents[1]), COMMIT], [{ script: elsewhere.script, amount: 546n }, home(parents[1])]), 'reveal output 0 does not return parent 0 to the script it was found at'],
  ] as const)('%s', (_name, build, message) => {
    expect(() => assertParentsReturnHome(build(), parents)).toThrow(message);
  });
});
