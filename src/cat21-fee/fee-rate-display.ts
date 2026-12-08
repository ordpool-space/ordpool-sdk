import type { RecommendedFees } from '../cat21-mint/cat21.service.types.js';

/**
 * A fee rate as every ordpool-family page shows it and computes with: at most
 * two decimals, rounded half up on the decimal digits (2.793 → 2.79,
 * 2.795 → 2.8, 3 → 3). Two decimals cover the 0.1 sat/vB min relay fee
 * (`BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE`) with room to spare.
 *
 * Rounds via the decimal exponent (`2.795e2`) rather than `rate * 100`, which
 * is binary floating point and turns 1.005 into 100.49999…, rounding down.
 * The rule matches Angular's `formatNumber(rate, 'en-US', '1.0-2')`, which
 * ordpool.space's fee bar uses for the same numbers.
 */
export function roundFeeRate(rate: number): number {
  if (!Number.isFinite(rate)) return rate;
  return Number(`${Math.round(Number(`${rate}e2`))}e-2`);
}

/** Every tier of a fee recommendation through `roundFeeRate`. */
export function roundRecommendedFees(fees: RecommendedFees): RecommendedFees {
  return {
    fastestFee: roundFeeRate(fees.fastestFee),
    halfHourFee: roundFeeRate(fees.halfHourFee),
    hourFee: roundFeeRate(fees.hourFee),
    economyFee: roundFeeRate(fees.economyFee),
    minimumFee: roundFeeRate(fees.minimumFee),
  };
}
