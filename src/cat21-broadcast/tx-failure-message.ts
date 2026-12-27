import type { SentenceCount, ToldSentence } from '../cat21-core/asset-names.js';
import { BROADCAST_NOT_SENT_LEAD, BROADCAST_OUTCOME_UNKNOWN_LEAD } from './broadcast-leads.js';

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
 *     "txn-same-nonwitness-data-in-mempool", "bip125-replacement-disallowed",
 *     "replacement-adds-unconfirmed" (both: another pending transaction spends the coin),
 *     "bad-txns-nonstandard-inputs", "max feerate exceeded", "non-final", "non-BIP68-final",
 *     "mempool-script-verify-flag-failed", "block-script-verify-flag-failed" (older nodes:
 *     "mandatory-script-verify-flag-failed" and its non-mandatory twin);
 *   - src/policy/policy.cpp: "version", "tx-size", "scriptpubkey",
 *     "bare-multisig", "dust";
 *   - src/rpc/mempool.cpp: "max-fee-exceeded", "missing-inputs";
 *   - src/common/messages.cpp: "Transaction outputs already in utxo set",
 *     "Fee exceeds maximum configured by user".
 */

/**
 * The kind of failure, for a caller that branches on it instead of the text.
 * The first group is a transaction that was signed or sent and did not go
 * out, or whose outcome is not known ('broadcast-outcome-unknown', 'unknown');
 * the last group happens before anything is signed (loading the coins,
 * pricing them, reading a pasted bid, a preview that is behind) and never says a
 * transaction was not sent.
 */
export type TxFailureCode =
  | 'fee-below-relay-minimum'
  | 'replacement-fee-too-low'
  | 'inputs-missing-or-spent'
  | 'already-sent'
  /** The paying coin is spent, and whether by this very transaction is not known; one code per action (`COIN_SPENT_SENTENCES`). */
  | 'mint-coin-spent'
  | 'transfer-coin-spent'
  | 'accept-coin-spent'
  | 'unconfirmed-chain-too-long'
  | 'fee-above-node-maximum'
  | 'not-standard'
  /** The transaction may only go into a later block, by its lock time or by the age a coin of it has to reach. */
  | 'not-accepted-yet'
  /** A signature or another script of the transaction does not check out; Core reports both under one text. */
  | 'signature-or-script-refused'
  | 'wallet-declined'
  /** The wallet was disconnected or switched before it signed; nothing was sent, or for a bid nothing was published. */
  | 'wallet-left'
  | 'wallet-left-unpublished'
  /** The wallet does not know this site as connected and asked nobody to sign. */
  | 'wallet-not-connected'
  /** The wallet returned another transaction than the one it was asked to sign; nothing was sent, or for a bid nothing was published. */
  | 'wallet-changed-transaction'
  | 'wallet-changed-transaction-unpublished'
  /** The wallet's signature leaves part of the transaction open for others to change; nothing was sent, or for a bid nothing was published. */
  | 'wallet-signed-partly'
  | 'wallet-signed-partly-unpublished'
  | SignedPsbtProblemCode
  /** What was said about a coin does not match the transaction that made it; no wallet was asked. */
  | 'coin-details-differ'
  /** A bid states another value for the seller's coin than the coin has; no wallet was asked. */
  | 'bid-value-differs'
  | 'network-unreachable'
  | 'broadcast-busy'
  | 'broadcast-outcome-unknown'
  | 'unknown'
  | 'coins-unavailable'
  | 'preview-failed'
  | 'bid-unreadable'
  | 'preview-stale'
  | 'cat-utxo-refused'
  /** The coin the action spends is already spent, in a block or in the mempool; the sentence names the action. */
  | 'outpoint-spent';

export interface TxFailure {
  code: TxFailureCode;
  /** One sentence for the person, with what to do next. */
  userMessage: string;
}

export const WALLET_LEFT =
  'You disconnected the wallet or switched accounts before it signed, so nothing was sent. Connect it and try again.';
