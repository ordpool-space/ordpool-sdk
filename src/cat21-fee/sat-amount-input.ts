import { NBSP } from '../format/mempool-format.js';

/** Every sat there can ever be, 21 000 000 BTC: no field takes a larger amount. */
const MAX_SATS = 2_100_000_000_000_000;

/** The message under an amount field whose text is not an amount. Every page shows these words; none writes its own. */
export const SAT_AMOUNT_INPUT_ERROR = `Enter whole sats without a comma or a point, for example 21${NBSP}000.`;

/** What a person typed into an amount field. An empty field is neither an amount nor a mistake. */
export type SatAmountInput =
  | { kind: 'empty' }
  | { kind: 'amount'; sats: number }
  | { kind: 'invalid'; message: string };

/**
 * Reads a text field for a price or an amount: digits, with spaces anywhere,
 * so an amount copied from a page ("21 000") goes back in. The spaces are the
 * ordinary one and the no-break one `formatSats` writes, no other.
 *
 * A comma or a point is refused rather than read: "21,000" is twenty-one
 * thousand to one reader and twenty-one to the next. `parseFeeRateInput` does
 * take a comma, because a fee rate has decimals and sats have none.
 *
 * It knows no minimum: what is too little depends on the action.
 */
export function parseSatAmountInput(raw: string): SatAmountInput {
  const digits = raw.replaceAll(' ', '').replaceAll(NBSP, '');
  if (digits === '') return { kind: 'empty' };
  const sats = /^[0-9]+$/.test(digits) ? Number(digits) : NaN;
  return sats <= MAX_SATS ? { kind: 'amount', sats } : { kind: 'invalid', message: SAT_AMOUNT_INPUT_ERROR };
}
