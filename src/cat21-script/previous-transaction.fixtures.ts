import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/** A real transaction paying `outputs`: the previous transaction of a legacy coin, with its true txid. */
export function transactionPaying(outputs: ReadonlyArray<{ script: Uint8Array; amount: bigint }>): { txid: string; transactionHex: string } {
  const tx = new btc.Transaction({ allowUnknownOutputs: true });
  for (const output of outputs) tx.addOutput(output);
  tx.addInput({ txid: '1'.repeat(64), index: 0, finalScriptSig: new Uint8Array([0x51]) });
  return { txid: tx.id, transactionHex: hex.encode(tx.toBytes(true, false)) };
}
