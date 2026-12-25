import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { nonAllSighashFlag } from './cat21-bid.helper.js';

/** What a signed input still says besides its final scripts: which coin it spends. */
const KEPT_ON_A_FINAL_INPUT: ReadonlySet<string> = new Set(['txid', 'index', 'sequence', 'witnessUtxo', 'nonWitnessUtxo']);

/**
 * Finalise a bid's buyer inputs (1..N) after the buyer's wallet signed
 * them, the shape `ord wallet offer create` hands out: ord's `wallet offer
 * accept` counts a buyer input as signed only by its final scriptSig or
 * witness, and finalising clears the per-input fields (partialSig,
 * sighashType) that ord refuses. Input 0, the seller's cat, stays unsigned.
 *
 * Only the final scripts are taken from what the wallet returned, everything
 * else from `built`, the PSBT it was asked to sign: a bid is public, and a
 * wallet may write more into a PSBT than the signature.
 *
 * Throws when the wallet returned another transaction, and when a buyer signature commits under anything but SIGHASH_ALL: a
 * published bid is spendable by whoever holds it, so a weaker signature
 * would let anyone re-point the buyer's coins.
 */
export function finalizeBidBuyerInputs(psbt: Uint8Array, built: Uint8Array): Uint8Array {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true });
  const bid = btc.Transaction.fromPSBT(built, { allowUnknownInputs: true });
  if (hex.encode(tx.unsignedTx) !== hex.encode(bid.unsignedTx)) throw new Error('finalizeBidBuyerInputs: the wallet returned another transaction');
  for (let i = 1; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    const violation = nonAllSighashFlag(input);
    if (violation) {
      throw new Error(`finalizeBidBuyerInputs: buyer input ${i} ${violation}`);
    }
    const finalised = (input.finalScriptWitness?.length ?? 0) > 0 || (input.finalScriptSig?.length ?? 0) > 0;
    if (!finalised) {
      tx.finalizeIdx(i);
    }
    const { finalScriptSig, finalScriptWitness } = tx.getInput(i);
    const open = Object.keys(bid.getInput(i)).filter((key) => !KEPT_ON_A_FINAL_INPUT.has(key)).map((key) => [key, undefined]);
    bid.updateInput(i, { ...Object.fromEntries(open), finalScriptSig, finalScriptWitness }, true);
  }
  return bid.toPSBT();
}
