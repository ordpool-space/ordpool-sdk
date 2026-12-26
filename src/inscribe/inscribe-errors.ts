/**
 * Errors an inscribe UI shows to a person, as opposed to the internal
 * asserts and type checks a developer sees.
 *
 * Each carries a stable `code` (branch on it, or map it to your own copy),
 * a `userMessage` written for a person, and the numbers behind it in
 * `details`. `message` stays the developer-facing text, so logs and existing
 * error handling are unchanged.
 */

import type { SignedTxHex } from '../cat21-broadcast/broadcast-response.js';
import { describeTxFailure, type TxFailureCode } from '../cat21-broadcast/tx-failure-message.js';
import type { AssetConsentRequest } from '../cat21-core/asset-consent.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { agentMessageOf, formatTold, toldOf, type SentenceCount, type ToldSentence } from '../cat21-core/asset-names.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { amountSentence, partsOnOneLine, sentenceWithFiat, type SentencePart } from '../format/amount-sentence.js';

/**
 * An inscribe's signed commit and reveal. They belong together: the commit
 * pays into an output only the reveal (or the ephemeral key) can spend, so a
 * commit sent without its reveal locks the funds. Show and send them only as a
 * pair, both together (as a package) or neither.
 */
export interface SignedInscribePair {
  commit: SignedTxHex;
  reveal: SignedTxHex;
}

/** What went wrong, stable across releases. */
export type InscribeErrorCode =
  | 'insufficient-funds'
  | 'invalid-inscription-id'
  | 'duplicate-gallery-item'
  | 'duplicate-trait'
  | 'invalid-trait-value'
  | 'invalid-json-metadata'
  | 'properties-conflict'
  | 'body-or-delegate-required'
  | 'output-below-dust'
  | 'envelope-field-not-allowed'
  | 'sat-offset-outside-utxo'
  | 'sat-offset-needs-padding'
  | 'padding-not-needed'
  | 'sat-utxo-must-be-taproot'
  | 'sat-utxo-key-mismatch'
  | 'no-padding-coin-available'
  | 'parent-not-found'
  | 'parent-not-owned'
  | 'parent-must-be-taproot'
  | 'action-input-carries-assets'
  | 'action-input-unchecked'
  /** The funding coin carries something on the sat the new inscription or cat goes onto, and no confirmation of that was given. */
  | 'funding-sat-unconfirmed'
  /** The funding coin carries something elsewhere than that sat which leaves the wallet (to the miner or someone else), and no confirmation of that was given. */
  | 'funding-assets-leave'
  /** The scan named what the funding coin carries, but the read could not say on which sat; no confirmation of that was given. */
  | 'funding-sat-position-unknown'
  /** An inscription the output lists is not found by id: the index contradicts itself for now; refused outright. */
  | 'funding-inscription-not-found'
  /** A confirmation was given, but for a request that has since changed: what goes along is not what was confirmed. */
  | 'asset-consent-stale'
  /** The funding coin is already spent, in a block or in the mempool: it is not used. */
  | 'outpoint-spent'
  | 'reveal-too-heavy'
  | 'properties-too-large'
  | 'property-compression-ratio'
  | 'brotli-wasm-missing'
  | 'sat-utxo-must-be-selected'
  /** An inscribe of the same content may still go through, and the person did not confirm a second one (`REPEAT_INSCRIBE`). */
  | 'repeat-not-confirmed'
  | 'batch-empty'
  | 'batch-destination-not-allowed'
  | 'batch-satpoint-required'
  | 'batch-satpoint-not-allowed'
  | 'batch-duplicate-satpoint'
  | 'batch-postage-not-allowed'
  | 'batch-sat-offset-not-allowed'
  | 'unsupported-payment-address'
  // Broadcast of the commit + reveal pair (`broadcastCommitAndReveal`).
  | 'package-check-unavailable'
  | 'package-rejected'
  /** The signed pair could not be stored, so it was not sent. */
  | 'pair-not-saved'
  /** The reveal could not be stored, so the commit was not handed out to be signed. */
  | 'export-not-saved'
  | 'package-not-accepted'
  /** The coin that pays is spent, and whether by this very commit could not be told; the pair is kept. */
  | 'commit-outcome-unknown'
  | 'reveal-pending';

