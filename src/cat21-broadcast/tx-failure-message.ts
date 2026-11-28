/**
 * Why a cat-touching transaction did not go out, said in one plain sentence
 * that tells the person what to do. The raw text (a node's reject reason, a
 * wallet's refusal, a fetch error) stays in the snapshot's `errorMessage` for
 * agents and logs; a page shows `userMessage` and never the raw text.
 *
 * The node texts are Bitcoin Core v30.2's reject reasons, matched as
 * substrings because a broadcaster wraps them (electrs answers
 * `sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}`):
 *   - src/validation.cpp: "min relay fee not met", "mempool min fee not met",
 *     "mempool full", "insufficient fee" (a replacement), "too many potential
 *     replacements", "bad-txns-inputs-missingorspent",
 *     "bad-txns-spends-conflicting-tx", "txn-mempool-conflict",
 *     "txn-already-in-mempool", "txn-already-known", "too-long-mempool-chain",
 *     "bad-txns-nonstandard-inputs", "max feerate exceeded", "non-final";
 *   - src/policy/policy.cpp: "version", "tx-size", "scriptpubkey",
 *     "bare-multisig", "dust";
 *   - src/rpc/mempool.cpp: "max-fee-exceeded", "missing-inputs";
 *   - src/common/messages.cpp: "Transaction outputs already in utxo set",
 *     "Fee exceeds maximum configured by user".
 */

/** The kind of failure, for a caller that branches on it instead of the text. */
export type TxFailureCode =
  | 'fee-below-relay-minimum'
  | 'replacement-fee-too-low'
  | 'inputs-missing-or-spent'
  | 'already-sent'
  | 'unconfirmed-chain-too-long'
  | 'fee-above-node-maximum'
  | 'not-standard'
  | 'wallet-declined'
  | 'network-unreachable'
  | 'unknown';

export interface TxFailure {
  code: TxFailureCode;
  /** One sentence for the person, with what to do next. */
  userMessage: string;
}

const MESSAGES: Record<TxFailureCode, string> = {
  'fee-below-relay-minimum':
    'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
  'replacement-fee-too-low':
    'This replaces a pending transaction and has to pay more than it did. Nothing was sent. Raise the fee rate and try again.',
  'inputs-missing-or-spent':
    'A coin this transaction spends is already spent or no longer available. Nothing was sent. Refresh your wallet and try again.',
  'already-sent':
    'This transaction is already on the network. Check your wallet history before you try again.',
  'unconfirmed-chain-too-long':
    'Too many of your transactions are still waiting for confirmation. Nothing was sent. Wait for one to confirm, then try again.',
  'fee-above-node-maximum':
    'The fee is above the safety limit of the node that would send it. Nothing was sent. Lower the fee rate and try again.',
  'not-standard':
    'Bitcoin nodes do not pass on this transaction as it was built. Nothing was sent. Please report this.',
  'wallet-declined':
    'The signature was declined in the wallet. Nothing was sent.',
  'network-unreachable':
    'The network could not be reached, so the transaction may not have been sent. Check your connection and your wallet history, then try again.',
  'unknown':
    'Something went wrong and the transaction was not sent. Try again, and report it if it keeps happening.',
};

/** Substrings per code, checked in this order; the first match wins. */
const PATTERNS: ReadonlyArray<[TxFailureCode, ReadonlyArray<string>]> = [
  ['replacement-fee-too-low', ['insufficient fee', 'too many potential replacements']],
  ['fee-below-relay-minimum', ['min relay fee not met', 'mempool min fee not met', 'mempool full']],
  ['inputs-missing-or-spent', [
    'bad-txns-inputs-missingorspent', 'missing-inputs', 'inputs missing or spent',
    'bad-txns-spends-conflicting-tx', 'txn-mempool-conflict',
  ]],
  ['already-sent', ['txn-already-in-mempool', 'txn-already-known', 'transaction outputs already in utxo set']],
  ['unconfirmed-chain-too-long', ['too-long-mempool-chain']],
  ['fee-above-node-maximum', ['max-fee-exceeded', 'max feerate exceeded', 'fee exceeds maximum configured by user']],
  ['not-standard', ['bad-txns-nonstandard-inputs', 'non-mandatory-script-verify-flag', 'mandatory-script-verify-flag-failed']],
  ['wallet-declined', ['user rejected', 'user denied', 'user canceled', 'user cancelled', 'request rejected']],
  ['network-unreachable', ['failed to fetch', 'fetch failed', 'networkerror', 'econnrefused', 'etimedout', 'network request failed', 'load failed']],
];

/**
 * Policy reasons that are ordinary words ("dust", "version"), matched only as
 * the whole reason (`"message":"dust"`, `RPC error: dust`, `dust, 100 < 294`, a bare `dust`),
 * so a builder message that mentions a dust limit is not read as a node
 * refusal.
 */
const SHORT_POLICY_REASON = /(^|"|: )(dust|tx-size|scriptpubkey|bare-multisig|version|non-final)("|,|$)/;

/** The code and the sentence for a failure's raw text (`errorMessage`). */
export function describeTxFailure(detail: string): TxFailure {
  const text = detail.toLowerCase();
  for (const [code, needles] of PATTERNS) {
    if (needles.some((n) => text.includes(n))) return { code, userMessage: MESSAGES[code] };
    if (code === 'not-standard' && SHORT_POLICY_REASON.test(text)) return { code, userMessage: MESSAGES[code] };
  }
  return { code: 'unknown', userMessage: MESSAGES.unknown };
}

/** The failure fields of the mint, transfer and create-offer snapshots. */
export interface TxFailureSnapshotFields {
  /** The raw failure text (a node's reject reason, a wallet's refusal), for agents and logs. A page shows `userMessage`. */
  errorMessage: string | null;
  /** One plain sentence with what to do, derived from `errorMessage`; `null` when there is no error. */
  userMessage: string | null;
  /** The kind of failure behind `errorMessage`, for a caller that branches on it; `null` when there is no error. */
  failureCode: TxFailureCode | null;
}

/**
 * The `userMessage` and `failureCode` an orchestrator snapshot carries beside
 * `errorMessage`: both `null` when there is no error.
 */
export function txFailureFields(errorMessage: string | null): { userMessage: string | null; failureCode: TxFailureCode | null } {
  if (errorMessage === null) return { userMessage: null, failureCode: null };
  const { code, userMessage } = describeTxFailure(errorMessage);
  return { userMessage, failureCode: code };
}
