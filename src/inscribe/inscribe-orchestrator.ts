import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { Observable, defer, from, map, of, switchMap, throwError } from 'rxjs';
import type { InscriptionPropertiesInput } from './inscription-properties.js';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { findSignerOrThrow } from '../wallet/signers/index.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { Network, toScureNetwork } from '../network.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';

import {
  CreateInscribeTransactionsResult,
  createInscribeTransactions,
} from './inscription.service.helper.js';
import type { InscriptionContentEncoding } from './inscribe-compression.helper.js';
import type { InscribeSatSource } from './inscription-commit.helper.js';
import { createBatchChildInscribeTransactions, createBatchInscribeTransactions } from './inscription-batch.helper.js';
import type {
  BatchParent,
  CreateBatchChildInscribeTransactionsResult,
  CreateBatchInscribeTransactionsArgs,
  CreateBatchInscribeTransactionsResult,
} from './inscription-batch.helper.js';
import { OrdEnvelopeField } from './inscription-envelope.js';
import type { InscribeBroadcastTransport } from './inscribe-package-broadcast.js';
import { keptBeforeExport } from './keep-before-export.js';
import { holdSigned, sendPair } from './inscribe-signed-pair.js';
import type { KeptPair } from './keep-pair.js';
import { RevealRemaker } from './reveal-remaker.js';
import { tellSetAside, type SetAside } from './set-aside.js';
import { signCommitAndRevealAndSend } from './sign-commit-and-reveal.js';
import { assertInscribeConsented, inscribeConsentContext, inscribeFlowOf, type InscribeLeaving } from './inscribe-asset-consent.js';
import type { AssetConsent } from '../cat21-core/asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';

/**
 * Public orchestrator for the inscribe operation. Build commit +
 * reveal, ask the user's wallet to sign the commit's funding input
 * via the operation-named `signSingleFundingInput`, then send both
 * txs together and return the txids.
 *
 * # Why one entry point, no signingMap
 *
 * The inscribe commit has a single input at `paymentAddress`,
 * SIGHASH_ALL — same topology as a cat21 mint. The signer's
 * `signSingleFundingInput` enforces that shape; the consumer cannot
 * pass a signingMap that asks for anything else.
 *
 * # Bearer key
 *
 * Anyone holding the ephemeral private key controls the commit output,
 * and with it the inscribed sat, until that output is spent. So neither
 * the result nor an error carries it: both end up in page state, logs
 * and the answer to an agent. It is stored with the signed pair in the
 * wallet history, for as long as the amount could still need it. The signed reveal needs no key to be sent
 * again. Only the pure builders (`createInscribeTransactions` and its
 * siblings) return the key; see the module doc of
 * `inscription.service.helper.ts`.
 *
 * # Broadcast model
 *
 * Every signature is collected first: the signers' `broadcast` callback
 * only keeps the signed bytes. Nothing is sent until the commit AND the
 * reveal are signed, and then `broadcastCommitAndReveal` validates the
 * pair with `testmempoolaccept` before submitting it as a package. A
 * commit can therefore never go out ahead of a reveal that is refused,
 * or ahead of a second wallet prompt the user cancels.
 * See `inscribe-package-broadcast.ts`.
 */
