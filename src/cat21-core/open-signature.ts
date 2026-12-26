import { defer, firstValueFrom, from, Observable, Subscription, take } from 'rxjs';

import { describeTxFailure, NO_TX_FAILURE, WALLET_LEFT, WALLET_LEFT_UNPUBLISHED } from '../cat21-broadcast/tx-failure-message.js';
import { errorMessage, WalletRequestError } from '../wallet/wallet-error.js';
import type { WalletIdentityFields } from '../wallet/wallet-identity.js';
import { WalletNotConnectedError } from '../wallet/wallet-not-connected.js';
import { dropWalletWaiting } from '../wallet/wallet-waiting.js';
import { signsOutsideTheBrowser } from '../wallet/wallet.service.types.js';

/**
 * The time between a click and its result, for every orchestrator that asks
 * the wallet to sign.
 *
 * The page may lose its wallet meanwhile: disconnected, or another account.
 * Then it shows something else than what the person is asked to sign, so a
 * signature that still arrives is thrown away. What counts is the wallet that
 * is connected when the signature is there, not whether it changed on the way:
 * some wallets announce a change that is none, and somebody who switched back
 * is where they were. Once the first transaction is on its way, nothing is
 * thrown away any more and the result is reported whatever the page shows.
 */

/**
 * The wallet was disconnected or switched before it signed. The message is the
 * sentence for the person; `cause` is the wallet's own refusal when it gave one.
 */
export class WalletLeftError extends Error {
  constructor(result: 'sent' | 'published', options?: { cause?: unknown }) {
    super(result === 'sent' ? WALLET_LEFT : WALLET_LEFT_UNPUBLISHED, options);
    this.name = 'WalletLeftError';
  }
}

/** For the page while the wallet that was asked is gone and may still show the request. */
export const REQUEST_LEFT_OPEN = {
  disconnected: 'You disconnected the wallet while it was asked to sign. If it still shows the request, reject it there.',
  switched: 'You switched accounts while the wallet was asked to sign. If it still shows the request, reject it there.',
  otherWallet: 'You connected another wallet while the first one was asked to sign. If the first one still shows the request, reject it there.',
} as const;

/** A public key's x coordinate in lower case; wallets report the same key with and without its prefix byte. */
function keyX(key: string | null | undefined): string {
  const k = (key ?? '').toLowerCase();
  return k.length > 64 ? k.slice(2, 66) : k;
}

/**
 * Whether `now` is the wallet that was asked: the same wallet with the same two
 * addresses. A key counts only when both sides report one, so a wallet that
 * reports its key differently after a reconnect keeps its valid signature.
 */
function stillConnected(now: WalletIdentityFields | null, asked: WalletIdentityFields): boolean {
  const sameKey = (a: string | null | undefined, b: string | null | undefined) => !a || !b || keyX(a) === keyX(b);
  return now !== null
    && (now.type ?? '') === (asked.type ?? '')
    && (now.ordinalsAddress ?? '') === (asked.ordinalsAddress ?? '')
    && (now.paymentAddress ?? '') === (asked.paymentAddress ?? '')
    && sameKey(now.ordinalsPublicKey, asked.ordinalsPublicKey)
    && sameKey(now.paymentPublicKey, asked.paymentPublicKey);
}

/** Whether the wallet itself refused the request. A check of the SDK that failed is no answer of the wallet. */
function refusedByWallet(err: unknown): boolean {
  return err instanceof WalletRequestError || describeTxFailure(errorMessage(err)).code === 'wallet-declined';
}

/** What every snapshot of an orchestrator that signs carries. */
export interface OpenSignatureFields {
  /**
   * The sentence to show while the wallet that was asked is disconnected or
   * switched and its answer is still open, next to a button that calls
   * `abandonSignature()`; otherwise `null`. The executing state (`minting`, `transferring`, ...) stays until
   * the result, whatever happens to the wallet.
   */
  requestLeftOpen: string | null;
  /**
   * Whether the wallet has signed everything this attempt needs and the result
   * is on its way: from the last signature, so already while the node checks
   * the transactions, until the result. `false` while a signature is missing,
   * while `requestLeftOpen` says something, and for an abandoned attempt, whose
   * late signature changes nothing here.
   */
  isSigned: boolean;
}

/** What `work` calls right before the first thing leaves; see `OpenSignature.run`. */
export type BeforeSending = (alreadyOut?: boolean) => void;

export class OpenSignature {
  private open: { wallet: WalletIdentityFields; sending: boolean; signed: boolean; disconnected: boolean; abandon: (err: WalletLeftError) => void } | null = null;

  constructor(
    private readonly connected: () => WalletIdentityFields | null,
    private readonly result: 'sent' | 'published' = 'sent',
  ) {}

