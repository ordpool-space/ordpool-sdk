import { Observable, Subject } from 'rxjs';

import { WALLET_NOT_CONNECTED } from '../cat21-broadcast/tx-failure-message.js';
import { rpcErrorCodeOf, toWalletRequestError } from './wallet-error.js';
import { KnownOrdinalWalletType } from './wallet.service.types.js';

/** `RpcErrorCode.UNAUTHENTICATED` of the CAT-21 wallet's RPC: the site has to connect first. */
const UNAUTHENTICATED = 16;

/**
 * The wallet does not know this site as connected, so it asked nobody. The
 * message is the sentence for the person; the wallet's own words are for
 * developers and stay in `cause`. Nobody declined anything, so this is no
 * `WalletRequestError`.
 */
export class WalletNotConnectedError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(WALLET_NOT_CONNECTED, options);
    this.name = 'WalletNotConnectedError';
  }
}

const notConnected = new Subject<KnownOrdinalWalletType>();

/** The wallet that just answered that this site is not connected; `WalletService` then forgets it. */
export const walletNotConnected$: Observable<KnownOrdinalWalletType> = notConnected.asObservable();

/**
 * What a wallet rejected a signature request with, as an `Error`. A site that
 * is not connected is told before the error is handed on, so whoever reads the
 * error already sees the wallet as gone. Only the CAT-21 wallet's answer is read
 * this way: what the number means in another wallet's is not established.
 */
export function signRefusal(type: KnownOrdinalWalletType, err: unknown): Error {
  if (type !== KnownOrdinalWalletType.cat21wallet || rpcErrorCodeOf(err) !== UNAUTHENTICATED) return toWalletRequestError(err);
  notConnected.next(type);
  return new WalletNotConnectedError({ cause: err });
}
