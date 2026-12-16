/**
 * The proceeds line a seller reads before signing an accepted bid: the
 * headline and the rows of its ledger. One function for every surface, so
 * cat21.space and cat21-wallet show the same rows with the same total.
 */

import type { Cat21BidValidationResult } from '../cat21-bid/cat21-bid.types.js';
import { LEDGER_LABELS } from './ledger-labels.js';

/** One row of the proceeds ledger. */
export interface ProceedsLedgerRow {
  label: string;
  sats: number;
  /** Comes back to the seller with the price but is not income, so not part of the total. */
  back?: true;
}

export interface ProceedsLedger {
  /** The headline: what the seller earns, the price. */
  totalSats: number;
  /** The price, then the cat's sats that come back with it. */
  rows: readonly ProceedsLedgerRow[];
}

/**
 * The seller's proceeds for a bid as `validateCat21BidPsbt` (and the
 * accept orchestrator's preview) report it.
 *
 * Output 1 pays the seller the price plus the value of the coin the cat sat
 * on. The headline is the price alone: the coin's value was the seller's
 * before the sale, so adding it would overstate the gain by the whole coin.
 * That value is the "Cat's sats back to you" row, marked `back` like change in
 * a cost line, so the rows without `back` add up to the total. It is the
 * seller input's value, not output 0's: output 0 is where the cat lands for
 * the buyer and may hold a different amount.
 */
export function buildProceedsLedger(
  bid: Pick<Cat21BidValidationResult, 'pricePaidSats' | 'sellerInputValueSats'>,
): ProceedsLedger {
  return {
    totalSats: bid.pricePaidSats,
    rows: [
      { label: LEDGER_LABELS.price, sats: bid.pricePaidSats },
      { label: LEDGER_LABELS.catSatsBack, sats: bid.sellerInputValueSats, back: true },
    ],
  };
}