export const WALLET_LEFT_UNPUBLISHED =
  'You disconnected the wallet or switched accounts before it signed, so nothing was published. Connect it and try again.';

export const WALLET_NOT_CONNECTED =
  'Your wallet is not connected to this site any more. Connect it and try again.';

/** An action whose signed transaction a wallet outside the browser can send by itself. */
export type CoinSpentAction = 'mint' | 'transfer' | 'accept';

/** What is said when a coin of the signed transaction is spent and the node does not name this transaction as the reason. */
export const COIN_SPENT_SENTENCES: Record<CoinSpentAction, string> = {
  mint: 'The coin that pays for this mint is already spent. If you sent it from your wallet, your cat is on its way. If you did not, refresh your wallet and start again.',
  transfer: 'A coin of this transfer is already spent. If you sent it from your wallet, your cat is on its way. If you did not, refresh your wallet and start again.',
  accept: 'A coin of this sale is already spent. If you sent it from your wallet, the sale is on its way. If you did not, refresh your wallet and check the bid again.',
};

export const WALLET_CHANGED_TRANSACTION =
  'Your wallet returned a different transaction than the one it was asked to sign, so nothing was sent.';
export const WALLET_CHANGED_TRANSACTION_UNPUBLISHED =
  'Your wallet returned a different transaction than the one it was asked to sign, so nothing was published.';
export const WALLET_SIGNED_PARTLY =
  'Your wallet\'s signature does not cover the whole transaction, so nothing was sent.';
export const WALLET_SIGNED_PARTLY_UNPUBLISHED =
  'Your wallet\'s signature does not cover the whole transaction, so nothing was published.';

export const BID_VALUE_DIFFERS = 'This bid states a wrong value for your coin, so nothing was signed.';

export const COIN_DETAILS_DIFFER =
  'The details of a coin for this transaction do not match the transaction it comes from, so the coin is not used and nothing was sent. Try again in a moment.';

/** Why the PSBT that came back from a wallet outside the browser is not used; nothing was sent. */
export type SignedPsbtProblemCode = 'signed-psbt-unreadable' | 'signed-psbt-unsigned' | 'signed-psbt-different' | 'signed-psbt-invalid';

/** One sentence per problem, for the field, the file upload and the failure alike. */
export const SIGNED_PSBT_PROBLEMS: Record<SignedPsbtProblemCode, string> = {
  'signed-psbt-unreadable': 'This is not a PSBT. Paste the signed PSBT as base64 or hex, or upload the file.',
  'signed-psbt-unsigned': 'This PSBT is not signed yet. Sign it in your wallet, then upload or paste the signed one.',
  'signed-psbt-different': 'This is a different transaction than the one you exported. Upload or paste the one you just signed.',
  'signed-psbt-invalid': 'The signature in this PSBT is not valid. Sign the PSBT again in your wallet, then upload or paste it.',
};