  /**
   * Runs `work`, everything from the click to the result, for `wallet`; refused
   * when that is not the connected wallet any more. `work` calls the function it is given right
   * before the first thing leaves (a transaction, a stored pair, a bid handed
   * out): it throws when the wallet is not the connected one any more or the
   * request was abandoned. `alreadyOut` is for a retry whose first transaction
   * is on the network: it only marks that there is no way back.
   * `beforeNextRequest` is for work that asks the wallet more than once: it
   * throws under the same conditions, so no further request opens for a wallet
   * that is gone. `allSigned` is for work that still checks something between
   * the last signature and `beforeSending`: it marks `isSigned` and never
   * throws, because that check also finds a transaction the wallet sent itself.
   */
  async run<T>(
    wallet: WalletIdentityFields,
    work: (beforeSending: BeforeSending, beforeNextRequest: () => void, allSigned: () => void) => Promise<T>,
  ): Promise<T> {
    return firstValueFrom(this.run$(wallet, (...marks) => from(work(...marks))));
  }

  /**
   * `run` for a page that works with Observables: the same promises, started
   * by the subscription. The first value of `work` is the result; the request
   * is closed before that value or an error is handed on, so a snapshot written
   * for it goes through.
   *
   * A refusal of a wallet that is not the connected one any more comes out as
   * `WalletLeftError`, because trying again would not ask that wallet. It stays
   * as it is once something is on its way, and for a wallet outside the browser,
   * which may have sent what it was given. The refusal is read from the wallet's
   * own error, so `work` hands that on as it is; a page puts its own sentence
   * around the result of `run$`, never inside `work`.
   *
   * Unsubscribing before `beforeSending` ends the request like nobody asked:
   * `work` is unsubscribed and a late signature sends nothing. Unsubscribing
   * after it does not stop `work`, because a cancelled request can still have
   * reached the server: it runs to its result, and the request stays open until
   * then. Nobody is told that result, so whatever must happen with it belongs
   * into `work`.
   */
  run$<T>(
    wallet: WalletIdentityFields,
    work: (beforeSending: BeforeSending, beforeNextRequest: () => void, allSigned: () => void) => Observable<T>,
  ): Observable<T> {
    return new Observable<T>((page) => {
      if (!stillConnected(this.connected(), wallet)) {
        page.error(new WalletLeftError(this.result));
        return undefined;
      }
      const mine = { wallet, sending: false, signed: false, disconnected: false, abandon: (err: WalletLeftError) => page.error(err) };
      this.open = mine;
      const close = () => { if (this.open === mine) this.open = null; };
      const assertOpen = () => {
        if (this.open !== mine || !stillConnected(this.connected(), wallet)) throw new WalletLeftError(this.result);
      };
      const running = new Subscription();
      page.add(() => {
        if (mine.sending) return;
        close();
        running.unsubscribe();
      });
      running.add(defer(() => work((alreadyOut = false) => {
        if (!alreadyOut) assertOpen();
        mine.sending = true;
        mine.signed = true;
      }, assertOpen, () => { mine.signed = true; })).pipe(take(1)).subscribe({
        next: (result) => { close(); page.next(result); },
        error: (err: unknown) => {
          // A wallet that does not know the site is forgotten before its error gets here.
          // Its own sentence stands, unless another wallet is connected by now.
          const refused = refusedByWallet(err) || (err instanceof WalletNotConnectedError && this.connected() !== null);
          const left = !mine.sending && !signsOutsideTheBrowser(wallet.type) && !stillConnected(this.connected(), wallet) && refused;
          close();
          page.error(left ? new WalletLeftError(this.result, { cause: err }) : err);
        },
        complete: () => { close(); page.complete(); },
      }));
      return undefined;
    });
  }

  /**
   * Ends a request whose wallet is gone, so a page is not held by a wallet that
   * never answers. The work of `run$` is unsubscribed, and a later signature is thrown away. Does nothing, and answers
   * `false`, without an open request, with its wallet still connected, or once
   * something is on its way.
   */
  abandon(): boolean {
    const open = this.open;
    if (!open || open.sending || stillConnected(this.connected(), open.wallet)) return false;
    this.open = null;
    dropWalletWaiting();
    open.abandon(new WalletLeftError(this.result));
    return true;
  }

  /** Whether a wallet request, or the sending after it, is still running. */
  get isOpen(): boolean {
    return this.open !== null;
  }

  /**
   * A snapshot write as it may go through right now: while a request is open
   * its state and failure stand, and `requestLeftOpen` and `isSigned` follow it.
   */
  hold<T extends object>(next: T): T & OpenSignatureFields {
    const open = this.open;
    const connected = this.connected();
    // Whoever disconnected and then connected another account did disconnect.
    if (open && !connected) open.disconnected = true;
    const left = open !== null && !open.sending && !stillConnected(connected, open.wallet);
    let requestLeftOpen: string | null = null;
    if (left) {
      const otherWallet = connected !== null && connected.type !== open.wallet.type;
      requestLeftOpen = REQUEST_LEFT_OPEN[otherWallet ? 'otherWallet' : open.disconnected ? 'disconnected' : 'switched'];
    }
    const held = { ...next, requestLeftOpen, isSigned: open !== null && open.signed && !left };
    if (open) for (const field of ['state', ...Object.keys(NO_TX_FAILURE)]) delete (held as Record<string, unknown>)[field];
    return held;
  }
}
