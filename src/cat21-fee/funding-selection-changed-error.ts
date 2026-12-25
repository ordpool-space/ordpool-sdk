/**
 * The error every execute path throws when the caller pinned a funding coin
 * and that coin is no longer the one that would be spent: it left the wallet's
 * coin set (`gone`), or it no longer covers the action at this fee rate
 * (`below-requirement`), or it now carries assets that were not shown when it
 * was pinned (`contents-changed`), or it could not be checked (`scan-failed`).
 *
 * The plan would otherwise fall back to the SDK's own recommendation, a coin
 * the caller never confirmed. On a separate-payment-address wallet that coin
 * can carry assets (`asset-notice`), so spending it without asking again would
 * spend an asset the user was never shown. The error stops before anything is
 * signed and carries what a new confirmation needs: which pick was dropped and
 * why, and the fresh recommendation with every candidate.
 *
 * The message names the coin by its shortened outpoint, as running text does
 * on every surface; the full txid and vout are in `droppedSelection`, for a
 * tooltip, a link or an agent.
 *
 * Every field is plain JSON, so the error crosses an MCP bridge or a
 * `postMessage` boundary through `toJSON()` with nothing lost.
 */

import { coinSentenceText, type CoinSentenceParts } from './coin-sentence.js';
import { describeFundingPick, type DroppedSelection } from '../cat21-core/select-funding.js';
import { CoinDetailsDifferError } from '../cat21-script/prepare-cat21-input.js';
import { AnnotatedFundingUtxo, COIN_DETAILS_DIFFER_CODE, FundingRecommendation } from './funding-safety.js';
import type { FundingBlockedCoin } from './funding-blocked-error.js';
import { toFundingCoinJson } from './funding-coin-json.js';

export type { CoinSentenceParts } from './coin-sentence.js';

/** How the message goes on after the coin it names. */
const DROP_REASON_TEXT: Record<DroppedSelection['reason'], string> = {
  'gone': 'is no longer available. Confirm a funding UTXO again.',
  'below-requirement': 'no longer covers this action at the current fee rate. Confirm a funding UTXO again.',
  'contents-changed': 'now carries assets that were not shown when it was selected. Confirm a funding UTXO again.',
  'scan-failed': 'could not be checked just now, so nothing was signed. Try again in a moment.',
  'not-scanned': 'has not been checked for assets yet. Confirm a funding UTXO again.',
};

/** Stable code for a dropped funding pick. */
export type FundingSelectionChangedErrorCode = 'funding-selection-changed';

/** The fresh recommendation, reduced to plain data. */
export interface FundingSelectionChangedRecommendation {
  status: FundingRecommendation<AnnotatedFundingUtxo>['status'];
  /** The coin the SDK would spend instead, or `null` when it would spend none. */
  recommended: FundingBlockedCoin | null;
  /** Every candidate the recommendation considered, as the coin picker lists them. */
  candidates: FundingBlockedCoin[];
}

/** What `FundingSelectionChangedError.toJSON()` returns. */
export interface FundingSelectionChangedErrorJson {
  name: 'FundingSelectionChangedError';
  code: FundingSelectionChangedErrorCode;
  message: string;
  /** `message` in parts, so a page can link the coin it names or show its full outpoint. */
  messageParts: CoinSentenceParts;
  droppedSelection: DroppedSelection;
  recommendation: FundingSelectionChangedRecommendation;
}

/**
 * Thrown by `executeMint`, `executeTransfer`, `createBid` and
 * `executeInscribe` when `selectedFundingUtxo` was passed and the plan dropped
 * it. A pinned coin that is still present and covers is spent as before, even
 * when it carries assets: the caller chose it.
 *
 * `code` is a plain string and survives a realm or serialisation boundary
 * where `instanceof` does not; `isFundingSelectionChangedError` checks it.
 */
export class FundingSelectionChangedError extends Error {
  readonly code: FundingSelectionChangedErrorCode = 'funding-selection-changed';
  /** `message` in parts, so a page can link the coin it names or show its full outpoint. */
  readonly messageParts: CoinSentenceParts;
  readonly droppedSelection: DroppedSelection;
  readonly recommendation: FundingSelectionChangedRecommendation;

  constructor(droppedSelection: DroppedSelection, rec: FundingRecommendation<AnnotatedFundingUtxo>) {
    const messageParts: CoinSentenceParts = {
      before: 'The selected funding UTXO ',
      outpoint: { txid: droppedSelection.txid, vout: droppedSelection.vout },
      after: ` ${DROP_REASON_TEXT[droppedSelection.reason]}`,
    };
    super(coinSentenceText(messageParts));
    this.messageParts = messageParts;
    this.name = 'FundingSelectionChangedError';
    this.droppedSelection = { ...droppedSelection };
    this.recommendation = {
      status: rec.status,
      recommended: rec.recommended ? toFundingCoinJson(rec.recommended) : null,
      candidates: rec.candidates.map(toFundingCoinJson),
    };
  }

  /** The error as plain data, for an agent on the other side of a bridge. */
  toJSON(): FundingSelectionChangedErrorJson {
    return {
      name: 'FundingSelectionChangedError',
      code: this.code,
      message: this.message,
      messageParts: this.messageParts,
      droppedSelection: this.droppedSelection,
      recommendation: this.recommendation,
    };
  }
}

/**
 * True for a `FundingSelectionChangedError`, also one from another copy of the
 * SDK or another realm: it checks `name` and `code` rather than the prototype.
 */
export function isFundingSelectionChangedError(err: unknown): err is FundingSelectionChangedError {
  if (err instanceof FundingSelectionChangedError) {
    return true;
  }
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'FundingSelectionChangedError' && e.code === 'funding-selection-changed';
}

