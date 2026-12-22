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
import { formatTold, toldOf, type SentenceCount, type ToldSentence } from '../cat21-core/asset-names.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';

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
  | 'reveal-pending';

export class InscribeInputError extends Error {
  readonly code: InscribeErrorCode;
  /** Written for the person inscribing; safe to show as it is. */
  readonly userMessage: string;
  /** The assets behind every count in `userMessage` (`ToldSentence.counts`); empty when it counts nothing. */
  readonly userMessageCounts: SentenceCount[];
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
    userMessage: string | ToldSentence,
    details: Record<string, unknown> = {},
    signedPair: SignedInscribePair | null = null,
  ) {
    super(message);
    this.name = 'InscribeInputError';
    this.code = code;
    const told = formatTold(toldOf(userMessage), keepNumbersOnOneLine);
    this.userMessage = told.text;
    this.userMessageCounts = told.counts;
    this.details = details;
    this.signedPair = signedPair;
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
  }) {
    super(
      'reveal-pending',
      `commit ${recovery.commitTxId} may be in a mempool, reveal ${recovery.revealTxId} is not: ${recovery.reason}`,
      'Your payment may already be on its way, but the inscription transaction was not accepted. Nothing is lost while the signed transaction is kept: keep this page open and send it again.',
      { commitTxId: recovery.commitTxId, revealTxId: recovery.revealTxId, reason: recovery.reason },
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
  userMessage: string | ToldSentence,
  details: Record<string, unknown> = {},
): never {
  throw new InscribeInputError(code, message, userMessage, details);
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
