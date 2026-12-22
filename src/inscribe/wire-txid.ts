import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/** The txid of a wire-format transaction (witness excluded, as Core computes it). */
export function txidOf(wireHex: string): string {
  return btc.Transaction.fromRaw(hex.decode(wireHex), {
    allowUnknownOutputs: true,
    allowUnknownInputs: true,
    disableScriptCheck: true,
  }).id;
}
