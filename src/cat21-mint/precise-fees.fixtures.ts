import { RecommendedFees } from './cat21.service.types.js';

/**
 * A real `/api/v1/fees/precise` response, captured from api.ordpool.space on
 * 2026-12-08T14:13:21Z: the endpoint `Cat21Service.recommendedFees$` polls,
 * and the same numbers mempool's websocket pushes to ordpool.space's fee bar.
 * Frozen sample, so the numbers do not drift.
 *
 * `recommendedFeesFixture` is the other endpoint, `/api/v1/fees/recommended`
 * (every tier rounded up to a whole sat/vB, floor 1), which third-party wallets
 * call on mempool.space. A spec standing in for what the SDK polls uses this
 * one; a spec shielding a wallet's own fee call uses that one.
 *
 * The three decimals are what the endpoint sends; `recommendedFees$` rounds
 * them with `roundFeeRate`. A spec that needs the tiers further apart states
 * the invented spread at its own call site:
 *
 *     preciseFeesFixture({ fastestFee: 40, halfHourFee: 20, hourFee: 10 })
 */
export function preciseFeesFixture(overrides: Partial<RecommendedFees> = {}): RecommendedFees {
  return {
    fastestFee: 3.012,
    halfHourFee: 1.812,
    hourFee: 0.861,
    economyFee: 0.2,
    minimumFee: 0.1,
    ...overrides,
  };
}