export interface InscribeAndBroadcastArgs {
  walletType: KnownOrdinalWalletType;
  paymentOutput: TxnOutput;
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  /**
   * The ordinals address of the connected wallet. It is stored with the signed
   * pair: if the inscription becomes impossible, the amount set aside for it
   * goes there when a cat, an inscription or anything else sits on it.
   *
   * SECURITY: only from the wallet connection, never from a request, an intent
   * or user input. The operation gate refuses an intent that carries it.
   */
  ordinalsAddress: string;
  recipientAddress: string;
  /** Body bytes. Omit for a delegate-only inscription (needs `delegate`). */
  body?: Uint8Array;
  contentType?: string;
  envelopeFields?: ReadonlyArray<OrdEnvelopeField>;
  feeRatePerVbyte: number;
  /** sat/vB fee rate of the commit, ord's `--commit-fee-rate`. Default `feeRatePerVbyte`. */
  commitFeeRatePerVbyte?: number;
  /** Allow a reveal above `MAX_STANDARD_TX_WEIGHT`, ord's `--no-limit`. */
  noLimit?: boolean;
  /**
   * Optional tip output appended at vout[1] of the reveal. SDK
   * ships no default address — consumers wire their own. See
   * `createInscribeTransactions` for the full semantic.
   */
  tip?: { address: string; value: number };
  /** Postage for the inscription output, ord's `--postage`. Default 546. */
  postageSats?: number;
  /** Optional Tag::Note (0x0f) watermark string. */
  note?: string;
  /**
   * Optional body-encoding hint ('gzip', or 'br' for a caller-supplied
   * brotli body). Body must already be compressed; this flag only emits
   * the envelope tag.
   */
  contentEncoding?: InscriptionContentEncoding;
  /**
   * Optional pointer (tag 0x02) sat offset. Must be < 546 given this
   * builder's single-output reveal topology. See
   * `createInscribeTransactions` for the full caveat.
   */
  pointer?: number;
  /**
   * Optional CBOR metadata (tag 0x05). Pass pre-encoded bytes
   * (`encodeCborDeterministic`); chunked automatically over 520 bytes.
   */
  metadata?: Uint8Array;
  /** Optional metaprotocol identifier (tag 0x07), emitted as UTF-8. */
  metaprotocol?: string;
  /**
   * Optional delegate inscription id (`<txid>i<index>`, tag 0x0b).
   * Functional (no extra tx topology): ord serves the delegate's
   * content. Canonical shape is an empty `body`.
   */
  delegate?: string;
  /**
   * Optional rune-name commitment (tag 0x0d) as the rune's u128 value,
   * emitted as minimal little-endian bytes.
   */
  rune?: bigint;
  /**
   * Optional CBOR properties (tag 0x11): gallery + attributes. Pass
   * pre-encoded bytes (`encodeCborDeterministic`); chunked over 520.
   */
  properties?: Uint8Array;
  /**
   * Gallery, typed: inscription ids or `{ id, title }` items. ord's
   * `--gallery`. Encoded into tag 0x11 exactly as ord does. Mutually
   * exclusive with raw `properties`.
   */
  gallery?: InscriptionPropertiesInput['gallery'];
  /** Title, ord's `--title`. Mutually exclusive with raw `properties`. */
  title?: string;
  /** Traits, in order (a batchfile's `traits:`). Mutually exclusive with raw `properties`. */
  traits?: InscriptionPropertiesInput['traits'];
  /**
   * Inscribe onto the sat at this offset within `paymentOutput`, ord's
   * `--satpoint` (see `CreateInscribeTransactionsArgs.satOffset`).
   */
  satOffset?: number;
  /**
   * Inscribe onto a sat in a UTXO other than `paymentOutput`, e.g. a rare
   * sat at the ordinals address (see `CreateInscribeTransactionsArgs.satSource`).
   * The wallet then signs the commit with the transfer topology: input 0 at
   * the ordinals address, the funding at input 1.
   */
  satSource?: InscribeSatSource;
  /**
   * A second payment UTXO for a chosen sat less than a dust limit into its
   * UTXO (see `CreateInscribeTransactionsArgs.paddingUtxo`). The wallet then
   * signs the commit through `signPaddedSatCommit`.
   */
  paddingUtxo?: TxnOutput;
  /**
   * What leaves with the coins the action spends for its own sake
   * (`readActionInputs`), what already sits on the funding coin's sat the
   * inscription goes onto (`readFundingLanding`), and the person's
   * confirmations of it. The built commit and reveal are checked against it
   * before the wallet is asked to sign (`assertInscribeConsented`); an empty
   * `leavings` says every coin was read and nothing leaves.
   */
  actionInputs: ActionInputsChecked;
  /**
   * Compress `gallery`/`title` as ord's `--compress` does (see
   * `CreateInscribeTransactionsArgs.compressProperties`). Load the brotli
   * wasm first; `compressLikeOrd` on the body does that.
   */
  compressProperties?: boolean;
  /** Optional properties-encoding hint (tag 0x13); only with `properties`. */
  propertyEncoding?: 'br';
  /**
   * How ord tag numbers are pushed into the reveal tapscript. `false`
   * (default) = 2-byte data push, matching ord's own wallet (charm-free).
   * `true` = 1-byte pushnum for tags 1–16, saving a byte per tag at the
   * cost of ord's `vindicated` charm. Everything else identical. See
   * `createInscribeTransactions`.
   */
  minimalTagPush?: boolean;
  network: Network;
  /**
   * Where the signed pair goes. Required: there is no sequential
   * fallback, because sending the commit alone is how funds get stuck.
   * Usually `esploraInscribeTransport([<your electrs /api base>], { history })`.
   */
  transport: InscribeBroadcastTransport;
  /**
   * Called once both transactions are signed and checked, right before the
   * pair is stored and sent; a throw means nothing is stored or sent.
   * `commitIsOut` says that an earlier attempt sent the commit already: then
   * the reveal follows in any case.
   */
  beforeSending?(commitIsOut: boolean): void;
  /** Called once every signature of the wallet is in hand, before the pair is checked and stored. What it throws is reported on its own and stops nothing. */
  onAllSigned?(): void;
  /** Called right before a wallet is asked to sign. An error until then says that no wallet was asked. */
  onWalletAsked?(): void;
  /**
   * Called when the wallet signs twice (the reveal spends parents or satpoints),
   * between the two requests; a throw means the second is not made, and nothing
   * is stored or sent. `firstSignedBy` says which one comes first.
   */
  beforeNextRequest?(): void;
  /**
   * Optional hook fired when the wallet-signed commit hex is in hand,
   * before anything is sent (for example to advance a "step 2 of 2"
   * indicator). It cannot change the flow, so it is no place to store
   * anything: a throw inside it is dropped, and the reveal may still be
   * unsigned. The signed pair is kept through `transport.history`.
   */
  onCommitSigned?(signedCommitHex: string): void;
  /**
   * Called when a wallet outside the browser is given the commit to sign. From
   * then on it can send it by itself, so nothing may be called unsent any more
   * (`inscribeSentNothing`). Never called for a wallet in the browser. `kept`
   * is the entry the wallet history holds from now on.
   */
  onCommitHandedOut?(kept: InscribeHistoryEntry): void;
  /**
   * Called before the wallet is asked, with what can make the second
   * transaction again if the first one is replaced; for the page's list
   * (`NewOpenSend.remaker`). Never called when the wallet signs the second one
   * too, or when a sat was chosen: then the person has to look at it again.
   */
  onRemaker?(remaker: RevealRemaker): void;
  /**
   * Called before anything can leave, with what signs for the amount set aside
   * for the second transaction; for the page's list (`NewOpenSend.wayBack`).
   */
  onSetAside?(setAside: SetAside): void;
  /** Called with it: stores the signed pair with its key later, when the browser could not before it went out (`NewOpenSend.store`). */
  onKeeper?(keep: (pair: KeptPair) => Promise<void>): void;
  /** What is inscribed (`inscribeContentId`), kept with the pair. */
  contentId?: string;
  /**
   * Watch-only signers (psbt-export) bridge to user-mediated signing.
   * Browser-wallet signers ignore it.
   */
  promptForSignedPsbt?(unsigned: { base64: string; hex: string }): Observable<string>;
}

