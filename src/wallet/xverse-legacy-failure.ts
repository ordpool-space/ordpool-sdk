import { WalletRequestError } from './wallet-error.js';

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
  /** The error for `onCancel`: the provider's own, or "Request was cancelled" when it threw none. */
  failure: () => Error;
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
    if (captured === undefined) return new WalletRequestError('Request was cancelled', null);
    const message = captured instanceof Error ? captured.message
      : typeof (captured as { message?: unknown })?.message === 'string' ? (captured as { message: string }).message
      : String(captured);
    return new WalletRequestError(message || 'Request was cancelled', null, { cause: captured });
  };
  return { getProvider, failure };
}
