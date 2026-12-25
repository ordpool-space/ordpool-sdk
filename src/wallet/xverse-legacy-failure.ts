import { RpcErrorCode } from 'sats-connect';

import { DECLINED_WITHOUT_WORDS, rpcErrorCodeOf, WalletRequestError, walletRequestErrorOf } from './wallet-error.js';

/**
 * sats-connect's legacy callbacks (`getAddress`, `signTransaction`) catch
 * EVERY provider error and call `onCancel()` with no argument
 * (`@sats-connect/core` 0.10.0 `dist/index.mjs`, `getAddress` and
 * `signTransaction`: `catch (error) { console.error(...); options.onCancel?.(); }`).
 * Reported as is, a network mismatch, a locked wallet or a wallet fault all
 * read as "cancelled".
 *
 * Both helpers take a `getProvider`. This one hands them the provider
 * sats-connect would pick itself (`window.XverseProviders.BitcoinProvider`,
 * else `window.BitcoinProvider`, the order of `getProviderOrThrow`), wrapped so
 * the error a method throws is kept before sats-connect swallows it.
 * `failure()` then turns the `onCancel` into that error.
 */
export interface XverseFailureCapture {
  getProvider: () => Promise<unknown>;
  /** The error for `onCancel`: the provider's refusal, or "Request was cancelled" when it threw none. */
  failure: () => Error;
}

/**
 * Xverse's whole answer when the person declines or closes the window of a
 * legacy call: `getAddress` and `signTransaction` reject with this bare word
 * (`secretkeylabs/xverse-web-extension` 0.49.0, `src/inpage/sats.inpage.ts`).
 * It is a signal and no wording, so it never becomes `walletMessage`.
 */
const LEGACY_DECLINED = 'cancel';

/** Whether a legacy call ended because the person declined: the bare word, or sats-connect's own number for it. */
function declinedLegacyCall(answer: unknown): boolean {
  return answer === LEGACY_DECLINED || rpcErrorCodeOf(answer) === RpcErrorCode.USER_REJECTION;
}

export function captureXverseFailure(win: unknown = typeof window === 'undefined' ? undefined : window): XverseFailureCapture {
  let captured: unknown;
  const getProvider = async (): Promise<unknown> => {
    const w = win as { XverseProviders?: { BitcoinProvider?: object }; BitcoinProvider?: object } | undefined;
    const provider = w?.XverseProviders?.BitcoinProvider ?? w?.BitcoinProvider;
    if (!provider) return undefined;
    return new Proxy(provider, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          try {
            return await value.apply(target, args);
          } catch (err) {
            captured = err;
            throw err;
          }
        };
      },
    });
  };
  const failure = (): Error => {
    if (captured === undefined) return new WalletRequestError('Request was cancelled', { code: null, walletMessage: null });
    const refusal = walletRequestErrorOf(captured);
    if (!declinedLegacyCall(captured)) return refusal;
    const walletMessage = captured === LEGACY_DECLINED ? null : refusal.walletMessage;
    return new WalletRequestError(walletMessage ?? DECLINED_WITHOUT_WORDS, {
      code: RpcErrorCode.USER_REJECTION, walletMessage, cause: captured, userRejection: RpcErrorCode.USER_REJECTION,
    });
  };
  return { getProvider, failure };
}
