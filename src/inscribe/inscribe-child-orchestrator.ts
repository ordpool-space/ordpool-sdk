import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { Observable, defer, map, throwError } from 'rxjs';

import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { Network } from '../network.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';

import {
  CreateChildInscribeTransactionsResult,
  createChildInscribeTransactions,
} from './inscription.service.helper.js';
import { ChildRevealParent } from './inscription-child-reveal.helper.js';
import { OrdEnvelopeField } from './inscription-envelope.js';
import type { InscriptionContentEncoding } from './inscribe-compression.helper.js';
import type { InscribeBroadcastTransport } from './inscribe-package-broadcast.js';
import type { KeptPair } from './keep-pair.js';
import type { SetAside } from './set-aside.js';
import { signCommitAndRevealAndSend } from './sign-commit-and-reveal.js';
import { assertBuiltInscribeConsented, type ActionInputsChecked } from './inscribe-orchestrator.js';

/**
 * Public orchestrator for the ord parent/child (provenance) inscribe.
 * Composes builder + signer + broadcast for Path 2/3:
 *
 *   1. `createChildInscribeTransactions` — commit PSBT + a CHILD reveal
 *      PSBT (parent input unsigned, commit input ephemeral-finalized).
 *   2. `signCommitAndRevealAndSend`: the wallet signs the commit's funding
 *      input and the reveal's PARENT input (index 0, the ordinals key that
 *      owns the parent); the commit input (index 1) is already witnessed.
 *      Then the pair is validated and sent as a package, so cancelling
 *      either request leaves nothing on the network.
 *
 * The parent inscription is spent (proving control) and returned to the
 * wallet, and the child is created with the `parent` tag — which is what
 * makes ord recognise the provenance link. See
 * `inscription-child-reveal.helper.ts` for the topology + safety.
 */
export interface InscribeChildAndBroadcastArgs {
  paymentOutput: TxnOutput;
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  /** See `InscribeAndBroadcastArgs.ordinalsAddress`. */
  ordinalsAddress: string;
  /** Where the CHILD inscription lands. */
  recipientAddress: string;
  body: Uint8Array;
  contentType?: string;
  envelopeFields?: ReadonlyArray<OrdEnvelopeField>;
  feeRatePerVbyte: number;
  walletType: KnownOrdinalWalletType;
  tip?: { address: string; value: number };
  note?: string;
  contentEncoding?: InscriptionContentEncoding;
  pointer?: number;
  metadata?: Uint8Array;
  metaprotocol?: string;
  delegate?: string;
  rune?: bigint;
  properties?: Uint8Array;
  propertyEncoding?: 'br';
  /**
   * Tag push-encoding choice. `false` (default) = data push (ord-standard,
   * charm-free); `true` = pushnum for tags 1–16 (1 byte smaller, ord's
   * `vindicated` charm). See `createInscribeTransactions`.
   */
  minimalTagPush?: boolean;
  /** The parent inscription id (`<txid>i<index>`) — the `parent` tag. */
  parentInscriptionId: string;
  /**
   * The parent inscription's CURRENT UTXO (spent by the reveal) + where it
   * returns. For the in-wallet case both belong to the connected wallet;
   * `parentUtxo.returnAddress` is the ordinals address the wallet signs at.
   */
  parentUtxo: ChildRevealParent;
  network: Network;
  /** See `InscribeAndBroadcastArgs.actionInputs`: what sits on the funding coin's sat the child goes onto, and the confirmations. */
  actionInputs: ActionInputsChecked;
  /** Where the signed pair goes; see `InscribeAndBroadcastArgs.transport`. */
  transport: InscribeBroadcastTransport;
  /** See `InscribeAndBroadcastArgs.beforeSending`. */
  beforeSending?(commitIsOut: boolean): void;
  /** See `InscribeAndBroadcastArgs.onAllSigned`. */
  onAllSigned?(): void;
  /** See `InscribeAndBroadcastArgs.onWalletAsked`. */
  onWalletAsked?(): void;
  /** See `InscribeAndBroadcastArgs.beforeNextRequest`. */
  beforeNextRequest?(): void;
  /** Fired with the wallet-signed commit hex, before anything is sent; see `InscribeAndBroadcastArgs.onCommitSigned`. */
  onCommitSigned?(signedCommitHex: string): void;
  /** See `InscribeAndBroadcastArgs.onCommitHandedOut`. */
  onCommitHandedOut?(kept: InscribeHistoryEntry): void;
  /** See `InscribeAndBroadcastArgs.onSetAside`. */
  onSetAside?(setAside: SetAside): void;
  /** See `InscribeAndBroadcastArgs.onKeeper`. */
  onKeeper?(keep: (pair: KeptPair) => Promise<void>): void;
  /** See `InscribeAndBroadcastArgs.contentId`. */
  contentId?: string;
  promptForSignedPsbt?(unsigned: { base64: string; hex: string }): Observable<string>;
}

export interface InscribeChildAndBroadcastResult {
  commitTxId: string;
  revealTxId: string;
  /** The child's inscription id (`<revealTxId>i0`). */
  childInscriptionId: string;
  commitAddress: string;
  fees: CreateChildInscribeTransactionsResult['fees'];
}

/* jscpd:ignore-start -- the child-inscription reveal orchestration mirrors the standard
   inscribe-orchestrator reveal flow (build, collect wallet signatures, testmempoolaccept,
   submitpackage) because both must do the same validated-pair dance; child adds the
   parent link. Deliberately parallel per the typed-triple rule, marked not extracted. */
export function inscribeChildAndBroadcast(
  args: InscribeChildAndBroadcastArgs,
): Observable<InscribeChildAndBroadcastResult> {
  return defer(() => {
    let built: CreateChildInscribeTransactionsResult;
    try {
      built = createChildInscribeTransactions({
        paymentOutput: args.paymentOutput,
        paymentPublicKey: args.paymentPublicKey,
        paymentAddress: args.paymentAddress,
        recipientAddress: args.recipientAddress,
        body: args.body,
        contentType: args.contentType,
        envelopeFields: args.envelopeFields,
        feeRatePerVbyte: args.feeRatePerVbyte,
        walletType: args.walletType,
        tip: args.tip,
        note: args.note,
        contentEncoding: args.contentEncoding,
        pointer: args.pointer,
        metadata: args.metadata,
        metaprotocol: args.metaprotocol,
        delegate: args.delegate,
        rune: args.rune,
        properties: args.properties,
        propertyEncoding: args.propertyEncoding,
        minimalTagPush: args.minimalTagPush,
        parentInscriptionId: args.parentInscriptionId,
        parentUtxo: args.parentUtxo,
        network: args.network,
      });
      // The parent returns home whole; the check is for the funding coin's sat.
      assertBuiltInscribeConsented(built, args, [args.parentUtxo.utxo.scriptPubKey]);
    } catch (err) {
      return throwError(() => err);
    }

    return signCommitAndRevealAndSend(
      built, args, { ordinalsAddress: args.parentUtxo.returnAddress, tapInternalKey: args.parentUtxo.utxo.tapInternalKey, count: 1 }, [args.recipientAddress],
    ).pipe(
      map((result) => ({ ...result, childInscriptionId: `${result.revealTxId}i0` })),
    );
  });
}
/* jscpd:ignore-end */
