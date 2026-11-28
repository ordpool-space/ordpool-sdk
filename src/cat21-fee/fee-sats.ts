/**
 * The miner fee in whole sats for `vsize` vbytes at `feeRatePerVbyte` sat/vB,
 * rounded UP, so the effective rate (fee / vsize) is never below the rate the
 * user chose.
 *
 * Rounding up matches the node that relays the transaction: Bitcoin Core
 * v30.2 `CFeeRate::GetFee` (`src/policy/feerate.cpp`) evaluates the required
 * fee with `EvaluateFeeUp`, so a fee rounded to the nearest sat can land one
 * sat under the minimum relay fee at a fractional rate (154 vB at 0.1 sat/vB:
 * Core requires 16 sats, the nearest sat is 15). ord's `FeeRate::fee` rounds
 * to the nearest sat; at an integer rate both give the same amount.
 *
 * A product within floating-point noise of a whole number is that whole
 * number: 100 vB at 1.1 sat/vB is 110.00000000000001 in IEEE 754 and costs
 * 110 sats, not 111.
 */
export function feeSatsAtRate(vsize: number, feeRatePerVbyte: number): number {
  const exact = vsize * feeRatePerVbyte;
  const nearest = Math.round(exact);
  // 1e-6 sat, absolute: the error of one f64 multiply is about 1e-9 sat even
  // at a 10 BTC fee, while a rate with three decimals (Core's sat/kvB
  // resolution) times a whole vsize is never closer than 0.001 sat to a whole
  // number unless it is one.
  if (Math.abs(exact - nearest) <= 1e-6) {
    return nearest;
  }
  return Math.ceil(exact);
}
