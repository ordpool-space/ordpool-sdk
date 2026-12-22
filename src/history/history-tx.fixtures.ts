import * as btc from '@scure/btc-signer';

export const HISTORY_PARENT_TXID = 'ab'.repeat(32);

/** A small complete transaction that spends the given outputs of `HISTORY_PARENT_TXID`, for specs of the wallet history. */
export function historyTx(...coins: number[]): { txid: string; hex: string } {
  const t = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  for (const index of coins) t.addInput({ txid: HISTORY_PARENT_TXID, index });
  t.addOutput({ script: new Uint8Array([0x51]), amount: 1_000n });
  coins.forEach((_, i) => t.updateInput(i, { finalScriptSig: new Uint8Array([0x51]) }, true));
  return { txid: t.id, hex: t.hex };
}
