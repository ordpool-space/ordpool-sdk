import { defer, from, map, Observable } from 'rxjs';

import { toWalletRequestError } from '../wallet-error.js';
import { SignMessageResult } from '../wallet.service.types.js';

/**
 * Wrap a wallet-specific `signMessage`-RPC Promise into the
 * SignMessage Observable contract. All five real signMessage impls
 * (cat21wallet, leather, xverse, unisat, okx) share this exact
 * shape: `defer` for lazy invocation → `from` to lift the Promise →
 * `map` to the `{signature}` envelope. Centralising here means
 * changing the observable strategy is one edit, not five.
 */
export function wrapSignMessage(
  callWallet: () => Promise<string>,
): Observable<SignMessageResult> {
  // A provider rejection is often a plain object; it reaches the caller as an Error.
  const call = () => callWallet().catch((err: unknown) => {
    throw toWalletRequestError(err);
  });
  return defer(() => from(call())).pipe(map((signature) => ({ signature })));
}