const MESSAGES: Record<TxFailureCode, string> = {
  'fee-below-relay-minimum':
    'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
  'replacement-fee-too-low':
    'This replaces a pending transaction and has to pay more than it did. Nothing was sent. Raise the fee rate and try again.',
  'inputs-missing-or-spent':
    'A coin this transaction spends is already spent or no longer available. Check your wallet activity before you try again: if you sent this before, it may already be on its way.',
  'already-sent':
    'This transaction is already on the network. Check your wallet history before you try again.',
  'mint-coin-spent': COIN_SPENT_SENTENCES.mint,
  'transfer-coin-spent': COIN_SPENT_SENTENCES.transfer,
  'accept-coin-spent': COIN_SPENT_SENTENCES.accept,
  'unconfirmed-chain-too-long':
    'Too many of your transactions are still waiting for confirmation. Nothing was sent. Wait for one to confirm, then try again.',
  'fee-above-node-maximum':
    'The fee is above the safety limit of the node that would send it. Nothing was sent. Lower the fee rate and try again.',
  'not-standard':
    'Bitcoin nodes do not pass on this transaction as it was built. Nothing was sent. Please report this.',
  'not-accepted-yet':
    'Bitcoin nodes do not accept this transaction yet, so nothing was sent. Try again later.',
  'signature-or-script-refused':
    'The network did not accept a signature or script in this transaction, so nothing was sent. Sign it again, or try another wallet.',
  'wallet-declined':
    'The signature was declined in the wallet. Nothing was sent.',
  'wallet-left': WALLET_LEFT,
  'wallet-left-unpublished': WALLET_LEFT_UNPUBLISHED,
  'wallet-not-connected': WALLET_NOT_CONNECTED,
  'wallet-changed-transaction': WALLET_CHANGED_TRANSACTION,
  'wallet-changed-transaction-unpublished': WALLET_CHANGED_TRANSACTION_UNPUBLISHED,
  'wallet-signed-partly': WALLET_SIGNED_PARTLY,
  'wallet-signed-partly-unpublished': WALLET_SIGNED_PARTLY_UNPUBLISHED,
  ...SIGNED_PSBT_PROBLEMS,
  'coin-details-differ': COIN_DETAILS_DIFFER,
  'bid-value-differs': BID_VALUE_DIFFERS,
  'network-unreachable':
    'The network could not be reached, so the transaction may not have been sent. Check your connection and your wallet history, then try again.',
  'broadcast-busy':
    `${BROADCAST_NOT_SENT_LEAD} Try again shortly.`,
  'broadcast-outcome-unknown': BROADCAST_OUTCOME_UNKNOWN_LEAD,
  'unknown':
    'Something went wrong. Check your wallet activity before you try again.',
  'coins-unavailable':
    'The coins in your wallet could not be loaded. Check your connection and reload the page.',
  'preview-failed':
    'This could not be prepared right now, so nothing is spent. Try again in a moment.',
  'bid-unreadable':
    'This is not a valid bid. Check that you pasted the whole bid, then try again.',
  'preview-stale':
    'The price changed while you clicked. Check the new total and try again.',
  'cat-utxo-refused':
    'The coin this cat sits on carries more than the cat, so it cannot be moved on its own. Nothing was signed.',
  'outpoint-spent':
    'This coin has already been spent, so nothing is sent.',
};

/** A coin that is not there, whoever spent it: as `testmempoolaccept`, `sendrawtransaction` and Core's own text say it. */
export const COIN_GONE_REASONS: readonly string[] = ['bad-txns-inputs-missingorspent', 'missing-inputs', 'inputs missing or spent'];