/** For each code, whether the page surely sent neither transaction. */
const NOTHING_SENT: Record<InscribeErrorCode, boolean> = {
  'insufficient-funds': true, 'invalid-inscription-id': true, 'duplicate-gallery-item': true, 'duplicate-trait': true,
  'invalid-trait-value': true, 'invalid-json-metadata': true, 'properties-conflict': true, 'body-or-delegate-required': true,
  'output-below-dust': true, 'envelope-field-not-allowed': true, 'sat-offset-outside-utxo': true, 'sat-offset-needs-padding': true,
  'padding-not-needed': true, 'sat-utxo-must-be-taproot': true, 'sat-utxo-key-mismatch': true, 'no-padding-coin-available': true,
  'parent-not-found': true, 'parent-not-owned': true, 'parent-must-be-taproot': true, 'action-input-carries-assets': true,
  'action-input-unchecked': true, 'funding-sat-unconfirmed': true, 'funding-assets-leave': true, 'funding-sat-position-unknown': true,
  'funding-inscription-not-found': true, 'asset-consent-stale': true, 'outpoint-spent': true, 'reveal-too-heavy': true,
  'properties-too-large': true, 'property-compression-ratio': true, 'brotli-wasm-missing': true, 'sat-utxo-must-be-selected': true, 'repeat-not-confirmed': true,
  'batch-empty': true, 'batch-destination-not-allowed': true, 'batch-satpoint-required': true, 'batch-satpoint-not-allowed': true,
  'batch-duplicate-satpoint': true, 'batch-postage-not-allowed': true, 'batch-sat-offset-not-allowed': true,
  'unsupported-payment-address': true, 'export-not-saved': true, 'package-check-unavailable': true, 'package-rejected': true,
  'pair-not-saved': true, 'package-not-accepted': true,
  'commit-outcome-unknown': false, 'reveal-pending': false,
};

/** The codes of `NOTHING_SENT` that come after the wallet signed: a wallet outside the browser may have sent the commit by itself. */
const AFTER_SIGNING: ReadonlySet<InscribeErrorCode> = new Set<InscribeErrorCode>(['package-check-unavailable', 'package-rejected', 'pair-not-saved', 'package-not-accepted']);

/** Codes of `describeTxFailure` that come before a wallet is asked. */
const NOTHING_ASKED: ReadonlySet<string> = new Set<TxFailureCode>(['coins-unavailable', 'preview-failed', 'preview-stale']);

/** Codes of `describeTxFailure` that stand for a signature that was never given or never used. */
const NOTHING_SIGNED: ReadonlySet<string> = new Set<TxFailureCode>([
  'wallet-declined', 'wallet-left', 'wallet-not-connected', 'wallet-changed-transaction', 'wallet-signed-partly',
  'signed-psbt-unreadable', 'signed-psbt-unsigned', 'signed-psbt-different', ...NOTHING_ASKED,
] as TxFailureCode[]);

/** The names of the errors that refuse an action before the wallet is asked. */
const REFUSED_BEFORE_SIGNING: ReadonlySet<string> = new Set([
  'FundingPreviewStaleError', 'FundingBlockedError', 'FundingSelectionChangedError', 'AssetSpendNotPermittedError', 'WatchOnlyDeriveError',
]);

/**
 * Whether an inscribe that failed with `err` surely sent nothing, so the
 * person can start again without a second payment. Only failures known to
 * happen before anything is sent, or to be a refusal of everything, count; any
 * other answer is false.
 *
 * `commitHandedOut` is the snapshot's field of the same name: a wallet outside
 * the browser can send the commit by itself once it was given it, so after that
 * only a failure that comes before every wallet request counts. Closing its
 * dialog does not: the page cannot see what happened to what it handed out.
 */
export function inscribeSentNothing(err: unknown, commitHandedOut: boolean): boolean {
  if (err instanceof InscribeRevealPendingError) return false;
  if (err instanceof InscribeInputError) return NOTHING_SENT[err.code] && !(commitHandedOut && AFTER_SIGNING.has(err.code));
  if (err instanceof Error && REFUSED_BEFORE_SIGNING.has(err.name)) return true;
  return (commitHandedOut ? NOTHING_ASKED : NOTHING_SIGNED).has(describeTxFailure(errorMessage(err)).code);
}

export class InscribeInputError extends Error {
  readonly code: InscribeErrorCode;
  /** Written for the person inscribing; safe to show as it is. */
  readonly userMessage: string;
  /** The same sentence for `sentenceWithFiat`, which adds the value of each amount of money in it in the visitor's currency. */
  readonly userMessageParts: SentencePart[];
  /** The assets behind every count in `userMessage` (`ToldSentence.counts`); empty when it counts nothing. */
  readonly userMessageCounts: SentenceCount[];
  /** What an agent is told (`agentMessageOf`). */
  readonly agentMessage: string;
  /** The values behind the message, for a UI that words it itself. */
  readonly details: Readonly<Record<string, unknown>>;
  /**
   * Set on every error raised after both transactions are signed (the package
   * broadcast's codes and `reveal-pending`); `null` before that.
   */
  readonly signedPair: SignedInscribePair | null;