export interface InscribeAndBroadcastResult {
  commitTxId: string;
  revealTxId: string;
  commitAddress: string;
  /** Final commit + reveal fees + vsizes (for UI display), of the pair as this call sent it. */
  fees: CreateInscribeTransactionsResult['fees'];
  /** The signed reveal when the browser could not keep the pair, otherwise null. Then this is the only copy. */
  unsavedRevealHex: string | null;
}

/** The single inscribe's commit and reveal, built from the engine's args: what it signs, and what a preview checks. */
export function createInscribeTransactionsOf(args: Omit<InscribeAndBroadcastArgs, 'transport' | 'actionInputs' | 'ordinalsAddress'>): CreateInscribeTransactionsResult {
  return createInscribeTransactions({
    paymentOutput: args.paymentOutput,
    paymentPublicKey: args.paymentPublicKey,
    paymentAddress: args.paymentAddress,
    recipientAddress: args.recipientAddress,
    body: args.body,
    contentType: args.contentType,
    envelopeFields: args.envelopeFields,
    feeRatePerVbyte: args.feeRatePerVbyte,
    commitFeeRatePerVbyte: args.commitFeeRatePerVbyte,
    noLimit: args.noLimit,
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
    postageSats: args.postageSats,
    satOffset: args.satOffset,
    satSource: args.satSource,
    paddingUtxo: args.paddingUtxo,
    gallery: args.gallery,
    title: args.title,
    traits: args.traits,
    compressProperties: args.compressProperties,
    propertyEncoding: args.propertyEncoding,
    minimalTagPush: args.minimalTagPush,
    network: args.network,
  });
}