/** Substrings per code, checked in this order; the first match wins. */
const PATTERNS: ReadonlyArray<[TxFailureCode, ReadonlyArray<string>]> = [
  ['mint-coin-spent', [COIN_SPENT_SENTENCES.mint.toLowerCase()]],
  ['transfer-coin-spent', [COIN_SPENT_SENTENCES.transfer.toLowerCase()]],
  ['accept-coin-spent', [COIN_SPENT_SENTENCES.accept.toLowerCase()]],
  ['broadcast-busy', [BROADCAST_NOT_SENT_LEAD.toLowerCase()]],
  ['broadcast-outcome-unknown', [BROADCAST_OUTCOME_UNKNOWN_LEAD.toLowerCase()]],
  ['wallet-left', [WALLET_LEFT.toLowerCase()]],
  ['wallet-left-unpublished', [WALLET_LEFT_UNPUBLISHED.toLowerCase()]],
  ['wallet-not-connected', [WALLET_NOT_CONNECTED.toLowerCase()]],
  ['wallet-changed-transaction', [WALLET_CHANGED_TRANSACTION.toLowerCase()]],
  ['wallet-changed-transaction-unpublished', [WALLET_CHANGED_TRANSACTION_UNPUBLISHED.toLowerCase()]],
  ['wallet-signed-partly', [WALLET_SIGNED_PARTLY.toLowerCase()]],
  ['wallet-signed-partly-unpublished', [WALLET_SIGNED_PARTLY_UNPUBLISHED.toLowerCase()]],
  ['signed-psbt-unreadable', [SIGNED_PSBT_PROBLEMS['signed-psbt-unreadable'].toLowerCase()]],
  ['signed-psbt-unsigned', [SIGNED_PSBT_PROBLEMS['signed-psbt-unsigned'].toLowerCase()]],
  ['signed-psbt-different', [SIGNED_PSBT_PROBLEMS['signed-psbt-different'].toLowerCase()]],
  ['signed-psbt-invalid', [SIGNED_PSBT_PROBLEMS['signed-psbt-invalid'].toLowerCase()]],
  ['coin-details-differ', [COIN_DETAILS_DIFFER.toLowerCase()]],
  ['bid-value-differs', [BID_VALUE_DIFFERS.toLowerCase()]],
  ['replacement-fee-too-low', ['insufficient fee', 'too many potential replacements']],
  ['fee-below-relay-minimum', ['min relay fee not met', 'mempool min fee not met', 'mempool full']],
  ['inputs-missing-or-spent', [
    ...COIN_GONE_REASONS, 'bad-txns-spends-conflicting-tx', 'txn-mempool-conflict',
    'bip125-replacement-disallowed', 'replacement-adds-unconfirmed',
  ]],
  ['already-sent', ['txn-already-in-mempool', 'txn-already-known', 'txn-same-nonwitness-data-in-mempool', 'transaction outputs already in utxo set']],
  ['unconfirmed-chain-too-long', ['too-long-mempool-chain']],
  ['fee-above-node-maximum', ['max-fee-exceeded', 'max feerate exceeded', 'fee exceeds maximum configured by user']],
  ['signature-or-script-refused', ['script-verify-flag-failed']],
  ['not-standard', ['bad-txns-nonstandard-inputs']],
  ['not-accepted-yet', ['non-bip68-final']],
  ['wallet-declined', ['user rejected', 'user denied', 'user canceled', 'user cancelled', 'request rejected']],
  ['network-unreachable', ['failed to fetch', 'fetch failed', 'networkerror', 'econnrefused', 'etimedout', 'network request failed', 'load failed']],
];

/**
 * Policy reasons that are ordinary words ("dust", "version"), matched only as
 * the whole reason (`"message":"dust"`, `RPC error: dust`, `dust, 100 < 294`, a bare `dust`),
 * so a builder message that mentions a dust limit is not read as a node
 * refusal.
 */
const SHORT_REASONS: Partial<Record<TxFailureCode, RegExp>> = {
  'not-standard': /(^|"|: )(dust|tx-size|scriptpubkey|bare-multisig|version)("|,|$)/,
  'not-accepted-yet': /(^|"|: )non-final("|,|$)/,
};

/** Every kind of failure a raw text names, in the order of the table. */
export function failureCodesIn(detail: string): TxFailureCode[] {
  const text = detail.toLowerCase();
  return PATTERNS
    .filter(([code, needles]) => needles.some((n) => text.includes(n)) || SHORT_REASONS[code]?.test(text))
    .map(([code]) => code);
}

/** The code and the sentence for a failure's raw text (`errorMessage`). */
export function describeTxFailure(detail: string): TxFailure {
  const code = failureCodesIn(detail)[0] ?? 'unknown';
  return { code, userMessage: MESSAGES[code] };
}

/** How "The node would not accept these transactions" goes on, per reason. */
const REFUSED_BECAUSE: Partial<Record<TxFailureCode, string>> = {
  'fee-below-relay-minimum': ' because the fee rate is below what it accepts right now',
  'replacement-fee-too-low': ' because they would replace a pending transaction and would have to pay more than it does',
  'inputs-missing-or-spent': ' because a coin they spend is already spent or no longer available',
  'unconfirmed-chain-too-long': ' because too many connected transactions are still waiting for confirmation',
  'fee-above-node-maximum': " because the fee is above the node's safety limit",
  'signature-or-script-refused': ' because a signature or script in them is not valid',
  'not-standard': ' because of how they are built',
};

