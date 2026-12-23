import * as btc from '@scure/btc-signer';
import { map, Observable } from 'rxjs';

import { finalizeOpenInputs } from './finalize-open-inputs.js';
import { SignAndBroadcastInput, SignMultiInputAndBroadcastInput } from './wallet.service.types.js';

/**
 * The two signer-input shapes share `broadcast` — that's all the
 * post-sign step needs. Typing the helper against just `broadcast`
 * keeps it usable from both call sites without an unsound union
 * widening anywhere.
 */
type BroadcastingInput = Pick<SignAndBroadcastInput | SignMultiInputAndBroadcastInput, 'broadcast'>;

/**
 * Finalize a signed PSBT (if needed) and extract the wire-format
 * raw transaction hex.
 *
 * Used by every wallet signer in `src/wallet/signers/` and by the
 * Pipeline B harness in `e2e/playwright/fixtures/`. Encodes the
 * SDK-wide "WE finalize, WE broadcast" convention (see
 * `/Work/ordpool/WALLETS.md`):
 *
 *  1. Wallets sign and hand back a PSBT (preferably with partial
 *     sigs, where the wallet API exposes a "don't finalize" option).
 *  2. `finalizeOpenInputs` combines partial sigs into
 *     `finalScriptWitness`. Some wallets always finalize themselves
 *     (Leather v6.x has no opt-out, Unisat with `autoFinalized:true`),
 *     all inputs or only their own; those stay as they are.
 *  3. `extract()` produces the wire-format bytes; we serialise to hex.
 */
export function extractWireTxFromPsbt(signedPsbtBytes: Uint8Array): string {
  // allowUnknownInputs: the child-inscribe reveal's commit input is a
  // Taproot SCRIPT-PATH spend of the ord envelope leaf — a non-standard
  // ("unknown") script. scure's finalize() refuses to build a witness for
  // an unknown tapLeafScript unless this opt is set. No effect on standard
  // inputs (P2WPKH / P2TR key-path), so it's inert for mint/transfer/bid.
  const tx = btc.Transaction.fromPSBT(signedPsbtBytes, { allowUnknownInputs: true });
  const failed = finalizeOpenInputs(tx);
  if (failed.length > 0) {
    // Named by input: a wallet that drops signatures it did not make would
    // otherwise only show as a script failure at the node.
    throw new Error(`PSBT finalize failed on input(s) ${failed.map((f) => f.index).join(', ')} of ${tx.inputsLength}: ${failed[0].detail}`);
  }
  return tx.hex;
}

/**
 * Final 3 steps of every wallet signer's `signAndBroadcast`:
 * extract wire-tx hex from the wallet's signed PSBT, hand it to
 * the caller-supplied broadcast callback, wrap the resulting
 * txid in the `{ txId }` shape.
 *
 * Pins the "WE broadcast" convention: the broadcast endpoint is
 * the SDK's call, not the wallet's vendor backend. All three
 * production signers + the Pipeline B harness route through here.
 */
export function broadcastSignedPsbt(
  input: BroadcastingInput,
  signedPsbtBytes: Uint8Array,
): Observable<{ txId: string }> {
  const txHex = extractWireTxFromPsbt(signedPsbtBytes);
  return input.broadcast(txHex).pipe(map(txId => ({ txId })));
}
