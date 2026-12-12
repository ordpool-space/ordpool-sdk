import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { BroadcastOutcomeUnknownError, BroadcastSpend, SignedTxHex } from '../cat21-broadcast/broadcast-response.js';
import { Network, toScureNetwork } from '../network.js';
import { BroadcastOutcome, BroadcastPort } from './ports.js';

const outpointKey = (txid: Uint8Array, index: number) => `${hex.encode(txid)}:${index}`;

/**
 * What a signed transaction moves out of `payerAddress`. Input values come from
 * the PSBT that was signed (`witnessUtxo`, else the `nonWitnessUtxo` output),
 * matched to the signed transaction's inputs by outpoint; outputs come from the
 * signed transaction itself. `null` when any input's value is unknown.
 */
export function spendOfSignedTx(
  psbt: Uint8Array,
  signedTxHex: string,
  payerAddress: string,
  network: Network,
): BroadcastSpend | null {
  const built = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  const values = new Map<string, bigint>();
  for (let i = 0; i < built.inputsLength; i++) {
    const input = built.getInput(i);
    if (!input.txid || input.index === undefined) continue;
    const amount = input.witnessUtxo?.amount ?? input.nonWitnessUtxo?.outputs[input.index]?.amount;
    if (amount !== undefined) values.set(outpointKey(input.txid, input.index), amount);
  }

  const signed = btc.Transaction.fromRaw(hex.decode(signedTxHex), { allowUnknownInputs: true, allowUnknownOutputs: true });
  let inputSum = 0n;
  for (let i = 0; i < signed.inputsLength; i++) {
    const input = signed.getInput(i);
    if (!input.txid || input.index === undefined) return null;
    const amount = values.get(outpointKey(input.txid, input.index));
    if (amount === undefined) return null;
    inputSum += amount;
  }

  const payerScript = hex.encode(btc.OutScript.encode(btc.Address(toScureNetwork(network)).decode(payerAddress)));
  let outputSum = 0n;
  let amountSum = 0n;
  for (let i = 0; i < signed.outputsLength; i++) {
    const output = signed.getOutput(i);
    if (output.amount === undefined || !output.script) return null;
    outputSum += output.amount;
    if (hex.encode(output.script) !== payerScript) amountSum += output.amount;
  }
  return { feeSats: Number(inputSum - outputSum), amountSats: Number(amountSum) };
}

/**
 * The signed transaction with its txid, or `null` when the hex does not parse
 * as a transaction (then no txid can be named for it).
 */
function signedTxOf(signedTxHex: string): SignedTxHex | null {
  try {
    const tx = btc.Transaction.fromRaw(hex.decode(signedTxHex), { allowUnknownInputs: true, allowUnknownOutputs: true });
    return { txid: tx.id, hex: signedTxHex };
  } catch {
    return null;
  }
}

/**
 * Broadcasts `signedTxHex`. A `BroadcastOutcomeUnknownError` from the port is
 * thrown again with the same message, the original as `cause`, `signedTx` set
 * to the transaction and `spend` from `spend` (`null` when omitted, or when the
 * transaction cannot be read). Every other error passes through unchanged.
 */
export async function broadcastSigned(
  port: BroadcastPort,
  signedTxHex: string,
  spend: () => BroadcastSpend | null = () => null,
): Promise<BroadcastOutcome> {
  try {
    return await port.broadcast(signedTxHex);
  } catch (err) {
    if (!(err instanceof BroadcastOutcomeUnknownError)) throw err;
    const signedTx = signedTxOf(signedTxHex);
    throw new BroadcastOutcomeUnknownError(err.detail, {
      signedTx,
      spend: signedTx === null ? null : spend(),
      cause: err,
    });
  }
}
