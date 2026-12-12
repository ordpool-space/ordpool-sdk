import type { RecommendedFees } from '../cat21-mint/cat21.service.types.js';

/**
 * The number of decimals every ordpool-family page shows a fee rate with:
 * ordpool.space's fee bar (`app-fee-rate`, "1.0-2"), cat21.space's fee bar
 * (`formatFeeRateInput`) and cubes' presets (`recommendedFees$`, already
 * rounded). Two decimals cover the 0.1 sat/vB min relay fee
 * (`BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE`) with room to spare.
 */
export const FEE_RATE_DISPLAY_DECIMALS = 2;

/**
 * A fee rate as every ordpool-family page shows it and computes with: at most
 * `decimals` decimals (default `FEE_RATE_DISPLAY_DECIMALS`), rounded half up
 * on the decimal digits (2.793 → 2.79, 2.795 → 2.8, 3 → 3).
 *
 * Rounds via the decimal exponent (`2.795e2`) rather than `rate * 100`, which
 * is binary floating point and turns 1.005 into 100.49999…, rounding down.
 * A rate JavaScript prints in exponent notation (`1e-7`) has its exponent
 * shifted instead of a second one appended, which would not parse.
 * The rule matches Angular's `formatNumber(rate, 'en-US', '1.0-2')`, which
 * ordpool.space's fee bar uses for the same numbers.
 */
export function roundFeeRate(rate: number, decimals: number = FEE_RATE_DISPLAY_DECIMALS): number {
  if (!Number.isFinite(rate)) return rate;
  return shiftDecimal(Math.round(shiftDecimal(rate, decimals)), -decimals);
}

/** `value * 10^by` in decimal, through the exponent of the number's own text. */
function shiftDecimal(value: number, by: number): number {
  const [mantissa, exponent = '0'] = String(value).split('e');
  return Number(`${mantissa}e${Number(exponent) + by}`);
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
