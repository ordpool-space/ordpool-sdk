import { describe, expect, it } from '@jest/globals';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { secp256k1 } from '@noble/curves/secp256k1';

import { Network, toScureNetwork } from '../network.js';
import { simulateBatchInscribeFees } from '../inscribe/inscription-batch.helper.js';
import { prepareInscribeFundingInput } from '../inscribe/inscription-input-adapter.js';
import { computePsbtVsize, vsizeWithMaxSignatures } from './compute-psbt-vsize.helper.js';
import { getDummyKeypair, getDummyLegacyTransaction } from './dummy-keypair.js';

const net = toScureNetwork(Network.Regtest);
const recipient = btc.p2tr(secp256k1.getPublicKey(new Uint8Array(32).fill(9), true).slice(1), undefined, net).address!;

/** A commit-shaped tx: one payer input, a P2TR and a change output. */
const signedCommitShape = (seed: number, lowR: boolean, legacy = false) => {
  const priv = new Uint8Array(32).fill(1); priv[30] = seed >> 8; priv[31] = seed & 0xff;
  const pub = secp256k1.getPublicKey(priv, true);
  const p = legacy ? btc.p2pkh(pub, net) : btc.p2wpkh(pub, net);
  const tx = new btc.Transaction({ lowR, allowLegacyWitnessUtxo: true });
  tx.addInput({ txid: hex.decode('11'.repeat(32)), index: 0, witnessUtxo: { script: p.script, amount: 100_000n } });
  tx.addOutputAddress(recipient, 10_000n, net);
  tx.addOutputAddress(p.address!, 80_000n, net);
  tx.sign(priv);
  tx.finalize();
  const input = tx.getInput(0);
  const sig = legacy
    ? (btc.Script.decode(input.finalScriptSig!)[0] as Uint8Array).length
    : input.finalScriptWitness![0].length;
  return { tx, sig };
};

describe('vsizeWithMaxSignatures', () => {
  it('bounds every real signature length on a shape where one byte moves the vsize', () => {
    // Both signers are exercised: scure without low-R, and with it, which is
    // what Bitcoin Core does. The raw vsize must actually differ between
    // lengths, or this case proves nothing.
    const bySig = new Map<number, Set<number>>();
    const bounded = new Set<number>();
    for (const lowR of [false, true]) {
      for (let seed = 1; seed <= 600; seed++) {
        const { tx, sig } = signedCommitShape(seed, lowR);
        (bySig.get(sig) ?? bySig.set(sig, new Set()).get(sig)!).add(tx.vsize);
        bounded.add(vsizeWithMaxSignatures(tx));
        expect(vsizeWithMaxSignatures(tx)).toBeGreaterThanOrEqual(tx.vsize);
      }
    }
    const raw = new Set([...bySig.values()].flatMap((s) => [...s]));
    expect(bySig.has(70)).toBe(true);
    expect(raw.size).toBeGreaterThan(1);
    expect(bounded.size).toBe(1);
  });

  it('bounds a P2PKH payer too, where each signature byte weighs 4', () => {
    const raw = new Set<number>();
    const bounded = new Set<number>();
    for (let seed = 1; seed <= 300; seed++) {
      const { tx } = signedCommitShape(seed, false, true);
      raw.add(tx.vsize);
      bounded.add(vsizeWithMaxSignatures(tx));
      expect(vsizeWithMaxSignatures(tx)).toBeGreaterThanOrEqual(tx.vsize);
    }
    expect(raw.size).toBeGreaterThan(1);
    expect(bounded.size).toBe(1);
  });
});

describe('a transaction that mixes SegWit and P2PKH inputs', () => {
  const [ours, dummy] = [new Uint8Array(32).fill(7), getDummyKeypair(net).dummyPrivateKey];
  type Kind = 'p2tr' | 'p2wpkh' | 'p2pkh';

  /** Unsigned, with inputs of `kinds` that `key` can sign. */
  const unsigned = (key: Uint8Array, kinds: Kind[]) => {
    const pub = secp256k1.getPublicKey(key, true);
    const [tr, wpkh, pkh] = [btc.p2tr(pub.slice(1), undefined, net), btc.p2wpkh(pub, net), btc.p2pkh(pub, net)];
    const tx = new btc.Transaction({ lockTime: 21 });
    kinds.forEach((kind, i) => {
      const txid = new Uint8Array(32).fill(i + 1);
      if (kind === 'p2pkh') {
        const prev = new btc.Transaction();
        prev.addInput({ txid, index: 0, witnessUtxo: { script: wpkh.script, amount: 60_000n } });
        prev.addOutput({ script: pkh.script, amount: 50_000n });
        prev.sign(key);
        prev.finalize();
        tx.addInput({ txid: prev.id, index: 0, nonWitnessUtxo: prev.extract() });
      } else {
        const script = kind === 'p2tr' ? tr.script : wpkh.script;
        tx.addInput({ txid, index: 0, witnessUtxo: { script, amount: 50_000n }, ...(kind === 'p2tr' ? { tapInternalKey: tr.tapInternalKey } : {}) });
      }
    });
    tx.addOutputAddress(recipient, 546n, net);
    tx.addOutputAddress(wpkh.address!, 10_000n, net);
    return tx;
  };

  /** BIP 141 on the bytes that go out, each ECDSA signature counted at 72. */
  const sizeOnTheWire = (kinds: Kind[]) => {
    const tx = unsigned(ours, kinds);
    tx.sign(ours);
    tx.finalize();
    let weight = 3 * tx.toBytes(true, false).length + tx.extract().length;
    kinds.forEach((kind, i) => {
      const input = tx.getInput(i);
      if (kind === 'p2wpkh') weight += 72 - input.finalScriptWitness![0].length;
      if (kind === 'p2pkh') weight += 4 * (72 - (btc.Script.decode(input.finalScriptSig!)[0] as Uint8Array).length);
    });
    return Math.ceil(weight / 4);
  };

  const coins = (count: number, kind: Kind) => Array<Kind>(count).fill(kind);
  it.each<[string, Kind[], number]>([
    ['a Taproot cat paid from one P2PKH coin', ['p2tr', 'p2pkh'], 291],
    ['a Taproot cat paid from eleven P2PKH coins', ['p2tr', ...coins(11, 'p2pkh')], 1773],
    ['a Taproot cat paid from twelve P2PKH coins', ['p2tr', ...coins(12, 'p2pkh')], 1921],
    ['a P2WPKH cat paid from one P2PKH coin', ['p2wpkh', 'p2pkh'], 301],
    // Bitcoin writes the number of inputs in one byte up to 252 and in three from 253.
    ['252 inputs, one of them Taproot', ['p2tr', ...coins(251, 'p2pkh')], 37353],
    ['253 inputs, one of them Taproot', ['p2tr', ...coins(252, 'p2pkh')], 37503],
    ['a Taproot cat paid from eleven P2WPKH coins', ['p2tr', ...coins(11, 'p2wpkh')], 890],
    ['one P2WPKH coin alone', ['p2wpkh'], 153],
    ['252 P2WPKH coins', coins(252, 'p2wpkh'), 17221],
    ['253 P2WPKH coins', coins(253, 'p2wpkh'), 17291],
    ['P2PKH coins alone', ['p2pkh', 'p2pkh'], 380],
  ])('measures %s as large as the signed bytes', (_, kinds, vsize) => {
    const measured = computePsbtVsize({ psbt: unsigned(dummy, kinds).toPSBT(), network: net });
    expect({ measured, wire: sizeOnTheWire(kinds) }).toEqual({ measured: vsize, wire: vsize });
  });
});

