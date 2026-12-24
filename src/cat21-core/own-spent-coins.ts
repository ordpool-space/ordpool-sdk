/**
 * The list behind `own-spends.ts`. It stands alone and loads no package,
 * because the coin read (`cat-utxo-content`) asks it too, and that entry loads
 * none.
 */

/** A transaction this page sent and the node accepted. */
export interface OwnSpend {
  txid: string;
  spends: string[];
  outputs: Array<{ script: string; value: number }>;
  askedAt: number | null;
  /** The first of the answers in a row that the node does not know it. */
  missingSince: number | null;
  /** The node does not know it any more (`ask`). */
  isLost: boolean;
  confirmedAt: number | null;
}

/** Written only by `own-spends.ts`. */
export const byTxid = new Map<string, OwnSpend>();
export const byOutpoint = new Map<string, OwnSpend>();

/** The coins of the transactions being sent right now, one entry per attempt: `<txid>:<vout>` and who spends it. */
export const beingSent = new Set<ReadonlyMap<string, string>>();

/** Whether a transaction sent from this page spends the coin. */
export function isOwnSpend(outpoint: string): boolean {
  return byOutpoint.has(outpoint);
}
