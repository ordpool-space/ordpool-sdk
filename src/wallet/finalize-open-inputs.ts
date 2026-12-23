import * as btc from '@scure/btc-signer';

/** Whether input `i` already carries what goes on the chain: a witness, or a scriptSig alone for a legacy input. */
export function isFinalInput(tx: btc.Transaction, i: number): boolean {
  const { finalScriptWitness, finalScriptSig } = tx.getInput(i);
  return !!(finalScriptWitness?.length || finalScriptSig?.length);
}

/**
 * Finalize every input that is not final yet, and say which ones could not be
 * and why. A transaction can come back with both kinds: the buyer's inputs of
 * a bid are final before the seller signs, and a wallet may finalize only its
 * own. `tx.finalize()` runs over all of them and throws at a final one, whose
 * signature fields are gone.
 */
export function finalizeOpenInputs(tx: btc.Transaction): Array<{ index: number; detail: string }> {
  const failed: Array<{ index: number; detail: string }> = [];
  for (let index = 0; index < tx.inputsLength; index++) {
    if (isFinalInput(tx, index)) continue;
    try {
      tx.finalizeIdx(index);
    } catch (e) {
      failed.push({ index, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return failed;
}
