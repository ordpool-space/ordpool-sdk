import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/** Reading compares and never signs, so no script or key check may refuse a PSBT here. */
export const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true, allowLegacyWitnessUtxo: true } as const;

/** Version, lock time, every input's outpoint and sequence, every output's script and amount, all in order. */
export function isSameTransaction(a: btc.Transaction, b: btc.Transaction): boolean {
  return identityOf(a) === identityOf(b);
}

function identityOf(tx: btc.Transaction): string {
  const inputs = Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index, sequence } = tx.getInput(i);
    return [txid ? hex.encode(txid) : null, index, sequence ?? btc.DEFAULT_SEQUENCE];
  });
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
    const { script, amount } = tx.getOutput(i);
    return [script ? hex.encode(script) : null, String(amount)];
  });
  return JSON.stringify([tx.version, tx.lockTime, inputs, outputs]);
}

/** The indexes of the inputs that carry a signature, finalized or not. */
export function signedInputs(tx: btc.Transaction): number[] {
  return Array.from({ length: tx.inputsLength }, (_, i) => i).filter((i) => {
    const input = tx.getInput(i);
    return !!(input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length
      || input.finalScriptWitness?.length || input.finalScriptSig?.length);
  });
}
