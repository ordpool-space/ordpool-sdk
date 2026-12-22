import { roundFeeRate } from './fee-rate-display.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE } from './min-relay-fee.js';

/**
 * The highest fee rate a family fee field accepts, in sat/vB. A sanity cap,
 * not a protocol limit: it catches a slipped key ("15000" for "1.5") before a
 * person pays thousands of times the going rate. The same number every page
 * passes to the operation gates as `maxFeeRatePerVbyte`.
 */
export const FEE_RATE_INPUT_MAX_SAT_PER_VBYTE = 1000;

/**
 * What a person typed into a fee field, as a rate, or `null` when it is not a
 * number. The field is a text field with `inputmode="decimal"` on every page,
 * never `type="number"`, whose display follows the operating system's locale
 * ("1,51" beside a fee bar reading "1.51"). A comma is read as the decimal
 * point, so "1,5" and "1.5" are the same rate; surrounding spaces are ignored.
 */
export function parseFeeRateInput(raw: string): number | null {
  const text = raw.trim().replace(',', '.');
  if (text === '') return null;
  const rate = Number(text);
  return Number.isFinite(rate) ? rate : null;
}

/** A rate as a fee field shows it: `roundFeeRate`, decimal point, no grouping ("1.51", "0.2", "250"). */
export function formatFeeRateInput(rate: number): string {
  return String(roundFeeRate(rate));
}

/**
 * The message under a fee field for a parsed rate, or `null` when the rate is
 * usable. Every page shows these words; none writes its own.
 */
export function feeRateInputError(rate: number | null): string | null {
  if (rate === null || Number.isNaN(rate)) return 'Enter a fee rate.';
  if (rate < BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE) {
    return `Enter at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE} sat/vB; lower rates do not relay.`;
  }
  if (rate > FEE_RATE_INPUT_MAX_SAT_PER_VBYTE) {
    return `Enter at most ${FEE_RATE_INPUT_MAX_SAT_PER_VBYTE} sat/vB.`;
  }
  return null;
}