export function inscribeAndBroadcast(
  args: InscribeAndBroadcastArgs,
): Observable<InscribeAndBroadcastResult> {
  return defer(() => {
    let built: CreateInscribeTransactionsResult;
    try {
      built = createInscribeTransactionsOf(args);
    } catch (err) {
      return throwError(() => err);
    }

    try {
      assertBuiltInscribeConsented(built, args, args.satSource ? [args.satSource.scriptPubKey] : []);
    } catch (err) {
      return throwError(() => err);
    }
    if (args.satSource !== undefined || args.paddingUtxo !== undefined) {
      return signMultiInputCommitAndBroadcast(built, args, [args.recipientAddress]);
    }
    return signAndBroadcast(built, args, [args.recipientAddress]);
  });
}

/**
 * The commits that carry more than the one funding input: a satSource ahead
 * of the funding input (the transfer topology: input 0 at the ordinals
 * address, the funding at 1, signed through `signTransfer`), and a padding
 * input in front of a sub-dust padding output (`signPaddedSatCommit`). The
 * signer derives the indexes from the method; then the pre-signed reveal
 * broadcasts.
 */
function signMultiInputCommitAndBroadcast(
  built: CreateInscribeTransactionsResult,
  args: SignAndBroadcastArgs & { satSource?: InscribeSatSource; paddingUtxo?: TxnOutput },
  /** One per inscription. */
  recipients: readonly string[],
): Observable<InscribeAndBroadcastResult> {
  const signer = findSignerOrThrow(args.walletType);
  const { commit, promptForSignedPsbt, send } = signedCommitOf(built, args, recipients);
  args.onWalletAsked?.();
  const signedCommit = args.paddingUtxo !== undefined
    ? signer.signPaddedSatCommit({
      psbtBytes: built.commitPsbt,
      paymentAddress: args.paymentAddress,
      ordinalsAddress: args.satSource?.address,
      network: args.network,
      broadcast: commit.broadcast,
      promptForSignedPsbt,
    })
    : signer.signTransfer({
      psbtBytes: built.commitPsbt,
      ordinalsAddress: (args.satSource as InscribeSatSource).address,
      paymentAddress: args.paymentAddress,
      fundingInputCount: 1,
      network: args.network,
      broadcast: commit.broadcast,
      promptForSignedPsbt,
    });
  return signedCommit.pipe(
    switchMap(send),
  );
}

/** What signing a commit needs beside the wallet when the reveal is signed already: where the signature goes, the export prompt, and sending both. */
function signedCommitOf(built: CreateInscribeTransactionsResult, args: SignAndBroadcastArgs, recipients: readonly string[]) {
  const commit = holdSigned(args.onCommitSigned);
  const whose = { inscriptionCount: recipients.length, recipients, payer: args.paymentAddress, ordinalsAddress: args.ordinalsAddress, walletType: args.walletType, contentId: args.contentId, oneTimeKey: hex.encode(built.ephemeral.privKey) };
  return {
    commit,
    whose,
    promptForSignedPsbt: keptBeforeExport(args, args.transport.history.storage, built, whose),
    send: () => sendPair(args.transport, built, commit.take(), built.revealHex, whose, args),
  };
}

