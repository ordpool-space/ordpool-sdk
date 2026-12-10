import { submitToSlipstream } from './slipstream.helper.js';

/**
 * Standard-relay weight ceiling — matches Bitcoin Core's
 * `MAX_STANDARD_TX_WEIGHT` (400 000 WU = 100 kvB). Above this the
 * public mempool rejects as non-standard and the dispatcher routes
 * to Slipstream (which bypasses standardness).
 *
 * Plain CAT-21 mints (~150 vB) never hit this. Slipstream is the
 * explicit fallback for oversize cases (large witness payload,
 * coin-consolidation alongside a mint, etc.).
 */
export const STANDARD_TX_WEIGHT_LIMIT = 400_000;

/**
 * Broadcast channel. `'slipstream'` carries only oversize txs (see
 * `slipstream.helper.ts`); every CAT-21 flow we ship is a few hundred vB
 * and standard, so it takes `'mempool'`.
 */
export type Cat21BroadcastChannel = 'mempool' | 'slipstream';

export interface Cat21BroadcastDecision {
  channel: Cat21BroadcastChannel;
  reason: string;
}

export interface Cat21BroadcastInput {
  /** Raw transaction hex (signed + finalized). */
  hex: string;
  /** Tx weight in weight units. From `tx.weight` on `@scure/btc-signer`. */
  weight: number;
}

export interface Cat21BroadcastOptions {
  /**
   * Force a specific channel regardless of weight. When omitted the
   * dispatcher uses `decideBroadcastChannel`.
   */
  forceChannel?: Cat21BroadcastChannel;
  signal?: AbortSignal;
  /** Slipstream base URL override. */
  slipstreamBaseUrl?: string;
  /**
   * Optional Slipstream client code, forwarded as `client_code`. It lowers
   * the fee floor for that client and is not authentication (see
   * `slipstream.helper.ts`). Omitted means the public floor applies.
   */
  slipstreamClientCode?: string;
  /** Allows tests + node-only environments to inject a fetch impl. */
  fetchImpl?: typeof fetch;
}

export interface Cat21BroadcastResult {
  txid: string;
  channel: Cat21BroadcastChannel;
}

/**
 * Picks the channel: `'slipstream'` above `STANDARD_TX_WEIGHT_LIMIT` or
 * when forced, `'mempool'` otherwise. cat21-wallet's cat21_* broadcasts go
 * through `broadcastCat21`; their txs are standard-weight, so the
 * Slipstream branch fires only for an oversize tx (large witness bundled
 * with a cat, future protocol experiments).
 *
 * Before relying on the Slipstream branch, re-verify its contract per
 * `slipstream.helper.ts`.
 *
 * Decision-only entry point — deterministic given the input + options,
 * no side effects.
 */
export function decideBroadcastChannel(
  input: Cat21BroadcastInput,
  options: Cat21BroadcastOptions = {}
): Cat21BroadcastDecision {
  if (options.forceChannel) {
    return {
      channel: options.forceChannel,
      reason: `forced by caller (forceChannel=${options.forceChannel})`,
    };
  }
  if (input.weight > STANDARD_TX_WEIGHT_LIMIT) {
    return {
      channel: 'slipstream',
      reason: `weight ${input.weight} exceeds standard ceiling ${STANDARD_TX_WEIGHT_LIMIT}`,
    };
  }
  return {
    channel: 'mempool',
    reason: 'standard-weight tx, public mempool is sufficient',
  };
}

/**
 * The thin wrapper over `decideBroadcastChannel` + the mempool/Slipstream
 * branches. cat21-wallet calls it for its cat21_* broadcasts.
 *
 * The `broadcastViaMempool` callback is supplied by the consumer so the
 * SDK stays decoupled from any specific Esplora endpoint. The endpoint
 * is always **our own** electrs / ordpool backend — never mempool.space
 * (their API rejects our host by ban, and they're a competitor anyway;
 * see the workspace `CLAUDE.md` HARD RULE "Never call mempool.space from
 * shipping code").
 *
 * Failure mode: never silently retries. If Slipstream rejects, the caller
 * decides whether to fall back to the mempool callback. Auto-retry across
 * channels risks double-broadcast and is the caller's policy decision.
 */
export async function broadcastCat21(
  input: Cat21BroadcastInput,
  broadcastViaMempool: (hex: string) => Promise<string>,
  options: Cat21BroadcastOptions = {}
): Promise<Cat21BroadcastResult> {
  const decision = decideBroadcastChannel(input, options);

  if (decision.channel === 'slipstream') {
    const res = await submitToSlipstream(input.hex, {
      baseUrl: options.slipstreamBaseUrl,
      clientCode: options.slipstreamClientCode,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
    return { txid: res.txid, channel: 'slipstream' };
  }

  const txid = await broadcastViaMempool(input.hex);
  return { txid, channel: 'mempool' };
}