/**
 * Why a node refused a package, as the end of a sentence in our own words.
 * Empty for a text that names no known reason, more than one, or a limit on
 * replacements that no higher fee lifts: nothing of the text itself is said.
 */
export function refusedBecause(reason: string): string {
  const codes = failureCodesIn(reason);
  if (codes.length !== 1 || reason.toLowerCase().includes('too many potential replacements')) return '';
  return REFUSED_BECAUSE[codes[0]] ?? '';
}

/**
 * The refusals after which the asked node has not passed the transaction on.
 * Bitcoin Core v30.2 gives each of them before a transaction enters its
 * mempool to stay, and it announces one only after that
 * (`BroadcastTransaction`, src/node/transaction.cpp; `MemPoolAccept`,
 * src/validation.cpp). `broadcast-busy` is the family backend's own answer,
 * given before it forwards anything (`BroadcastNotSentError`).
 */
const REFUSED_UNSENT: ReadonlySet<TxFailureCode> = new Set<TxFailureCode>([
  'fee-below-relay-minimum', 'replacement-fee-too-low', 'unconfirmed-chain-too-long', 'fee-above-node-maximum', 'not-standard',
  'not-accepted-yet', 'signature-or-script-refused', 'broadcast-busy',
]);

/** A coin or what a wallet handed back is not used: the page stops before it asks any node. */
const STOPPED_BEFORE_SENDING: ReadonlySet<string> = new Set([...Object.keys(SIGNED_PSBT_PROBLEMS), 'wallet-changed-transaction', 'wallet-signed-partly', 'coin-details-differ', 'bid-value-differs']);

/**
 * Whether a transaction whose sending failed with `code` is surely not on the
 * network, so trying again cannot pay twice. False is not "it was sent": look
 * the txid up first.
 *
 * - `sentBefore`: whether this very txid was handed to any server before, also
 *   when that attempt ended without a clear answer, or whether a wallet outside
 *   the browser may have sent it itself. Then it is never sure: another node may
 *   still hold it, whatever this one says now.
 * - A coin that is spent is not on the list, because a node answers the same
 *   for a payment of one's own that is already in a block
 *   (src/validation.cpp:855-870). A failing server is not either, whatever its
 *   5xx: a server in between can answer so after the node took the transaction.
 * - It judges the answer of one server. Sent to several, every one of them
 *   has to have refused.
 */
export function isSurelyUnsent(code: TxFailureCode, { sentBefore }: { sentBefore: boolean }): boolean {
  return !sentBefore && (REFUSED_UNSENT.has(code) || STOPPED_BEFORE_SENDING.has(code));
}

/** The failure fields, always written together. */
export type TxFailureFieldsSet = { errorMessage: string; userMessage: string; userMessageCounts: SentenceCount[]; failureCode: TxFailureCode };

/** No failure: the fields cleared together. */
export const NO_TX_FAILURE: { errorMessage: null; userMessage: null; userMessageCounts: SentenceCount[]; failureCode: null } =
  { errorMessage: null, userMessage: null, userMessageCounts: [], failureCode: null };

const failureOf = (code: TxFailureCode, raw: string): TxFailureFieldsSet =>
  ({ errorMessage: raw, userMessage: MESSAGES[code], userMessageCounts: [], failureCode: code });

/** Signing or sending failed: the raw text is read for the reason (`describeTxFailure`). */
export function sendFailure(raw: string): TxFailureFieldsSet {
  const { code } = describeTxFailure(raw);
  return failureOf(code, raw);
}

