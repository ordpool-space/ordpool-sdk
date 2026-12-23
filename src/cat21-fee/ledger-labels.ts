/**
 * The row labels of the cost ledger a mint, inscribe, bid, sale or cube form shows under
 * its action: what the person pays, what they get and where the rest goes.
 * One set for every page, so ordpool.space, cat21.space and cubes name the
 * same row the same way.
 */

import { shortenIdentifier } from './coin-card.js';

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
  /**
   * What goes to the miners beyond the chosen rate because the leftover cannot come back:
   * after paying for its own change output it would be below the address's dust floor.
   */
  leftoverToMiners: 'Leftover to the miners',
  /** What a bid or a sale pays the seller. */
  price: 'Price',
  /**
   * The seller's row on every sale of a cat, an ask or an accepted bid: the value of
   * the coin the cat sat on, which the seller gets back together with the price.
   */
  catSatsBack: 'Cat\u2019s sats back to you',
  /**
   * The buyer's row on a bid: the value of the coin the cat sits on. The buyer pays
   * it to the seller on top of the price and receives it with the cat.
   */
  catSatsWithCat: 'Sats that come with the cat',
  /** A tip paid as its own output, the address shortened to its first and last eight characters: the page puts the full `address` in the row's `title`. */
  tipTo: (address: string): string => `Tip to ${shortenIdentifier(address)}`,
  /** The funding coin the action spends. */
  paidFrom: 'Paid from',
} as const;
