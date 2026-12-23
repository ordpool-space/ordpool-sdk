/**
 * The failure fields of the inscribe snapshot, always written together:
 * every failure has a code and a sentence, and no exception's raw text is
 * what a person reads.
 */
import type { SentenceCount } from '../cat21-core/asset-names.js';
import { NO_TX_FAILURE, type TxFailureCode, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import type { SentencePart } from '../format/amount-sentence.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { InscribeInputError, type InscribeErrorCode } from './inscribe-errors.js';

/** Why an inscribe failed: a refusal of its input, or a failure any transaction can have. */
export type InscribeFailureCode = InscribeErrorCode | TxFailureCode;

export interface InscribeFailureFields {
  errorMessage: string;
  userMessage: string;
  /** The assets behind every count in `userMessage`. */
  userMessageCounts: SentenceCount[];
  /** `userMessage` for `sentenceWithFiat`. Absent: it names no amount of money. */
  userMessageParts?: SentencePart[];
  failureCode: InscribeFailureCode;
}

/** What a snapshot write takes for them: all set, all cleared, or none. */
export type InscribeFailurePatch =
  | InscribeFailureFields
  | typeof NO_TX_FAILURE
  | { errorMessage?: never; userMessage?: never; userMessageCounts?: never; userMessageParts?: never; failureCode?: never };

/** An `InscribeInputError` keeps its own code and sentence; anything else gets those of `other`, by what was being done. */
export function inscribeFailure(err: unknown, other: (raw: string) => TxFailureFieldsSet): InscribeFailureFields {
  return err instanceof InscribeInputError
    ? { errorMessage: errorMessage(err), userMessage: err.userMessage, userMessageCounts: err.userMessageCounts, userMessageParts: err.userMessageParts, failureCode: err.code }
    : other(errorMessage(err));
}
