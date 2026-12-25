import { WalletRequestError, walletRequestErrorOf } from './wallet-error.js';

/**
 * What a page says when a wallet did not connect.
 *
 * Only the wallet's own words and the sentences below reach a person. Every
 * other error of a connect names a provider object or a data shape and is for
 * the log, so a connector marks what it knows: `askWallet` for an answer of the
 * wallet, `WalletConnectError` for a sentence of the SDK.
 */

/** A connect that failed for a reason the SDK can name to a person. `message` is that reason. */
export class WalletConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WalletConnectError';
  }
}

/** Asks the wallet during a connect: whatever it rejects with becomes a `WalletRequestError` with its words. */
export async function askWallet<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    throw walletRequestErrorOf(err);
  }
}

/** The longest text of a wallet a page shows; a wallet's message has no limit of its own. */
const WALLET_WORDS_MAX = 200;

/** Foreign text as one line: no control or direction characters, a limited length. */
function oneLine(words: string): string {
  const line = Array.from(words.replace(/[\p{C}\s]+/gu, ' ').trim());
  return line.length > WALLET_WORDS_MAX ? `${line.slice(0, WALLET_WORDS_MAX - 1).join('').trimEnd()}…` : line.join('');
}

/** Errors JavaScript itself throws, read by name because a wallet's come from another realm. Their text describes code. */
const SCRIPT_ERRORS = new Set(['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError']);

function reasonOf(err: unknown): string {
  if (err instanceof WalletConnectError) return err.message;
  if (!(err instanceof WalletRequestError) || SCRIPT_ERRORS.has((err.cause as Error | undefined)?.name ?? '')) return '';
  return oneLine(err.walletMessage ?? '');
}

/**
 * The sentence for an error of `WalletService.connectWallet`, complete and as
 * plain text: show it as it is, never as HTML. The error itself belongs in the log.
 */
export function connectFailureText(err: unknown): string {
  if (err instanceof WalletRequestError && err.declined) return 'You declined the connection in your wallet.';
  const reason = reasonOf(err);
  return reason === '' ? 'Connection failed.' : `Connection failed: ${reason}`;
}