const RESEND_FEE_TOO_LOW = 'The fee of this transaction is below what the network accepts right now. The fee cannot be changed, but you can send it again later, when fees are lower.';
const RESEND_CANNOT_REPLACE = 'Another transaction already spends the same coin, and this one does not pay enough to replace it, so it was not accepted. Its fee cannot be changed.';
const RESEND_REPLACES_TOO_MANY = 'Another transaction already spends the same coin, and this one cannot replace it, so it was not accepted.';
const RESEND_FEE_TOO_HIGH = 'The fee of this transaction is above the safety limit of the node that would send it, so it was not accepted. Its fee cannot be changed.';

/**
 * Sending a transaction again failed: the reason as in `sendFailure`, without
 * the claim that nothing was sent, which only a first attempt can make
 * (`isSurelyUnsent`). It is signed, so no sentence here advises another fee.
 * `replacement-fee-too-low` also stands for too many replaced transactions,
 * which has nothing to do with what this one pays.
 */
export function resendFailure(raw: string): TxFailureFieldsSet {
  const failure = sendFailure(raw);
  if (failure.failureCode === 'fee-below-relay-minimum') return { ...failure, userMessage: RESEND_FEE_TOO_LOW };
  if (failure.failureCode === 'fee-above-node-maximum') return { ...failure, userMessage: RESEND_FEE_TOO_HIGH };
  if (failure.failureCode === 'replacement-fee-too-low') {
    return { ...failure, userMessage: raw.toLowerCase().includes('insufficient fee') ? RESEND_CANNOT_REPLACE : RESEND_REPLACES_TOO_MANY };
  }
  if (!isSurelyUnsent(failure.failureCode, { sentBefore: false })) return failure;
  return { ...failure, userMessage: failure.userMessage.replace(/ Nothing was sent\.|, so nothing was sent/, '') };
}

const CHECK_WALLET_FIRST = ' Check your wallet activity before you try again: if you sent this before, it may already be on its way.';

/**
 * Something failed after the transaction was handed to a wallet outside the
 * browser, which can send what it signed by itself: the reason as in
 * `sendFailure`, and instead of the claim that nothing was sent the advice to
 * look there first.
 */
export function handedOutFailure(raw: string): TxFailureFieldsSet {
  const failure = sendFailure(raw);
  const userMessage = failure.userMessage
    .replace(' Nothing was sent.', CHECK_WALLET_FIRST)
    .replace(', so nothing was sent.', `.${CHECK_WALLET_FIRST}`);
  return { ...failure, userMessage };
}

/**
 * The cat UTXO must not move as asked (`CatUtxoRefusedError`). Nothing was
 * signed. `raw` is the refusal's own text (ord's wording on an accept
 * refusal); `sentence` is what the person reads, naming what is on the coin,
 * with the assets behind every count in it.
 * `MESSAGES` holds the fallback for an empty one.
 */
export const catUtxoRefusedFailure = (raw: string, sentence: ToldSentence): TxFailureFieldsSet =>
  ({ errorMessage: raw, userMessage: sentence.text || raw || MESSAGES['cat-utxo-refused'], userMessageCounts: sentence.counts, failureCode: 'cat-utxo-refused' });

/** A coin already spent: the action's own sentence (`OUTPOINT_SPENT_SENTENCES`), under its own code. */
export const outpointSpentFailure = (raw: string, sentence: string): TxFailureFieldsSet =>
  ({ errorMessage: raw, userMessage: sentence || MESSAGES['outpoint-spent'], userMessageCounts: [], failureCode: 'outpoint-spent' });

/** The wallet's coins could not be loaded. Nothing was signed; the text is not read. */
export const coinsUnavailableFailure = (raw: string): TxFailureFieldsSet => failureOf('coins-unavailable', raw);

/** The fee for the coins could not be worked out. Nothing was signed; the text is not read. */
export const previewFailure = (raw: string): TxFailureFieldsSet => failureOf('preview-failed', raw);

