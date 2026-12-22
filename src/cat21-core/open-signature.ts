import { NO_TX_FAILURE, WALLET_LEFT, WALLET_LEFT_UNPUBLISHED } from '../cat21-broadcast/tx-failure-message.js';
import type { WalletIdentityFields } from '../wallet/wallet-identity.js';
import { dropWalletWaiting } from '../wallet/wallet-waiting.js';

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

/** The wallet was disconnected or switched before it signed. The message is the sentence for the person. */
export class WalletLeftError extends Error {
  constructor(result: 'sent' | 'published') {
    super(result === 'sent' ? WALLET_LEFT : WALLET_LEFT_UNPUBLISHED);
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

/** What every snapshot of an orchestrator that signs carries. */
export interface OpenSignatureFields {
  /**
   * The sentence to show while the wallet that was asked is disconnected or
   * switched and its answer is still open, next to a button that calls
   * `abandonSignature()`; otherwise `null`. The executing state (`minting`, `transferring`, ...) stays until
   * the result, whatever happens to the wallet.
   */
  requestLeftOpen: string | null;
}

export class OpenSignature {
  private open: { wallet: WalletIdentityFields; sending: boolean; disconnected: boolean; abandon: (err: WalletLeftError) => void } | null = null;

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
   * that is gone.
   */
  async run<T>(
    wallet: WalletIdentityFields,
    work: (beforeSending: (alreadyOut?: boolean) => void, beforeNextRequest: () => void) => Promise<T>,
  ): Promise<T> {
    if (!stillConnected(this.connected(), wallet)) throw new WalletLeftError(this.result);
    let abandon!: (err: WalletLeftError) => void; // why: the Promise constructor runs its executor at once
    const abandoned = new Promise<never>((_resolve, reject) => { abandon = reject; });
    const mine = { wallet, sending: false, disconnected: false, abandon };
    this.open = mine;
    const assertOpen = () => {
      if (this.open !== mine || !stillConnected(this.connected(), wallet)) throw new WalletLeftError(this.result);
    };
    try {
      return await Promise.race([
        work((alreadyOut = false) => {
          if (!alreadyOut) assertOpen();
          mine.sending = true;
        }, assertOpen),
        abandoned,
      ]);
    } finally {
      if (this.open === mine) this.open = null;
    }
  }

  /**
   * Ends a request whose wallet is gone, so a page is not held by a wallet that
   * never answers. A later signature is thrown away. Does nothing, and answers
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

  /**
   * A snapshot write as it may go through right now: while a request is open
   * its state and failure stand, and `requestLeftOpen` follows the wallet.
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
    const held = { ...next, requestLeftOpen };
    if (open) for (const field of ['state', ...Object.keys(NO_TX_FAILURE)]) delete (held as Record<string, unknown>)[field];
    return held;
  }
}
