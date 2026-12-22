/**
 * The three failure fields of the inscribe snapshot, always written together:
 * every failure has a code and a sentence, and no exception's raw text is
 * what a person reads.
 */
import { NO_TX_FAILURE, type TxFailureCode, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { InscribeInputError, type InscribeErrorCode } from './inscribe-errors.js';

/** Why an inscribe failed: a refusal of its input, or a failure any transaction can have. */
export type InscribeFailureCode = InscribeErrorCode | TxFailureCode;

export interface InscribeFailureFields {
  errorMessage: string;
  userMessage: string;
  failureCode: InscribeFailureCode;
}

/** What a snapshot write takes for them: all three set, all three cleared, or none. */
export type InscribeFailurePatch =
  | InscribeFailureFields
  | typeof NO_TX_FAILURE
  | { errorMessage?: never; userMessage?: never; failureCode?: never };

/** An `InscribeInputError` keeps its own code and sentence; anything else gets those of `other`, by what was being done. */
export function inscribeFailure(err: unknown, other: (raw: string) => TxFailureFieldsSet): InscribeFailureFields {
  return err instanceof InscribeInputError
    ? { errorMessage: errorMessage(err), userMessage: err.userMessage, failureCode: err.code }
    : other(errorMessage(err));
}
