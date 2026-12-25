/**
 * The error of a mint, transfer, bid or inscribe that no coin can pay for yet,
 * where there is no coin for anyone to decide about: nothing covers
 * (`insufficient-funds`), or the coins are still being checked
 * (`funding-scanning`). A coin somebody has to decide about is a
 * `FundingBlockedError`.
 *
 * `insufficient-funds` calls for bitcoin or a lower fee rate,
 * `funding-scanning` for another try in a moment; the preview's
 * `insufficientFunds` carries the amount, the address and the sentence.
 */

/** Stable code for why no coin pays. */
export type FundingNotReadyErrorCode = 'insufficient-funds' | 'funding-scanning';

/** What `FundingNotReadyError.toJSON()` returns. */
export interface FundingNotReadyErrorJson {
  name: 'FundingNotReadyError';
  code: FundingNotReadyErrorCode;
  message: string;
}

export class FundingNotReadyError extends Error {
  constructor(readonly code: FundingNotReadyErrorCode, message: string) {
    super(message);
    this.name = 'FundingNotReadyError';
  }

  /** The error as plain data, for an agent on the other side of a bridge. */
  toJSON(): FundingNotReadyErrorJson {
    return { name: 'FundingNotReadyError', code: this.code, message: this.message };
  }
}

/**
 * True for a `FundingNotReadyError`, also one from another copy of the SDK or
 * another realm: it checks `name` and `code` rather than the prototype.
 */
export function isFundingNotReadyError(err: unknown): err is FundingNotReadyError {
  if (err instanceof FundingNotReadyError) return true;
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'FundingNotReadyError' && (e.code === 'insufficient-funds' || e.code === 'funding-scanning');
}
