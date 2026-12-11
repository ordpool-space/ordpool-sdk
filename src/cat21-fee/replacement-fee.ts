/**
 * The fee a replacement (RBF) transaction must pay for Bitcoin Core to accept
 * it in place of the one it conflicts with.
 *
 * Source: bitcoin/bitcoin at tag v30.2.
 *   - `src/policy/policy.h`: `DEFAULT_INCREMENTAL_RELAY_FEE{100}` (sat/kvB).
 *   - `src/policy/rbf.cpp` `PaysForRBF`: rule 3, the replacement pays at least
 *     the original's fee; rule 4, the additional fee is at least
 *     `incremental_relay_fee.GetFee(replacement_vsize)`, which rounds up
 *     (`EvaluateFeeUp`, `src/policy/feerate.cpp`).
 *   - `src/policy/rbf.cpp` `PaysMoreThanConflicts`: the replacement's fee rate
 *     must be strictly above the original's. `CFeeRate(fee, vsize)` keeps the
 *     exact fraction (`FeePerVSize`), so the comparison is
 *     `newFee * oldVsize > oldFee * newVsize` in integers.
 *
 * Scope: one transaction replacing one other (`ReplacementChecks`, the
 * single-transaction path). Its descendants in the mempool are evicted with
 * it, and Core treats them differently per rule:
 *   - rule 3 and 4 compare against the fees of ALL conflicts, the original
 *     and every descendant (`validation.cpp:1130-1134`);
 *   - the rate rule compares only the direct conflict's own fee and vsize
 *     (`rbf.cpp:148`, called at `validation.cpp:1106`).
 * So the original's own fee and its descendants' fees are two arguments.
 * The feerate-diagram check (`ImprovesFeerateDiagram`) replaces the rate rule
 * only for package RBF (`validation.cpp:1232-1233`), which this does not model.
 */

/** Core's default incremental relay fee, in sat per 1000 vB (v30.2, `src/policy/policy.h`). */
export const BITCOIN_INCREMENTAL_RELAY_FEE_SAT_PER_KVB = 100;

/** Rule 4's floor: the incremental relay fee for `vsize`, rounded up like `CFeeRate::GetFee`. */
function incrementalRelayFeeSats(vsize: number): number {
  return Math.floor((BITCOIN_INCREMENTAL_RELAY_FEE_SAT_PER_KVB * vsize + 999) / 1000);
}

export interface ReplacementFeeArgs {
  /** The fee the transaction being replaced pays itself, in sats, without its descendants. */
  originalFeeSats: number;
  /**
   * The summed fees of the original's descendants in the mempool, in sats,
   * which the replacement evicts with it; 0 when there are none. Required:
   * leaving it out on a transaction with descendants would price rule 3 and 4
   * below what Core asks, and the bump would be refused.
   */
  descendantFeeSats: number;
  /** The vsize of the transaction being replaced. */
  originalVsize: number;
  /** The vsize of the replacement. */
  replacementVsize: number;
}

/**
 * The smallest fee in whole sats Core accepts for the replacement: the
 * larger of rule 3 + 4 (the fees of every conflict, original and
 * descendants, plus the incremental relay fee for the replacement's vsize,
 * rounded up) and the smallest fee whose rate is strictly above the
 * original's own rate.
 */
export function minReplacementFeeSats(args: ReplacementFeeArgs): number {
  const { originalFeeSats, originalVsize, replacementVsize } = args;
  const paysForRelay = conflictingFeesSats(args) + incrementalRelayFeeSats(replacementVsize);
  // Smallest F with F * originalVsize > originalFeeSats * replacementVsize.
  const higherRate = Math.floor((originalFeeSats * replacementVsize) / originalVsize) + 1;
  return Math.max(paysForRelay, higherRate);
}

/** Rule 3 and 4's `m_conflicting_fees`: the original's fee plus its descendants' (`validation.cpp:1130-1132`). */
function conflictingFeesSats(args: ReplacementFeeArgs): number {
  return args.originalFeeSats + args.descendantFeeSats;
}

/** Why Core refuses a replacement fee, named after the rule in `src/policy/rbf.cpp`. */
export type ReplacementFeeRejectReason =
  /** Rule 3: less fee than the transactions it replaces (the original and its descendants). */
  | 'fee-below-original'
  /** Rule 4: the additional fee does not pay the incremental relay fee for the new vsize. */
  | 'fee-increase-below-incremental-relay'
  /** `PaysMoreThanConflicts`: the new fee rate is not strictly above the old one. */
  | 'feerate-not-above-original';

export type ReplacementFeeCheck =
  | { ok: true }
  | { ok: false; reason: ReplacementFeeRejectReason; minimumFeeSats: number };

/**
 * Check a replacement fee against Core's rules, in the order Core applies
 * them (`PaysMoreThanConflicts` runs before `PaysForRBF` in
 * `src/validation.cpp`). A refusal carries the smallest fee that passes.
 */
export function checkReplacementFee(args: ReplacementFeeArgs & { replacementFeeSats: number }): ReplacementFeeCheck {
  const { originalFeeSats, originalVsize, replacementVsize, replacementFeeSats } = args;
  const minimumFeeSats = minReplacementFeeSats(args);
  const conflictingFees = conflictingFeesSats(args);
  if (replacementFeeSats * originalVsize <= originalFeeSats * replacementVsize) {
    return { ok: false, reason: 'feerate-not-above-original', minimumFeeSats };
  }
  if (replacementFeeSats < conflictingFees) {
    return { ok: false, reason: 'fee-below-original', minimumFeeSats };
  }
  if (replacementFeeSats - conflictingFees < incrementalRelayFeeSats(replacementVsize)) {
    return { ok: false, reason: 'fee-increase-below-incremental-relay', minimumFeeSats };
  }
  return { ok: true };
}