/** Stable code for a preview that has not caught up with a new pin. */
export type FundingPreviewStaleErrorCode = 'funding-preview-stale';

/** What `FundingPreviewStaleError.toJSON()` returns. */
export interface FundingPreviewStaleErrorJson {
  name: 'FundingPreviewStaleError';
  code: FundingPreviewStaleErrorCode;
  message: string;
  /** The pinned coin the preview has not caught up with, or `null` when the preview is behind the inputs as a whole. */
  selected: { txid: string; vout: number } | null;
}

/**
 * Thrown by an orchestrator's execute method when the funding preview it would
 * spend does not belong to the current inputs: the fee rate, the content or
 * the pinned coin changed and the recompute for them has not landed. With a
 * pinned coin, `selected` names it; otherwise `selected` is `null`.
 *
 * Not a changed selection: the pin is kept and nothing needs confirming
 * again. The caller waits for the next snapshot and retries.
 * `FundingSelectionChangedError` is the other case, where the pin itself no
 * longer works. `code` survives a realm or serialisation boundary;
 * `isFundingPreviewStaleError` checks it.
 */
export class FundingPreviewStaleError extends Error {
  readonly code: FundingPreviewStaleErrorCode = 'funding-preview-stale';
  readonly selected: { txid: string; vout: number } | null;

  /**
   * `changedThisTick`: an input changed in the same tick as the call, which a
   * person cannot do but code that calls a setter right before the execute
   * method does; the message then says so.
   */
  constructor(selected: { txid: string; vout: number } | null, changedThisTick = false) {
    super((selected
      ? 'The funding preview is still being updated for the selected UTXO. Try again in a moment.'
      : 'The funding preview is still being updated for the current inputs. Try again in a moment.')
      + (changedThisTick
        ? ' An input changed in the same tick as this call: do not call a setter between the click and the execute method; gate the action on previewUpToDate instead.'
        : ''));
    this.name = 'FundingPreviewStaleError';
    this.selected = selected ? { txid: selected.txid, vout: selected.vout } : null;
  }

  /** The error as plain data, for an agent on the other side of a bridge. */
  toJSON(): FundingPreviewStaleErrorJson {
    return { name: 'FundingPreviewStaleError', code: this.code, message: this.message, selected: this.selected };
  }
}

/**
 * True for a `FundingPreviewStaleError`, also one from another copy of the SDK
 * or another realm: it checks `name` and `code` rather than the prototype.
 */
export function isFundingPreviewStaleError(err: unknown): err is FundingPreviewStaleError {
  if (err instanceof FundingPreviewStaleError) {
    return true;
  }
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'FundingPreviewStaleError' && e.code === 'funding-preview-stale';
}

/**
 * The error for a dropped pin. A coin that is not what its previous transaction
 * says is told as that, the same as when the SDK would have picked it: a check
 * that ran and refused the coin is not one to repeat.
 */
function droppedPinError(dropped: DroppedSelection, rec: FundingRecommendation<AnnotatedFundingUtxo>): FundingSelectionChangedError | CoinDetailsDifferError {
  const coin = rec.candidates.find((c) => c.txid === dropped.txid && c.vout === dropped.vout);
  return coin?.landingRefusal?.code === COIN_DETAILS_DIFFER_CODE
    ? new CoinDetailsDifferError(`${dropped.txid}:${dropped.vout}`, 'the previous transaction says otherwise')
    : new FundingSelectionChangedError(dropped, rec);
}

/**
 * The execute-path guard: throws `FundingSelectionChangedError` when the
 * caller pinned a coin (`selected`) and the plan dropped it. A pinned coin
 * that the plan dropped is not silently replaced, because the fallback is a
 * coin the caller never confirmed, and on a separate-address wallet it can
 * carry assets the user was never shown.
 */
export function assertPinnedFundingHeld(
  selected: { txid: string; vout: number } | null | undefined,
  plan: { droppedSelection: DroppedSelection | null; recommendation: FundingRecommendation<AnnotatedFundingUtxo> },
): void {
  if (selected && plan.droppedSelection) {
    throw droppedPinError(plan.droppedSelection, plan.recommendation);
  }
}

/**
 * The orchestrator-side guard, run in every execute method before anything is
 * signed. With a pinned coin (`selected`) it re-resolves the pick against the
 * snapshot's recommendation and requirement and throws
 * `FundingSelectionChangedError` when the pin is gone or no longer covers:
 * the snapshot's `droppedSelection` only DISPLAYS that, and the recommendation
 * the pick would fall back to is a coin the user never confirmed.
 *
 * `resolved` is the coin the method is about to spend. When it is not the pin
 * although the pin still stands, the preview was built before the pin was
 * set and has not caught up: `FundingPreviewStaleError`, a retry, not a
 * changed selection.
 *
 * `requirementSats` null means no measurable requirement yet: there is no
 * recommendation to fall back to, so the pin stands as given.
 */
export function assertPinnedFundingResolved(
  selected: { txid: string; vout: number } | null | undefined,
  resolved: { txid: string; vout: number } | null | undefined,
  recommendation: FundingRecommendation<AnnotatedFundingUtxo>,
  requirementSats: number | null,
): void {
  if (!selected) return;
  if (requirementSats !== null) {
    const { droppedSelection } = describeFundingPick(recommendation, requirementSats, selected);
    if (droppedSelection) throw droppedPinError(droppedSelection, recommendation);
  }
  if (resolved && (resolved.txid !== selected.txid || resolved.vout !== selected.vout)) {
    throw new FundingPreviewStaleError(selected);
  }
}
