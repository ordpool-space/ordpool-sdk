import type { RecommendedFees } from '../cat21-mint/cat21.service.types.js';
import { FEE_RATE_DISPLAY_DECIMALS, roundFeeRate } from './fee-rate-display.js';
import { FEE_TIER_LABELS, FeeTierLabel } from './fee-tier-labels.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE } from './min-relay-fee.js';

/** The recommendation key of one fee tile. */
export type FeeTierKey = FeeTierLabel['key'];

/**
 * The tiles a fee rate selects: the key of every tier in `FEE_TIER_LABELS`
 * whose rate, as the tile shows it, equals the rate as the field shows it.
 * Both sides go through `roundFeeRate(…, decimals)`, so a click on a tile that
 * shows 1.81 selects that tile although the endpoint sent 1.812. Two tiers
 * with the same shown rate are both selected. A rate that is not a finite
 * number, or a missing recommendation, selects nothing.
 *
 * `decimals` defaults to `FEE_RATE_DISPLAY_DECIMALS`, the precision every
 * family fee bar shows; a page that shows fewer passes its own.
 */
export function matchFeeTiers(
  rate: number | null | undefined,
  tiers: RecommendedFees | null | undefined,
  decimals: number = FEE_RATE_DISPLAY_DECIMALS,
): FeeTierKey[] {
  if (!tiers || !isUsableNumber(rate) || !isDecimals(decimals)) return [];
  const shown = roundFeeRate(rate, decimals);
  return FEE_TIER_LABELS
    .filter(({ key }) => isUsableNumber(tiers[key]) && roundFeeRate(tiers[key], decimals) === shown)
    .map(({ key }) => key);
}

/**
 * Where the marker under the four fee tiles sits for a rate, from 0 (left
 * edge) to 1 (right edge), or `null` when the input cannot be placed.
 *
 * The strip is four equal tiles, slowest first (`FEE_TIER_LABELS`); the
 * middle of tile i sits at (i + 0.5) / 4. Tiles with the same shown rate form
 * one point at the mean of their middles, so a rate on Low = Medium sits
 * between the two tiles it selects (`matchFeeTiers`), and the marker moves
 * without a jump as the rate leaves them. Between two points the position is
 * linear in the rate.
 *
 * - Below the slowest tier: linear from the min relay fee
 *   (`BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE`, a rate that cannot relay below it)
 *   at 0 up to the slowest point; a rate at or under the min relay fee sits
 *   at 0.
 * - Above the fastest tier: linear up to 1 at twice the fastest rate, and 1
 *   beyond it.
 *
 * Rates are compared as the tiles show them (`roundFeeRate(…, decimals)`).
 * `null` for a rate that is not a finite number or is negative, a missing
 * recommendation, a tier that is not a positive number as shown, tiers that
 * are not ordered slowest to fastest, or `decimals` that is not a whole
 * number of zero or more.
 */
export function feeTierMarkerPosition(
  rate: number | null | undefined,
  tiers: RecommendedFees | null | undefined,
  decimals: number = FEE_RATE_DISPLAY_DECIMALS,
): number | null {
  if (!tiers || !isUsableNumber(rate) || rate < 0 || !isDecimals(decimals)) return null;
  const points = tierPoints(tiers, decimals);
  if (!points) return null;
  const shown = roundFeeRate(rate, decimals);

  const first = points[0];
  const last = points[points.length - 1];
  if (shown < first.rate) {
    const floor = roundFeeRate(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, decimals);
    if (shown <= floor) return 0;
    return between({ rate: floor, position: 0 }, first, shown);
  }
  if (shown > last.rate) {
    return Math.min(1, between(last, { rate: last.rate * 2, position: 1 }, shown));
  }
  // why: first.rate <= shown <= last.rate here, so an upper point exists and, unless it is hit exactly, is not the first
  const upper = points.findIndex(point => point.rate >= shown);
  const hit = points[upper];
  return hit.rate === shown ? hit.position : between(points[upper - 1], hit, shown);
}

interface MarkerPoint {
  rate: number;
  position: number;
}

/** The tiers as marker points, equal shown rates merged; `null` when a tier is unusable or out of order. */
function tierPoints(tiers: RecommendedFees, decimals: number): MarkerPoint[] | null {
  const count = FEE_TIER_LABELS.length;
  const points: { rate: number; middles: number[] }[] = [];
  for (const [i, { key }] of FEE_TIER_LABELS.entries()) {
    const value = tiers[key];
    if (!isUsableNumber(value)) return null;
    const rate = roundFeeRate(value, decimals);
    if (rate <= 0) return null;
    const middle = (i + 0.5) / count;
    const previous = points[points.length - 1];
    if (previous && rate < previous.rate) return null;
    if (previous && rate === previous.rate) previous.middles.push(middle);
    else points.push({ rate, middles: [middle] });
  }
  return points.map(({ rate, middles }) => ({
    rate,
    position: middles.reduce((sum, m) => sum + m, 0) / middles.length,
  }));
}

/** The position linear between two points at `rate`. */
function between(from: MarkerPoint, to: MarkerPoint, rate: number): number {
  return from.position + ((to.position - from.position) * (rate - from.rate)) / (to.rate - from.rate);
}

function isUsableNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isDecimals(decimals: number): boolean {
  return Number.isInteger(decimals) && decimals >= 0;
}
