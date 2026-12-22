// Without an import of its own: `tx-failure-message` is part of the subpaths that load without any package.

/**
 * The first two sentences of every `BroadcastNotSentError`. `describeTxFailure`
 * reads them as `broadcast-busy`, so the error keeps its kind when only its
 * text travels on (an orchestrator's `errorMessage`).
 */
export const BROADCAST_NOT_SENT_LEAD = 'The network is busy and did not take the transaction. Nothing was sent.';

/**
 * The first two sentences of every `BroadcastOutcomeUnknownError`.
 * `describeTxFailure` reads them as `broadcast-outcome-unknown`.
 */
export const BROADCAST_OUTCOME_UNKNOWN_LEAD = 'The transaction may have been sent. Check your wallet activity before you try again.';
