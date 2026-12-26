import { EMPTY, Observable, defer, from, map, of } from 'rxjs';

import { type InscribeBroadcastTransport, type SignedFor, broadcastCommitAndReveal } from './inscribe-package-broadcast.js';
import { txidOf } from './wire-txid.js';

/*
 * Internal to the inscribe orchestrators and re-exported by no barrel: how they
 * collect signed transactions without sending them, and then send the pair.
 */

/** What every inscribe orchestrator reports once the pair is out. Never the key of the commit output: a page stores and shows this. */
export interface SentInscribePair {
  commitTxId: string;
  revealTxId: string;
  commitAddress: string;
  fees: unknown;
  /** The signed reveal when the browser could not keep the pair, otherwise null. Then this is the only copy. */
  unsavedRevealHex: string | null;
}

/**
 * A `broadcast` callback for the signers that sends nothing. It keeps the
 * signed wire hex and answers with its txid, so every wallet signature is in
 * hand before anything leaves the device. The hook is informational, so a
 * throw inside it is not allowed to abort a signing the user already approved.
 * `beforeNextRequest` runs before the hook, and its throw does end the flow.
 */
export function holdSigned(onSigned?: (signedHex: string) => void, beforeNextRequest?: () => void): {
  broadcast: (wireHex: string) => Observable<string>;
  take: () => string;
} {
  let held: string | null = null;
  return {
    broadcast: (wireHex: string) => {
      beforeNextRequest?.();
      held = wireHex;
      if (onSigned) {
        try { onSigned(wireHex); } catch { /* informational hook, see above */ }
      }
      return of(txidOf(wireHex));
    },
    take: () => {
      if (held === null) throw new Error('the signer finished without handing over a signed transaction');
      return held;
    },
  };
}

/** Keep and send an inscribe's signed commit and reveal, then report both txids. */
export function sendPair<B extends {
  commitAddress: string;
  fees: unknown;
}>(
  transport: InscribeBroadcastTransport,
  built: B,
  commitHex: string,
  revealHex: string,
  whose: SignedFor,
  hooks: { beforeSending?(commitIsOut: boolean): void; onAllSigned?(): void },
): Observable<SentInscribePair & { fees: B['fees'] }> {
  // The page listens here. An error of its own must not keep a signed pair from being checked, stored and sent, so it
  // gets a subscription of its own: RxJS throws what nobody handles there in a task of its own, where the page's error
  // handler sees it.
  defer(() => { hooks.onAllSigned?.(); return EMPTY; }).subscribe();
  const commitTxId = txidOf(commitHex);
  const revealTxId = txidOf(revealHex);
  return from(broadcastCommitAndReveal(transport, {
    commitHex,
    revealHex,
    commitTxId,
    revealTxId,
    commitAddress: built.commitAddress,
    ...whose,
  }, hooks.beforeSending && ((commitIsOut) => hooks.beforeSending?.(commitIsOut)))).pipe(
    map(({ kept }) => ({
      commitTxId,
      revealTxId,
      commitAddress: built.commitAddress,
      fees: built.fees,
      unsavedRevealHex: kept ? null : revealHex,
    })),
  );
}

