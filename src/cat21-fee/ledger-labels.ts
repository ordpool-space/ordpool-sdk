/**
 * The row labels of the cost ledger a mint, inscribe or cube form shows under
 * its action: what the person pays, what they get and where the rest goes.
 * One set for every page, so ordpool.space, cat21.space and cubes name the
 * same row the same way.
 */

/** What the action creates for the person: a cat (mint), an inscription (inscribe), a cube. */
export type LedgerAssetKind = 'cat' | 'inscription' | 'cube';

export const LEDGER_LABELS = {
  /** The fee the miners get, for a one-transaction action. */
  networkFee: 'Network fee',
  /** The commit transaction's row of an inscribe. */
  commit: 'Commit',
  /** The reveal transaction's row of an inscribe. */
  reveal: 'Reveal',
  /** The output that carries what the action creates: "Your new cat", "Your new inscription", "Your new cube". */
  newAsset: (kind: LedgerAssetKind): string => `Your new ${kind}`,
  /** The change output back to the person's payment address. */
  change: 'Change back to you',
  /** Change below the address's dust floor, counted in the fee: the miners keep it instead of an output. */
  leftoverToMiners: 'Leftover to the miners',
  /** The funding coin the action spends. */
  paidFrom: 'Paid from',
} as const;
