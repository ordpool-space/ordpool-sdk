/**
 * The `FlowTx` of a built PSBT, for `asset-consent.ts`: input values from
 * each input's `witnessUtxo` (or its `nonWitnessUtxo`), output values,
 * scripts and addresses.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { toScureNetwork, type Network } from '../network.js';
import type { FlowTx } from './asset-consent.js';

/** Script types that have an address. */
const ADDRESS_TYPES = new Set(['pkh', 'sh', 'wpkh', 'wsh', 'tr']);

export function flowTxOfPsbt(psbt: Uint8Array, network: Network): FlowTx {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  const inputValues = Array.from({ length: tx.inputsLength }, (_, i) => {
    const input = tx.getInput(i);
    const amount = input.witnessUtxo?.amount
      ?? (input.index === undefined ? undefined : input.nonWitnessUtxo?.outputs[input.index]?.amount);
    if (amount === undefined) throw new Error(`Internal error: input ${i} of the PSBT carries no value`);
    return amount;
  });
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
    const output = tx.getOutput(i);
    if (output.script === undefined || output.amount === undefined) throw new Error(`Internal error: output ${i} of the PSBT is incomplete`);
    return { value: output.amount, script: hex.encode(output.script), address: addressOfScript(output.script, network) };
  });
  return { inputValues, outputs };
}

/** The address of an output script, null for OP_RETURN, bare multisig and non-standard scripts. */
export function addressOfScript(script: Uint8Array, network: Network): string | null {
  const decoded = btc.OutScript.decode(script);
  return ADDRESS_TYPES.has(decoded.type) ? btc.Address(toScureNetwork(network)).encode(decoded) : null;
}

/** The output script (hex) of `address` on `network`. */
export function scriptHexOf(address: string, network: Network): string {
  return hex.encode(btc.OutScript.encode(btc.Address(toScureNetwork(network)).decode(address)));
}
