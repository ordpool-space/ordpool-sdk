import { AnnotatedFundingUtxo, FundingRecommendation } from '../cat21-fee/funding-safety.js';
import { FundingPreviewStaleError, FundingSelectionChangedError, isFundingSelectionChangedError } from '../cat21-fee/funding-selection-changed-error.js';
import { outpointSpentFailure, previewStaleFailure, TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { preSignFailure } from './cat-utxo-content.js';
import { isOwnSpend } from './own-spent-coins.js';
import { ContentScanPort, CoreFundingUtxo, UtxosPort } from './ports.js';
import { classifyFundingCoin, FundingPinContent, pinContentHeld, pinContentLost } from './select-funding.js';

/**
 * A minimal reactive snapshot container shared by the operation orchestrators
 * (mint, transfer, create-bid, inscribe). It holds the current snapshot and a
 * listener set, pushes the current value to a new subscriber immediately, and
 * replaces-and-notifies on every patch. The orchestrators compose this rather
 * than each re-implementing the same `snap` + `listeners` + subscribe/patch
 * plumbing; the operation-specific recompute and build logic stays in each
 * orchestrator.
 */
export class SnapshotStore<T extends object> {
  private current: T;
  private readonly listeners = new Set<(s: T) => void>();

  /** `onAudience` hears when the first listener comes and when the last one goes. */
  constructor(initial: T, private readonly onAudience: (hasAudience: boolean) => void = () => {}) {
    this.current = initial;
  }

  get snapshot(): T {
    return this.current;
  }

  subscribe(listener: (s: T) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.onAudience(true);
    listener(this.current);
    return () => {
      if (this.listeners.delete(listener) && this.listeners.size === 0) this.onAudience(false);
    };
  }

  patch(next: Partial<T>): void {
    this.current = { ...this.current, ...next };
    for (const l of this.listeners) l(this.current);
  }
}

/** The minimal UTXO shape the core funding selector reads. `TxnOutput` satisfies it. */
type UtxoLike = { txid: string; vout: number; value: number; transactionHex?: string };

/** Map a wallet UTXO to the core funding shape the pure selectors consume. */
export function toCoreFundingUtxo(u: UtxoLike): CoreFundingUtxo {
  return { txid: u.txid, vout: u.vout, value: u.value, transactionHex: u.transactionHex };
}

/**
 * Build the `UtxosPort` the core selectors take, from the orchestrator's held
 * UTXO set. The set is snapshotted at call time so a later refresh does not
 * mutate an in-flight selection.
 */
export function makeUtxosPort(utxos: readonly UtxoLike[]): UtxosPort {
  const snapshot = [...utxos];
  return { spendableUtxos: async (): Promise<CoreFundingUtxo[]> => snapshot.map(toCoreFundingUtxo) };
}

/**
 * Outpoint-equality for a funding selection. `setSelectedFundingUtxo` recomputes,
 * so re-applying an unchanged selection would loop a consumer that re-drives it
 * from the snapshot; a refreshed row for the same coin is not a change.
 */
export function sameSelection(
  a: { txid: string; vout: number } | null,
  b: { txid: string; vout: number } | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.txid === b.txid && a.vout === b.vout;
}

/**
 * Map a pinned coin to the core funding shape, keeping what was shown on it
 * when it was chosen (`bucket`, `assets`), which `describeFundingPick` checks
 * the current scan against.
 */
export function toCoreFundingPin(u: UtxoLike & FundingPinContent): CoreFundingUtxo & FundingPinContent {
  return {
    ...toCoreFundingUtxo(u),
    ...(u.bucket !== undefined ? { bucket: u.bucket } : {}),
    ...(u.assets !== undefined ? { assets: u.assets } : {}),
  };
}

/**
 * The pin an orchestrator setter stores: the coin as given, plus what the
 * current recommendation shows on it when the caller did not say. That is the
 * content on screen when the person picked it, so a later scan finding more
 * drops the pin as `contents-changed` instead of spending the coin.
 */
export function withShownContent<U extends { txid: string; vout: number } & FundingPinContent>(
  utxo: U | null,
  recommendation: FundingRecommendation<AnnotatedFundingUtxo>,
): U | null {
  if (!utxo || utxo.bucket !== undefined) return utxo;
  const shown = recommendation.candidates.find((c) => c.txid === utxo.txid && c.vout === utxo.vout);
  if (!shown) return utxo;
  return { ...utxo, bucket: shown.bucket, ...(shown.assets ? { assets: shown.assets } : {}) };
}

/**
 * The execute-time check of a pinned coin against a FRESH scan, run by every
 * orchestrator just before it asks for a signature.
 *
 * The recommendation the orchestrator holds is only as fresh as its last
 * recompute. A consumer can learn more about a coin in between (a "retry scan"
 * that turns a failed scan into an inscription), and spending the pin on the
 * old answer would spend an asset nobody was shown. So the pin's outpoint is
 * classified again through the same port, and a coin that now carries more
 * than was shown, or whose check fails, throws `FundingSelectionChangedError`
 * (`contents-changed`, `scan-failed`)
 * after `onStale` has started a recompute, so the snapshot shows the drop too.
 */
export async function assertPinnedContentFresh(
  pin: ({ txid: string; vout: number } & FundingPinContent) | null,
  scan: ContentScanPort,
  recommendation: FundingRecommendation<AnnotatedFundingUtxo>,
  onStale: () => void,
): Promise<void> {
  if (!pin) return;
  const current = await classifyFundingCoin(scan, `${pin.txid}:${pin.vout}`);
  if (pinContentHeld(pin, { txid: pin.txid, vout: pin.vout, value: 0, ...current })) return;
  onStale();
  throw new FundingSelectionChangedError({ txid: pin.txid, vout: pin.vout, reason: pinContentLost(pin, current) }, recommendation);
}

/**
 * The last look at the coin about to pay, right before a wallet is asked to
 * sign and again before a signed bid is handed out: another form of the page may
 * have spent it since the preview. It counts as a pick that is gone.
 */
export function assertPickUnspent(coin: { txid: string; vout: number }, recommendation: FundingRecommendation<AnnotatedFundingUtxo>): void {
  if (isOwnSpend(`${coin.txid}:${coin.vout}`)) {
    throw new FundingSelectionChangedError({ txid: coin.txid, vout: coin.vout, reason: 'gone' }, recommendation);
  }
}

/** The failure fields for an error of an execute method: a paying coin that is gone keeps its own sentence, the rest is `preSignFailure`. */
export function executeFailure(err: unknown, otherwise: (raw: string) => TxFailureFieldsSet): TxFailureFieldsSet {
  const raw = errorMessage(err);
  return isFundingSelectionChangedError(err) ? outpointSpentFailure(raw, raw) : preSignFailure(err, otherwise, raw);
}

/**
 * `scan` for one recompute: a check still waiting when a newer recompute has
 * taken over is not started. The rejection reads as a failed check, in a
 * result nobody shows.
 */
export function scanWhile(scan: ContentScanPort, isCurrent: () => boolean): ContentScanPort {
  return {
    classify: async (outpoint) => {
      if (!isCurrent()) throw new Error(`${outpoint} is not checked: a newer recompute took over`);
      return scan.classify(outpoint);
    },
  };
}

/** Whether the preview in a snapshot belongs to the current inputs. */
export interface PreviewSnapshotFields {
  /**
   * `true` once the preview (recommendation, fees, pick) is computed for the
   * current inputs; `false` from the moment a fee rate, content, pin or wallet
   * changes until that recompute lands. The execute method refuses with
   * `FundingPreviewStaleError` while it is `false`.
   *
   * Do not call a setter between the user's click and the execute method;
   * gate the action on `previewUpToDate` instead. A setter there starts a new
   * recompute, so every click is refused.
   */
  previewUpToDate: boolean;
}

/**
 * The execute-path guard against a preview that does not belong to the
 * current inputs: a fee rate, content or pin changed and its recompute has
 * not landed, so the coin and fee the preview names are not the ones the
 * person is now looking at. Reports the failure (`preview-stale`) through
 * `report` and throws `FundingPreviewStaleError` before anything is signed.
 */
export function refuseStalePreview(
  settledSeq: number,
  currentSeq: number,
  selected: { txid: string; vout: number } | null | undefined,
  report: (failure: TxFailureFieldsSet) => void,
  changedThisTick = false,
): void {
  if (settledSeq === currentSeq) return;
  const err = new FundingPreviewStaleError(selected ? { txid: selected.txid, vout: selected.vout } : null, changedThisTick);
  report(previewStaleFailure(err.message));
  throw err;
}

/**
 * Whether a setter's new value equals the current one, so the setter can be a
 * no-op that neither marks the preview stale nor starts a recompute: a page
 * that sets the same fee rate or content again (on re-render, or right before
 * a click) must not turn every click into a `preview-stale` refusal.
 *
 * Structural, never by reference: bytes compare by content, arrays element by
 * element, plain objects field by field (a field set to `undefined` equals a
 * missing one), numbers, strings, booleans and bigints by value.
 */
export function sameInput(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array && b instanceof Uint8Array) || a.length !== b.length) return false;
    return a.every((byte, i) => byte === b[i]);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return false;
    return a.every((item, i) => sameInput(item, b[i]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const key of keys) {
    if (!sameInput(ra[key], rb[key])) return false;
  }
  return true;
}