/**
 * The preview did not belong to the current inputs when the person clicked
 * (a fee rate, content or pin changed and its recompute had not landed).
 * Nothing was signed; the orchestrator clears this once the new preview lands.
 */
export const previewStaleFailure = (raw: string): TxFailureFieldsSet => failureOf('preview-stale', raw);

/** The bid's value for the seller's coin is not the coin's. Nothing was signed; the text is not read. */
export const bidValueDiffersFailure = (raw: string): TxFailureFieldsSet => failureOf('bid-value-differs', raw);

/** A pasted bid could not be read. Nothing was signed; `validationResult` names why. */
export const bidUnreadableFailure = (raw: string): TxFailureFieldsSet => failureOf('bid-unreadable', raw);

/**
 * What an orchestrator's `patch()` takes for the failure fields: all of
 * them set by one of the functions above, all cleared with `NO_TX_FAILURE`,
 * or none of them. Setting `errorMessage` on its own does not type-check, so
 * every failure states its kind where it happens instead of being guessed
 * from its text.
 */
export type TxFailurePatch =
  | TxFailureFieldsSet
  | typeof NO_TX_FAILURE
  | { errorMessage?: never; userMessage?: never; userMessageCounts?: never; failureCode?: never };

/** The failures after which a transaction may be on the network, and the two of an inscribe after which one of the pair may be. */
const MAY_BE_OUT: ReadonlySet<string> = new Set<TxFailureCode | 'commit-outcome-unknown' | 'reveal-pending'>([
  'inputs-missing-or-spent', 'already-sent', 'mint-coin-spent', 'transfer-coin-spent', 'accept-coin-spent',
  'network-unreachable', 'broadcast-outcome-unknown', 'unknown', 'commit-outcome-unknown', 'reveal-pending',
]);

/**
 * Whether a flow keeps showing its failure once its wallet is gone: when a
 * transaction may be out, because the person still has to look after it, and
 * when the wallet does not know this site any more, because that is why the
 * wallet is gone. A page may pass the disconnect on before or after the
 * failure, and both end the same. Any other failure goes with the wallet, and
 * the next wallet starts without any.
 */
export function failureOutlivesWallet(shown: { failureCode: string | null; userMessage: string | null }): boolean {
  if (shown.failureCode === null) return false;
  return shown.failureCode === 'wallet-not-connected' || MAY_BE_OUT.has(shown.failureCode) || !!shown.userMessage?.includes(CHECK_WALLET_FIRST.trim());
}

/** The failure fields of the mint, transfer and create-bid snapshots. */
export interface TxFailureSnapshotFields {
  /** The raw failure text (a node's reject reason, a wallet's refusal), for agents and logs. A page shows `userMessage`. */
  errorMessage: string | null;
  /** One plain sentence with what to do, derived from `errorMessage`; `null` when there is no error. */
  userMessage: string | null;
  /** The assets behind every count in `userMessage` (`ToldSentence.counts`), shown next to it; empty when it counts nothing. */
  userMessageCounts: SentenceCount[];
  /**
   * The kind of failure behind `errorMessage`, for a caller that branches on
   * it; `null` when there is no error.
   *
   * `cat-utxo-refused` on a snapshot whose `assetConsentRequest` is set means
   * that a confirmation is missing, not that the coin cannot be used: once the
   * request is confirmed, the same click goes through. When the request changed
   * after it was confirmed, `userMessage` and `consentStale` carry the same
   * sentence; a page shows it once.
   */
  failureCode: TxFailureCode | null;
}

/**
 * The `userMessage` and `failureCode` for a signing or sending failure's raw
 * text: both `null` when there is no error. For a snapshot write use
 * `sendFailure`, which sets all three fields.
 */
export function txFailureFields(errorMessage: string | null): { userMessage: string | null; failureCode: TxFailureCode | null } {
  if (errorMessage === null) return { userMessage: null, failureCode: null };
  const { code, userMessage } = describeTxFailure(errorMessage);
  return { userMessage, failureCode: code };
}
