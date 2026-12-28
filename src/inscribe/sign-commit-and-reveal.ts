import { Observable, defer, switchMap } from 'rxjs';
import { hex } from '@scure/base';

import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import type { Network } from '../network.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { signsOutsideTheBrowser, type KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import type { InscribeBroadcastTransport, SignedFor } from './inscribe-package-broadcast.js';
import { type SentInscribePair, holdSigned, sendPair } from './inscribe-signed-pair.js';
import { keptBeforeExport } from './keep-before-export.js';
import type { KeptPair } from './keep-pair.js';
import { tellSetAside, type SetAside } from './set-aside.js';

/** What the wallet is asked for first when a reveal needs its signature too. */
export type FirstSigned = 'commit' | 'reveal';

/**
 * A wallet outside the browser can send the commit by itself as soon as it has
 * signed it, and then only the reveal gets the inscription out of it. So it
 * signs the reveal first, and the commit is exported once that reveal is
 * stored. The commit's txid does not depend on its signature, so the reveal can
 * be signed before it. Every other wallet hands its signature to the page and
 * signs in the order the two are sent.
 */
export function firstSignedBy(walletType: KnownOrdinalWalletType): FirstSigned {
  return signsOutsideTheBrowser(walletType) ? 'reveal' : 'commit';
}

/** Has the wallet sign the commit and its own inputs of the reveal (parents, satpoints), then sends both. Cancelling either request leaves nothing on the network. */
export function signCommitAndRevealAndSend<F>(
  built: {
    commitPsbt: Uint8Array; commitTxid: string; commitAddress: string; fees: F;
    revealPsbt: Uint8Array;
    /** The reveal without the envelope leaf, which some wallets refuse; their signatures are merged into `revealPsbt`. */
    revealPsbtForWallet: Uint8Array;
    revealTxid: string;
    ephemeral: { privKey: Uint8Array };
  },
  args: {
    walletType: KnownOrdinalWalletType; paymentPublicKey: Uint8Array; paymentAddress: string; ordinalsAddress: string; network: Network; transport: InscribeBroadcastTransport;
    beforeSending?(commitIsOut: boolean): void;
    onAllSigned?(): void;
    onWalletAsked?(): void;
    beforeNextRequest?(): void;
    onCommitSigned?(signedCommitHex: string): void;
    onCommitHandedOut?(kept: InscribeHistoryEntry): void;
    onSetAside?(setAside: SetAside): void;
    onKeeper?(keep: (pair: KeptPair) => Promise<void>): void;
    contentId?: string;
    promptForSignedPsbt?(unsigned: { base64: string; hex: string }): Observable<string>;
  },
  /** The reveal's wallet inputs, 0..count-1, all Taproot key-path at the ordinals address, whose internal key is the ordinals x-only pubkey. */
  walletInputs: { ordinalsAddress: string; tapInternalKey: Uint8Array; count: number },
  /** One recipient per inscription. */
  recipients: readonly string[],
): Observable<SentInscribePair & { fees: F }> {
  return defer(() => {
    const signer = findSignerOrThrow(args.walletType);
    const first = firstSignedBy(args.walletType);
    const whose: SignedFor = { inscriptionCount: recipients.length, recipients, payer: args.paymentAddress, ordinalsAddress: args.ordinalsAddress, walletType: args.walletType, contentId: args.contentId, oneTimeKey: hex.encode(built.ephemeral.privKey) };
    const commit = holdSigned(args.onCommitSigned, first === 'commit' ? args.beforeNextRequest : undefined);
    const reveal = holdSigned(undefined, first === 'reveal' ? args.beforeNextRequest : undefined);

    args.onWalletAsked?.();
    const askForCommit = () => {
      if (first === 'reveal') tellSetAside(args, whose, reveal.take());
      return signer.signSingleFundingInput({
        psbtBytes: built.commitPsbt,
        paymentAddress: args.paymentAddress,
        paymentPublicKey: hex.encode(args.paymentPublicKey),
        network: args.network,
        broadcast: commit.broadcast,
        promptForSignedPsbt: first === 'reveal'
          ? keptBeforeExport(args, args.transport.history.storage, { ...built, revealHex: reveal.take() }, whose)
          : args.promptForSignedPsbt,
      });
    };
    const askForReveal = () => signer.signChildRevealParentInputs({
      psbtBytes: built.revealPsbtForWallet,
      finalizePsbtBytes: built.revealPsbt,
      ordinalsAddress: walletInputs.ordinalsAddress,
      ordinalsPublicKey: hex.encode(walletInputs.tapInternalKey),
      walletInputCount: walletInputs.count,
      network: args.network,
      broadcast: reveal.broadcast,
      promptForSignedPsbt: args.promptForSignedPsbt,
    });

    const [ask, askNext] = first === 'commit' ? [askForCommit, askForReveal] : [askForReveal, askForCommit];
    return ask().pipe(
      switchMap(askNext),
      switchMap(() => {
        if (first === 'commit') tellSetAside(args, whose, reveal.take());
        return sendPair(args.transport, built, commit.take(), reveal.take(), whose, args);
      }),
    );
  });
}
