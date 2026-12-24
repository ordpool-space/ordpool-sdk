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

import { describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';

/** A user rejection in EIP-1193 and in Leather's RPC. */
const USER_REJECTION = 4001;

/** The `message` of a user rejection whose wallet gave no words; `describeTxFailure` reads it as declined. */
export const DECLINED_WITHOUT_WORDS = 'User rejected the request, without a message from the wallet';

export interface WalletRefusal {
  /** The wallet's error code, or null. */
  code: number | string | null;
  /** What the wallet itself said, or null when it gave no words: never JSON and never a bare code. */
  walletMessage: string | null;
  /** What the wallet answered with, for the log. */
  cause?: unknown;
  /** The code that stands for a user rejection where this answer comes from. */
  userRejection?: number;
}

/**
 * A wallet refusal as a real `Error`. `message` is for the log and for
 * `describeTxFailure`; a page that quotes the wallet shows `walletMessage`.
 */
export class WalletRequestError extends Error {
  readonly code: number | string | null;
  readonly walletMessage: string | null;
  /** The person declined, by the wallet's code or its words. False when the answer does not say so. */
  readonly declined: boolean;

  constructor(message: string, { code, walletMessage, cause, userRejection = USER_REJECTION }: WalletRefusal) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'WalletRequestError';
    this.code = code;
    this.walletMessage = walletMessage;
    this.declined = code === userRejection || (walletMessage !== null && describeTxFailure(walletMessage).code === 'wallet-declined');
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

/** The code of a wallet's answer: a JSON-RPC `error.code` first, then a top-level `code`. */
export function rpcErrorCodeOf(err: unknown): number | string | null {
  return codeOf(field(err, 'error')) ?? codeOf(err);
}

/** The words inside anything thrown: a string as is, a JSON-RPC error's `error.message`, an object's `message`; null when there are none. */
function wordsOf(err: unknown): string | null {
  return nonEmptyString(err)
    ?? nonEmptyString(field(field(err, 'error'), 'message'))
    ?? nonEmptyString(field(err, 'message'));
}

/**
 * The readable message of anything thrown: an `Error`'s message, a JSON-RPC
 * error's `error.message`, a plain object's `message`, a string as is. An
 * object with none of these is shown as JSON, never as "[object Object]".
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error && nonEmptyString(err.message)) return err.message;
  const text = wordsOf(err);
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
 * rely on. An `Error` with a message passes through unchanged; anything else
 * becomes a `WalletRequestError` with the wallet's words, if it gave any, and
 * its code (a JSON-RPC `error.code` first, then a top-level `code`). A user
 * rejection without words says so in `message`, so every page tells it as one.
 */
export function toWalletRequestError(err: unknown): Error {
  return err instanceof Error && wordsOf(err) !== null ? err : walletRequestErrorOf(err);
}

/** Like `toWalletRequestError`, for an answer known to come from the wallet: an `Error` is wrapped too. */
export function walletRequestErrorOf(err: unknown): WalletRequestError {
  const walletMessage = wordsOf(err);
  const code = rpcErrorCodeOf(err);
  const message = walletMessage === null && code === USER_REJECTION ? DECLINED_WITHOUT_WORDS : errorMessage(err);
  return new WalletRequestError(message, { code, walletMessage, cause: err });
}
