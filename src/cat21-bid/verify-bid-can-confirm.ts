import * as btc from '@scure/btc-signer';

import { standInFinalScripts, vsizeWithMaxSignatures } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_KVB } from '../cat21-fee/min-relay-fee.js';
import { inputOutpoint, type BidPrevouts } from './verify-bid-input-signatures.js';

export type BidUnconfirmableReason =
  | 'malformed-bid-psbt'   // the bytes cannot be read as a transaction
  | 'duplicate-input'      // one coin is spent twice
  | 'prevout-missing'      // no value supplied for an input
  | 'inputs-below-outputs' // the outputs pay more than the inputs hold
  | 'fee-below-minimum';   // the fee is below what nodes relay

export type BidCanConfirm =
  | { ok: true }
  | { ok: false; reason: BidUnconfirmableReason; detail: string };

const refuse = (reason: BidUnconfirmableReason, detail: string): BidCanConfirm => ({ ok: false, reason, detail });

/**
 * Whether the values of a bid add up once its seller has signed input 0: no
 * coin twice, inputs that cover the outputs, and at least the minimum relay
 * fee for the size it then has. Lock times and sequences are not looked at: a
 * bid with any of them is taken, as ord's `wallet offer accept` takes it.
 *
 * A valid signature says none of this: it can cover a transaction that spends
 * more than it has. A bid like that would never settle, and the seller would
 * learn it only after signing.
 *
 * Pure, like `verifyBidInputSignatures`: the values come from the caller. An
 * orderbook passes what it read from the chain. `'stated'` takes what the PSBT
 * says of its own inputs, which whoever wrote the bid chose: a check before
 * signing, never proof. There an input that states no value ends the
 * comparison of values, because it says nothing against the bid.
 */
export function verifyBidCanConfirm(psbt: Uint8Array, values: BidPrevouts | 'stated'): BidCanConfirm {
  let tx: btc.Transaction;
  try {
    tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  } catch (err) {
    return refuse('malformed-bid-psbt', `PSBT parse failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const seen = new Set<string>();
  let inputSats: bigint | null = 0n;
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    const outpoint = inputOutpoint(input);
    if (seen.has(outpoint)) return refuse('duplicate-input', `input ${i} spends ${outpoint} again`);
    seen.add(outpoint);
    const coin = values === 'stated' ? statedCoin(input) : values.get(outpoint);
    if (!coin && values !== 'stated') return refuse('prevout-missing', `no value for input ${i} (${outpoint})`);
    inputSats = coin && inputSats !== null ? inputSats + BigInt(coin.amountSats) : null;
    if (!input.finalScriptWitness?.length && !input.finalScriptSig?.length) {
      // Only the size counts from here on, so what the input states of its coin goes.
      tx.updateInput(i, { witnessUtxo: undefined, nonWitnessUtxo: undefined, ...standInFinalScripts(coin?.script) }, true);
    }
  }
  if (inputSats === null) return { ok: true };

  let outputSats = 0n;
  for (let i = 0; i < tx.outputsLength; i++) outputSats += tx.getOutput(i).amount ?? 0n;
  const feeSats = inputSats - outputSats;
  if (feeSats < 0n) return refuse('inputs-below-outputs', `inputs ${inputSats}, outputs ${outputSats}`);
  let vsize: number;
  try {
    vsize = vsizeWithMaxSignatures(tx);
  } catch (err) {
    return refuse('malformed-bid-psbt', `no size: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (feeSats * 1000n < BigInt(BITCOIN_MIN_RELAY_FEE_SAT_PER_KVB * vsize)) {
    return refuse('fee-below-minimum', `fee ${feeSats}, size ${vsize} vB`);
  }
  return { ok: true };
}

/** Throws unless the values of a bid that is about to be signed add up (`verifyBidCanConfirm`); its inputs state the coins the page read. */
export function assertBidCanConfirm(psbt: Uint8Array): void {
  const checked = verifyBidCanConfirm(psbt, 'stated');
  if (!checked.ok) throw new Error(`This bid could not be mined (${checked.reason}: ${checked.detail}), so nothing was signed.`);
}

function statedCoin({ witnessUtxo, nonWitnessUtxo, index }: ReturnType<btc.Transaction['getInput']>): { script: Uint8Array; amountSats: bigint } | undefined {
  const output = witnessUtxo ?? (index === undefined ? undefined : nonWitnessUtxo?.outputs[index]);
  return output && { script: output.script, amountSats: output.amount };
}
