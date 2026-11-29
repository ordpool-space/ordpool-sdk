/**
 * Guess-free fee resolution for a cat-touching tx (mint / transfer / offer).
 *
 * The miner fee is `vsize x feeRate`, but the vsize depends on the fee: a
 * change output is present only while the leftover clears the dust floor, and a
 * cat tx has exactly two possible sizes — WITH a change output, or WITHOUT
 * (leftover absorbed into the fee). Instead of seeding the sizing pass with a
 * vB estimate, this measures both forms from real builds:
 *
 *   1. Build at fee 0 -> the WITH-CHANGE form (leftover is maximal, so a change
 *      output is present); its vsize gives the with-change fee.
 *   2. If that fee fits the budget, settle at it (a shrink to the no-change form
 *      between the two passes is absorbed by the builder and reflected in the
 *      returned `finalFeeSats`).
 *   3. Otherwise spend the WHOLE budget as fee (no change output; always a valid
 *      build for a covered coin) and accept iff that still clears the requested
 *      rate for the no-change size. This is the case the old fixed-ceiling path
 *      wrongly rejected: a coin that fits a no-change tx but not the inflated
 *      ceiling.
 *
 * `feeBudgetSats` is the sats spendable on fee = inputs total - the fixed
 * outputs (cat postage + tip, plus price + preserved value for offers). The
 * `simulate` callback MUST accept any fee in `[0, feeBudgetSats]` without
 * throwing (the builder only rejects a fee exceeding the budget). Returns the
 * pass-2 simulation (whose `finalFeeSats` is the realised fee, sub-dust absorb
 * included), or `null` when even the whole budget can't meet the rate.
 */

import { feeSatsAtRate } from './fee-sats.js';
export interface CatTxFeeSimulation {
  vsize: number;
  /** Realised miner fee for this build = requested fee + any absorbed sub-dust change. */
  finalFeeSats: number;
  /**
   * What the fee pays beyond the requested rate at the size actually built:
   * `finalFeeSats - feeSatsAtRate(vsize, rate)`. It is the leftover that could
   * not come back as change because it fell below the dust floor (or because
   * the change output it needs would cost more than it carries), so the miners
   * get it. `0` means the coin pays the rate: a change output carries the rest,
   * or the coin had nothing left over. `resolveCatTxFee` sets it on every
   * result; a `simulate` does not report it.
   *
   * Carried because the two situations a coin can be in are different and a
   * user can act on only one: a coin that cannot fund the spend is unavailable,
   * while a coin that funds it but folds its leftover into the fee is usable
   * and over-pays. Consumers must not re-derive that from the funding targets;
   * a rule re-implemented in three surfaces drifts in three directions.
   */
  absorbedSubDustSats?: number;
}

export interface ResolveCatTxFeeArgs<T extends CatTxFeeSimulation> {
  /** Build + measure the tx at an absolute miner fee within `[0, feeBudgetSats]`. */
  simulate: (feeSats: number) => T;
  feeRatePerVbyte: number;
  /** Max sats spendable on fee = inputs total - fixed outputs. */
  feeBudgetSats: number;
}

export function resolveCatTxFee<T extends CatTxFeeSimulation>(
  args: ResolveCatTxFeeArgs<T>,
): (T & { absorbedSubDustSats: number }) | null {
  const { simulate, feeRatePerVbyte: rate, feeBudgetSats: budget } = args;
  // Measured against the built size, not against the fee the build was asked
  // for: a no-change build is asked for the whole budget, and a folded build
  // was asked for the with-change fee of a larger transaction. Either way the
  // request hides what the fee pays above the rate.
  const priced = (sim: T): T & { absorbedSubDustSats: number } =>
    ({ ...sim, absorbedSubDustSats: sim.finalFeeSats - feeSatsAtRate(sim.vsize, rate) });
  if (!(rate > 0)) throw new Error('feeRatePerVbyte must be positive');
  if (budget < 0) return null;

  // With-change form: fee 0 keeps the leftover maximal, so a change output is
  // present and we measure the larger of the two possible sizes.
  const withChange = simulate(0);
  const withChangeFee = feeSatsAtRate(withChange.vsize, rate);
  if (withChangeFee <= budget) {
    // Affordable. Settle at that fee; if the leftover now falls below dust the
    // builder drops the change output and folds it into `finalFeeSats`.
    const settled = simulate(withChangeFee);
    if (feeSatsAtRate(settled.vsize, rate) <= budget) return priced(settled);
  }

  // With-change doesn't fit the budget. Spend the whole budget as fee (no change
  // output; always a valid build for a covered coin) and accept iff that clears
  // the requested rate for the no-change size.
  const noChange = simulate(budget);
  if (budget >= feeSatsAtRate(noChange.vsize, rate)) return priced(noChange);
  return null;
}