describe('the batch commit preview does not depend on the dummy signature', () => {
  it('reports one commit vsize across funding txids', () => {
    // The dummy signs over the REAL funding txid, so its DER length varies per
    // coin. This commit's weight is 608 + (sig - 70): a 70-byte dummy used to
    // give 152 where 71 and 72 give 153, and a broadcast signed by bitcoind
    // at 70 bytes gave 152 against a 153 preview.
    const priv = new Uint8Array(32).fill(7);
    const pub = secp256k1.getPublicKey(priv, true);
    const pay = btc.p2wpkh(pub, net).address!;
    const seen = new Set<number>();
    for (let i = 0; i < 1500; i++) {
      const txid = hex.encode(secp256k1.utils.randomPrivateKey());
      const fundingInput = prepareInscribeFundingInput({
        utxo: { txid, vout: 0, value: 100_000_000, status: { confirmed: true } },
        paymentPublicKey: pub, paymentAddress: pay, isSimulation: true, network: Network.Regtest,
      });
      const sim = simulateBatchInscribeFees({
        paymentOutput: { txid, vout: 0, value: 100_000_000, status: { confirmed: true } },
        paymentPublicKey: pub,
        paymentAddress: pay,
        mode: 'separate-outputs',
        inscriptions: [
          { body: new TextEncoder().encode('priced a'), contentType: 'text/plain' },
          { body: new TextEncoder().encode('priced b'), contentType: 'text/plain' },
        ],
        recipientAddress: recipient, feeRatePerVbyte: 5, network: Network.Regtest,
      }, { fundingInput, senderChangeAddress: pay, ephemeralPubkeyXonly: new Uint8Array(32).fill(2) });
      seen.add(sim.commitVsize);
    }
    expect([...seen]).toEqual([153]);
  });
});

// computePsbtVsize measures a PSBT with the SDK's dummy key. Its DER
// signature is 71 or 72 bytes depending on the message, so the measurement
// must count the longest: otherwise a wallet that signs with 72 bytes
// broadcasts a transaction larger than the fee was priced for. A legacy P2PKH
// input carries the signature in its scriptSig, where one byte is a whole
// vbyte, so every 71-byte dummy shows the difference.
describe('computePsbtVsize counts the longest signature', () => {
  it('a 71-byte dummy signature is measured as 72', () => {
    const mainnet = toScureNetwork(Network.Mainnet);
    const { dummyPrivateKey, addressP2PKH } = getDummyKeypair(mainnet);
    const prev = getDummyLegacyTransaction({ txid: '0'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } }, mainnet);
    let checked = 0;
    const mismatches: string[] = [];
    for (let change = 80_000; change < 80_040; change++) {
      const tx = new btc.Transaction();
      tx.addInput({ txid: prev.id, index: 0, nonWitnessUtxo: hex.decode(prev.hex) });
      tx.addOutputAddress(addressP2PKH, BigInt(change), mainnet);
      const psbt = tx.toPSBT();
      // The dummy signature this message gets, and the tx with the longest one instead.
      const signed = btc.Transaction.fromPSBT(psbt);
      signed.signIdx(dummyPrivateKey, 0);
      signed.finalizeIdx(0);
      const [sig, key] = btc.Script.decode(signed.getInput(0).finalScriptSig!) as [Uint8Array, Uint8Array];
      if (sig.length >= 72) continue;
      checked++;
      signed.updateInput(0, { finalScriptSig: btc.Script.encode([new Uint8Array(72), key]) }, true);
      const measured = computePsbtVsize({ psbt, network: mainnet });
      if (measured !== signed.vsize) mismatches.push(`change=${change}: measured ${measured}, with 72 bytes ${signed.vsize}`);
    }
    expect({ someShortDummy: checked > 0, mismatches }).toEqual({ someShortDummy: true, mismatches: [] });
  });
});
