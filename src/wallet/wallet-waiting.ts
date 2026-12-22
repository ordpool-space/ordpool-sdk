import { BehaviorSubject, Observable } from 'rxjs';

import { KnownOrdinalWallets } from './known-ordinal-wallets.js';
import type { KnownOrdinalWalletType } from './wallet.service.types.js';

/**
 * The notice for a signature request the wallet has not answered.
 *
 * An open window and a request the wallet swallowed look the same to the page
 * (`signers/request-spacing.ts`), so after `WALLET_WAITING_AFTER_MS` the page
 * says how to go on. It is a notice and no time limit: the request stays open,
 * a late answer is processed as usual, and the notice goes away with it.
 */

/** How long a signature request may go unanswered before the notice appears. */
export const WALLET_WAITING_AFTER_MS = 60_000;

export interface WalletWaiting {
  walletType: KnownOrdinalWalletType;
  /** The sentence to show, complete. */
  text: string;
}

/** What the wallet was asked to sign. */
export type WalletRequestKind = 'transaction' | 'message';

/**
 * Every flow of the SDK signs everything before it sends anything, so while a
 * transaction signature is open nothing has been sent and starting again costs
 * nothing. A message signature can be asked for at any time, also after a page
 * sent something, so its sentence makes no claim about that.
 */
function waitingText(type: KnownOrdinalWalletType, kind: WalletRequestKind): string {
  const { label } = KnownOrdinalWallets[type];
  const sentence = `Still waiting for ${label}. If no ${label} window is open, reload this page and start again.`;
  return kind === 'transaction' ? `${sentence} Nothing has been sent.` : sentence;
}

const waiting = new BehaviorSubject<WalletWaiting | null>(null);
/** Identifies the latest request: an older one neither shows nor clears its notice. */
let latest: symbol | null = null;

/**
 * The notice to show right now, or null. One for the whole page, whichever
 * flow asked for the signature: subscribe once, next to the signing buttons.
 */
export const walletWaiting$: Observable<WalletWaiting | null> = waiting.asObservable();

/**
 * Marks a request as sent to the wallet and returns the function that marks it
 * answered. Call that before anything is done with the answer, so the notice
 * is gone before a transaction is sent.
 */
export function noteWalletRequest(type: KnownOrdinalWalletType, kind: WalletRequestKind): () => void {
  const request = Symbol(type);
  latest = request;
  waiting.next(null);
  const timer = setTimeout(() => {
    if (latest === request) waiting.next({ walletType: type, text: waitingText(type, kind) });
  }, WALLET_WAITING_AFTER_MS);
  return () => {
    clearTimeout(timer);
    if (latest !== request) return;
    latest = null;
    waiting.next(null);
  };
}

/** Takes the notice away for a request whose answer is not used any more. */
export function dropWalletWaiting(): void {
  latest = null;
  waiting.next(null);
}

/** Sends a request that answers with a promise, with the notice around it. What `send` throws or answers reaches the caller unchanged. */
export function askWallet<T>(type: KnownOrdinalWalletType, kind: WalletRequestKind, send: () => Promise<T>): Promise<T> {
  const answered = noteWalletRequest(type, kind);
  try {
    return send().then(
      (answer) => { answered(); return answer; },
      (err: unknown) => { answered(); throw err; },
    );
  } catch (err) {
    // No request went out, for example without the wallet's provider.
    answered();
    throw err;
  }
}
