import { sha256 } from '@noble/hashes/sha2';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

type Output = { script: Uint8Array; amount: bigint };

/** A real transaction paying `outputs`: the previous transaction of a legacy coin, with its true txid. */
export function transactionPaying(outputs: ReadonlyArray<Output>): { txid: string; transactionHex: string } {
  const tx = new btc.Transaction({ allowUnknownOutputs: true });
  for (const output of outputs) tx.addOutput(output);
  tx.addInput({ txid: '1'.repeat(64), index: 0, finalScriptSig: new Uint8Array([0x51]) });
  return { txid: tx.id, transactionHex: hex.encode(tx.toBytes(true, false)) };
}

/** OP_1 and the two bytes 4e73: the anchor output anyone spends without scriptSig and without witness. */
export const ANCHOR_SCRIPT = new Uint8Array([0x51, 0x02, 0x4e, 0x73]);

/**
 * A transaction paying `outputs` from a segwit coin and an anchor output: its
 * first input carries a witness, its second nothing at all.
 */
export function segwitTransactionPaying(outputs: ReadonlyArray<Output>, version: number): { txid: string; transactionHex: string } {
  const input = (byte: number) => ({ txid: new Uint8Array(32).fill(byte), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xfffffffd });
  const tx = { version, inputs: [input(1), input(2)], outputs: [...outputs], witnesses: [[new Uint8Array(71).fill(3), new Uint8Array(33).fill(2)], []], lockTime: 0 };
  const withoutWitness = btc.RawTx.encode({ ...tx, segwitFlag: false });
  return { txid: hex.encode(sha256(sha256(withoutWitness)).reverse()), transactionHex: hex.encode(btc.RawTx.encode({ ...tx, segwitFlag: true })) };
}