/** The funding, signing and broadcast inputs every inscribe orchestrator shares. */
type SignAndBroadcastArgs = Pick<InscribeAndBroadcastArgs,
  'walletType' | 'paymentPublicKey' | 'paymentAddress' | 'ordinalsAddress' | 'network' | 'transport'
  | 'beforeSending' | 'onAllSigned' | 'onWalletAsked' | 'beforeNextRequest' | 'onCommitSigned' | 'onCommitHandedOut' | 'onRemaker' | 'onSetAside' | 'onKeeper' | 'contentId' | 'promptForSignedPsbt'>;

/**
 * Sign the commit's single funding input, then send it together with the
 * already-signed reveal. The same for one inscription and for a batch: both
 * have one commit input at `paymentAddress`.
 */
function signAndBroadcast(
  built: CreateInscribeTransactionsResult,
  args: SignAndBroadcastArgs & { satOffset?: number },
  /** One per inscription. */
  recipients: readonly string[],
): Observable<InscribeAndBroadcastResult> {
  const signer = findSignerOrThrow(args.walletType);
  const { commit, promptForSignedPsbt, send, whose } = signedCommitOf(built, args, recipients);
  if (args.satOffset === undefined) args.onRemaker?.(new RevealRemaker(built, whose, args.transport.history.storage));
  tellSetAside(args, whose, built.revealHex);

  args.onWalletAsked?.();
  return signer.signSingleFundingInput({
    psbtBytes: built.commitPsbt,
    paymentAddress: args.paymentAddress,
    // Pubkey enables the SDK's wallet-side-address shim so
    // Unisat/Wizz/OKX see their MAINNET address in `toSignInputs`
    // even when the app carries a bcrt address on regtest. Native-
    // regtest wallets (Xverse/Cat21/Alby) get the app address
    // unchanged. See src/wallet/network-address-shim.ts.
    paymentPublicKey: hex.encode(args.paymentPublicKey),
    network: args.network,
    broadcast: commit.broadcast,
    promptForSignedPsbt,
  }).pipe(
    switchMap(send),
  );
}

/** Args for {@link inscribeBatchAndBroadcast}: the batch builder's inputs plus signing and broadcast. */
/** What was read off the action inputs, and what the person confirmed. */
export interface ActionInputsChecked {
  leavings: ReadonlyArray<InscribeLeaving>;
  assetConsents?: ReadonlyArray<AssetConsent>;
  /**
   * The wallet's other addresses (its ordinals address), the same list the
   * requests were built with: what goes there stays the wallet's own.
   * Omitted means none, and such a destination is named as the recipient.
   *
   * SECURITY: only from the wallet connection (its ordinals address), never
   * from a request, an intent or user input. Every address here makes a
   * destination the wallet's own, so what goes there is told as information
   * and needs no confirmation; a recipient taken from a request would send
   * an asset away unconfirmed. The operation gates refuse an intent that
   * carries it.
   */
  ownAddresses?: ReadonlyArray<string>;
}

/**
 * The confirmation check on a built inscribe, before any signature: throws
 * when action inputs are spent unread, or when what leaves is not confirmed.
 */
export function assertBuiltInscribeConsented(
  built: { commitPsbt: Uint8Array; commitTxid: string; commitAddress: string; revealPsbt?: Uint8Array; revealHex?: string },
  args: { network: Network; paymentAddress: string; tip?: { address: string; value: number }; actionInputs?: ActionInputsChecked },
  spentCoinScripts: ReadonlyArray<Uint8Array>,
): void {
  if (!args.actionInputs) {
    throw new InscribeInputError('action-input-unchecked', 'action inputs spent without being read (actionInputs missing)',
      'The coins this inscription would spend were not checked, so nothing is signed.');
  }
  assertInscribeConsented(
    args.actionInputs.leavings,
    inscribeFlowOf(built, args.network),
    inscribeConsentContext({ action: 'inscribe', network: args.network, paymentAddress: args.paymentAddress, ownAddresses: args.actionInputs.ownAddresses ?? [], spentCoinScripts, tipAddress: args.tip && args.tip.value > 0 ? args.tip.address : null }),
    // Told by the preview, which reads the chosen sat; the leavings carry what is asked.
    null,
    args.actionInputs.assetConsents,
  );
}

