/**
 * Turning what a wallet rejects with into text a person can read.
 *
 * Wallet providers do not reject with an `Error`. Leather and cat21-wallet
 * reject `request()` with their JSON-RPC response object
 * (`{ jsonrpc: '2.0', id, error: { code: 4001, message: 'User rejected request' } }`),
 * Unisat-style providers with `{ code, message }`. `String()` on either is
 * "[object Object]", which is what a page shows when it renders a refusal
 * that way.
 */

/** A wallet refusal as a real `Error`: the wallet's own message, and its code when it sent one. */
export class WalletRequestError extends Error {
  /** The wallet's error code (4001 is a user rejection in EIP-1193 and Leather's RPC), or null. */
  readonly code: number | string | null;

  constructor(message: string, code: number | string | null, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WalletRequestError';
    this.code = code;
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function codeOf(value: unknown): number | string | null {
  const code = field(value, 'code');
  return typeof code === 'number' || typeof code === 'string' ? code : null;
}

/**
 * The readable message of anything thrown: an `Error`'s message, a JSON-RPC
 * error's `error.message`, a plain object's `message`, a string as is. An
 * object with none of these is shown as JSON, never as "[object Object]".
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error && nonEmptyString(err.message)) return err.message;
  const text =
    nonEmptyString(err) ??
    nonEmptyString(field(field(err, 'error'), 'message')) ??
    nonEmptyString(field(err, 'message'));
  if (text) return text;
  if (typeof err === 'object' && err !== null) {
    try {
      const json = JSON.stringify(err);
      if (json && json !== '{}') return json;
    } catch {
      // A cyclic or BigInt-holding object has no JSON form; the name below still says what it was.
    }
    return err instanceof Error ? err.name : 'Unknown error';
  }
  return String(err);
}

/**
 * The value a wallet rejected with, as an `Error` the rest of the SDK can
 * rely on. An `Error` passes through unchanged; anything else becomes a
 * `WalletRequestError` with the wallet's message and code (a JSON-RPC
 * `error.code` first, then a top-level `code`).
 */
export function toWalletRequestError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new WalletRequestError(errorMessage(err), codeOf(field(err, 'error')) ?? codeOf(err));
}