  constructor(
    code: InscribeErrorCode,
    message: string,
    userMessage: string | ToldSentence | SentencePart[],
    details: Record<string, unknown> = {},
    signedPair: SignedInscribePair | null = null,
  ) {
    super(message);
    this.name = 'InscribeInputError';
    this.code = code;
    if (Array.isArray(userMessage)) {
      this.userMessageParts = partsOnOneLine(userMessage);
      this.userMessage = sentenceWithFiat(this.userMessageParts, null);
      this.userMessageCounts = [];
    } else {
      const told = formatTold(toldOf(userMessage), keepNumbersOnOneLine);
      this.userMessage = told.text;
      this.userMessageParts = [told.text];
      this.userMessageCounts = told.counts;
    }
    this.details = details;
    this.signedPair = signedPair;
    const { consentRequests } = details as { consentRequests?: AssetConsentRequest[] };
    this.agentMessage = agentMessageOf({ userMessage: this.userMessage, stale: code === 'asset-consent-stale', requests: consentRequests ?? [] });
  }
}

/**
 * The commit may have reached a mempool but the reveal did not, after retries.
 *
 * The commit output can only be spent with the ephemeral key, so this error is
 * the one place the SDK hands that key out: `revealHex` is the fully signed
 * reveal and can be rebroadcast as it is; `ephemeral` lets a recovery tool spend
 * the commit output another way. Persist both until the reveal confirms.
 */
export class InscribeRevealPendingError extends InscribeInputError {
  readonly commitTxId: string;
  readonly revealTxId: string;
  readonly commitAddress: string;
  readonly revealHex: string;
  readonly ephemeral: { privKey: Uint8Array; pubkeyXonly: Uint8Array };

  constructor(recovery: {
    commitTxId: string;
    revealTxId: string;
    commitAddress: string;
    commitHex: string;
    revealHex: string;
    ephemeral: { privKey: Uint8Array; pubkeyXonly: Uint8Array };
    reason: string;
    /** Whether the pair is in the wallet history. */
    kept: boolean;
  }) {
    super(
      'reveal-pending',
      `commit ${recovery.commitTxId} may be in a mempool, reveal ${recovery.revealTxId} is not: ${recovery.reason}`,
      'Your payment may already be on its way, but the inscription transaction was not accepted. Nothing is lost while the signed transaction is kept: keep this page open and send it again.',
      { commitTxId: recovery.commitTxId, revealTxId: recovery.revealTxId, reason: recovery.reason, kept: recovery.kept },
      {
        commit: { txid: recovery.commitTxId, hex: recovery.commitHex },
        reveal: { txid: recovery.revealTxId, hex: recovery.revealHex },
      },
    );
    this.name = 'InscribeRevealPendingError';
    this.commitTxId = recovery.commitTxId;
    this.revealTxId = recovery.revealTxId;
    this.commitAddress = recovery.commitAddress;
    this.revealHex = recovery.revealHex;
    this.ephemeral = recovery.ephemeral;
  }
}

/** Throw an {@link InscribeInputError}; `message` keeps the developer wording. */
export function failInscribe(
  code: InscribeErrorCode,
  message: string,
  userMessage: string | ToldSentence | SentencePart[],
  details: Record<string, unknown> = {},
): never {
  throw new InscribeInputError(code, message, userMessage, details);
}

/** The refusal of a coin worth `valueSats` that is too small to pay for the inscription. */
export function coinTooSmall(valueSats: number): SentencePart[] {
  return amountSentence`This coin holds ${{ sats: valueSats }}, which does not cover the inscription and its fees.`;
}

/** The user-facing message of an error, or its plain message when it is not one of ours. */
export function inscribeUserMessage(err: unknown): string {
  if (err instanceof InscribeInputError) return err.userMessage;
  return err instanceof Error ? err.message : String(err);
}

/** The codes a refusal of the funding coin's landing sat comes with: each offers another coin or a confirmation, never a failure. */
export function isFundingLandingCode(code: InscribeErrorCode): code is 'funding-sat-unconfirmed' | 'funding-assets-leave' | 'funding-sat-position-unknown' | 'funding-inscription-not-found' | 'outpoint-spent' {
  return code === 'funding-sat-unconfirmed' || code === 'funding-assets-leave' || code === 'funding-sat-position-unknown' || code === 'funding-inscription-not-found' || code === 'outpoint-spent';
}

/** The codes a refusal that asks for a confirmation comes with: the landing codes, and a confirmation given for a request that has changed. */
export function isConsentRefusalCode(code: InscribeErrorCode): code is 'funding-sat-unconfirmed' | 'funding-assets-leave' | 'outpoint-spent' | 'funding-sat-position-unknown' | 'funding-inscription-not-found' | 'asset-consent-stale' {
  return isFundingLandingCode(code) || code === 'asset-consent-stale';
}