export interface InscribeBatchAndBroadcastArgs
  extends Omit<CreateBatchInscribeTransactionsArgs, 'walletType'>, SignAndBroadcastArgs {
  /** See `InscribeAndBroadcastArgs.actionInputs`. */
  actionInputs: ActionInputsChecked;
  /**
   * ord's batch `parents`. The reveal spends them, so the connected wallet
   * signs them in a request of their own (`signChildRevealParentInputs`). They must
   * all sit at one ordinals address, the wallet's, where they return.
   */
  parents?: ReadonlyArray<BatchParent>;
}

export interface InscribeBatchAndBroadcastResult extends InscribeAndBroadcastResult {
  /** Where each inscription lands; inscription i is `<revealTxId>i<i>`. */
  inscriptions: CreateBatchInscribeTransactionsResult['inscriptions'];
}

/**
 * Public orchestrator for a batch inscribe (`ord wallet batch`): build the
 * batch commit and reveal, have the wallet sign the commit's single funding
 * input via `signSingleFundingInput`, send commit and reveal together. Same
 * signing topology, handling of the key and broadcast model as
 * {@link inscribeAndBroadcast}.
 */
export function inscribeBatchAndBroadcast(
  args: InscribeBatchAndBroadcastArgs,
): Observable<InscribeBatchAndBroadcastResult> {
  if ((args.parents !== undefined && args.parents.length > 0) || args.mode === 'satpoints') {
    return inscribeBatchWithWalletInputs({ ...args, parents: args.parents ?? [] });
  }
  return defer(() => {
    let built: CreateBatchInscribeTransactionsResult;
    try {
      built = createBatchInscribeTransactions(args);
      assertBuiltInscribeConsented(built, args, []);
    } catch (err) {
      return throwError(() => err);
    }
    return signAndBroadcast(built, args, built.inscriptions.map((i) => i.destination)).pipe(
      map((result) => ({ ...result, inscriptions: built.inscriptions })),
    );
  });
}

/**
 * The path for a batch whose reveal spends wallet UTXOs (parents, satpoint
 * UTXOs): the wallet signs the commit and those reveal inputs 0..N-1
 * (`signCommitAndRevealAndSend`).
 */
function inscribeBatchWithWalletInputs(
  args: InscribeBatchAndBroadcastArgs & { parents: ReadonlyArray<BatchParent> },
): Observable<InscribeBatchAndBroadcastResult> {
  return defer(() => {
    // The wallet signs every one of these inputs at one ordinals address.
    const walletUtxos = [
      ...args.parents.map(p => p.utxo),
      ...(args.mode === 'satpoints' ? args.inscriptions.flatMap(e => (e.satpoint ? [e.satpoint] : [])) : []),
    ];
    if (walletUtxos.length === 0) {
      return throwError(() => new Error('a satpoints batch needs a satpoint for every inscription'));
    }
    const [first] = walletUtxos;
    const sameOwner = walletUtxos.every(u =>
      hex.encode(u.scriptPubKey) === hex.encode(first.scriptPubKey)
      && hex.encode(u.tapInternalKey) === hex.encode(first.tapInternalKey));
    if (!sameOwner) {
      return throwError(() => new Error(
        'every parent and satpoint UTXO must sit at the same ordinals address (the connected wallet signs them there)',
      ));
    }
    const ordinalsAddress = btc.Address(toScureNetwork(args.network)).encode(btc.OutScript.decode(first.scriptPubKey));
    let built: CreateBatchChildInscribeTransactionsResult;
    try {
      built = createBatchChildInscribeTransactions(args);
      assertBuiltInscribeConsented(built, args, walletUtxos.map((u) => u.scriptPubKey));
    } catch (err) {
      return throwError(() => err);
    }

    return signCommitAndRevealAndSend(
      built, args, { ordinalsAddress, tapInternalKey: first.tapInternalKey, count: built.walletInputCount }, built.inscriptions.map((e) => e.destination),
    ).pipe(
      map((result) => ({ ...result, inscriptions: built.inscriptions })),
    );
  });
}
