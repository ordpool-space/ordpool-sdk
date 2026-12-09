import type { RecommendedFees } from '../cat21-mint/cat21.service.types.js';

/** A tier of the fee strip: the mempool recommendation it reads and the word the strip shows for it. */
export interface FeeTierLabel {
  key: Exclude<keyof RecommendedFees, 'minimumFee'>;
  label: string;
}

/**
 * The fee strip's tiers, slowest first, as every page shows them. Each label
 * names the mempool recommendation (`/api/v1/fees/precise`) under `key`.
 * `minimumFee` has no tier. No SDK gate reads it: a typed rate is checked
 * against the node's min relay fee (`BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE`),
 * not against the mempool minimum, which a full mempool raises above it.
 */
export const FEE_TIER_LABELS: readonly FeeTierLabel[] = [
  { key: 'economyFee', label: 'No priority' },
  { key: 'hourFee', label: 'Low' },
  { key: 'halfHourFee', label: 'Medium' },
  { key: 'fastestFee', label: 'High' },
];
