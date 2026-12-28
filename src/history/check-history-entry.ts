/**
 * What the node says about one unconfirmed entry of the wallet history, and
 * what follows from it: the entry as it is stored from now on, and the finding
 * a page tells.
 *
 * A question without a readable answer changes nothing that is stored. A
 * transaction counts as replaced only when the node names another one that
 * spends the same coin; that it does not know the transaction, or calls the
 * coin unspent, proves neither.
 *
 * `txStatus` and `spenderOf` are answered from an index that follows the node:
 * when a block arrives while the index refreshes its mempool, a transaction of
 * that block is in neither for a moment, and its coin reads as unspent. The
 * node itself knows it (`refusalOf`), so it is asked before a transaction
 * counts as missing.
 */
import { coinByCoin } from '../cat21-core/slots.js';
import { rememberOwnSpend, startSending } from '../cat21-core/own-spends.js';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';

import { errorMessage } from '../wallet/wallet-error.js';
import { canBeRemade } from '../inscribe/reveal-remaker.js';
import { SetAside, amountLeftBy, type SetAsideCoin } from '../inscribe/set-aside.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { COIN_GONE_REASONS, describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { whatRefusalSays } from './core-refusal.js';
import { isSettledEntry, settledHistoryEntry, type CatMintHistoryEntry, type HistoryTx, type InscribeHistoryEntry, type WalletHistoryEntry } from './wallet-history.js';

/** Who spends a coin, as the node sees it now. `height` is the block of the spender. */
export type CoinSpender = { by: null } | { by: string; height: number | null };

/** What a check asks the node. Every one rejects when there is no readable answer, never standing in with a "no". */
export interface HistoryNodePorts {
  txStatus(txid: string): Promise<TxChainStatus>;
  /** `<txid>:<vout>`. Rejects on a 404: an unknown coin is not an unspent one. */
  spenderOf(outpoint: string): Promise<CoinSpender>;
  txHex(txid: string): Promise<string>;
  tipHeight(): Promise<number>;
  /** The height of the block a transaction is in, null when it is in none. */
  blockHeightOf(txid: string): Promise<number | null>;
  /** Why the node would not take this signed transaction now, in Core's words (`testmempoolaccept`); null when it would. Sends nothing. */
  refusalOf(signedHex: string): Promise<string | null>;
  /** Resolves to the txid or rejects with the node's reason. */
  sendTransaction(hex: string): Promise<string>;
}

export type HistoryFinding =
  /** In the mempool. */
  | 'waiting'
  /** In a block. */
  | 'confirmed'
  /** The commit is out and the reveal could not be sent. */
  | 'commit-only'
  /** The node does not know it, and nothing else is known to spend its coins. */
  | 'missing'
  /** Another transaction in the mempool spends one of its coins. */
  | 'replaced-unconfirmed'
  /** Another transaction in a block spends one of its coins. */
  | 'replaced-confirmed'
  /** Refused by the node when it was sent, nothing went out. */
  | 'not-sent'
  /** Handed out to be signed; the node has not seen it. */
  | 'exported'
  /** Handed out, and one of its coins went into another transaction for good. */
  | 'exported-obsolete'
  /** No readable answer. */
  | 'unavailable';

export interface CheckedHistoryEntry {
  /** As it is stored from now on; null when it is dropped: `exported-obsolete`, or its amount is back for good. */
  entry: WalletHistoryEntry | null;
  finding: HistoryFinding;
  /** What the node or the connection said, on `unavailable`, `commit-only` and a `confirmed` whose depth could not be read. For a log, not for the page. */
  reason?: string;
}

/** Blocks on top of a transaction, its own included, before what it did counts as final: a spent coin of an exported pair, a confirmed entry. */
export const EXPORT_OBSOLETE_CONFIRMATIONS = 6;

/** Ask the node about one entry. A settled one is not asked for. */
export async function checkHistoryEntry(entry: WalletHistoryEntry, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  if (isSettledEntry(entry)) return { entry, finding: 'confirmed' };
  try {
    return entry.kind === 'cat-mint' ? await checkMint(entry, ports) : await checkInscribe(entry, ports);
  } catch (err) {
    return { entry, finding: 'unavailable', reason: errorMessage(err) };
  }
}

async function checkMint(entry: CatMintHistoryEntry, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  const status = await ports.txStatus(entry.tx.txid);
  if (status === 'confirmed') return confirmedEntry(entry, entry.tx.txid, ports);
  if (status === 'mempool') return { entry: { ...entry, status: 'pending' }, finding: 'waiting' };
  if (entry.status === 'not-sent') return { entry, finding: 'not-sent' };
  return { entry: { ...entry, status: 'missing' }, finding: await whyMissing(entry.tx, ports) };
}

/**
 * An entry whose transaction is in a block. It keeps the signed transactions
 * until the block is deep enough, because one that falls out of the chain
 * needs them again; the same while the depth cannot be read. An export the
 * node does not hand the commit of stays an export until then.
 */
async function confirmedEntry(entry: WalletHistoryEntry, txid: string, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  const kept: WalletHistoryEntry = entry.status === 'exported' ? entry : entry.kind === 'inscribe' ? { ...entry, status: 'confirmed' } : { ...entry, status: 'confirmed' };
  try {
    const height = await ports.blockHeightOf(txid);
    return { entry: height !== null && await isDeep(height, ports) ? settledHistoryEntry(entry) : kept, finding: 'confirmed' };
  } catch (err) {
    return { entry: kept, finding: 'confirmed', reason: errorMessage(err) };
  }
}

/** Whether a block at `height` is deep enough that no usual reorganisation takes it back. */
export async function isDeep(height: number, ports: Pick<HistoryNodePorts, 'tipHeight'>): Promise<boolean> {
  return await ports.tipHeight() - height + 1 >= EXPORT_OBSOLETE_CONFIRMATIONS;
}

async function checkInscribe(entry: InscribeHistoryEntry, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  const reveal = await ports.txStatus(entry.reveal.txid);
  if (reveal === 'confirmed') return confirmedEntry(entry.status === 'exported' ? await seenCommit(entry, ports) : entry, entry.reveal.txid, ports);
  if (reveal === 'missing' && entry.amountBack) return checkAmountBack(entry, entry.amountBack, ports);
  const commit = reveal === 'mempool' ? 'mempool' : await ports.txStatus(entry.commit.txid);
  if (commit === 'missing') {
    if (entry.status === 'exported') return checkExported(entry, ports);
    if (entry.status === 'not-sent') return { entry, finding: 'not-sent' };
    const finding = await whyMissing(entry.commit, ports);
    const missing = { ...entry, status: 'commit-missing' as const };
    const left = finding === 'replaced-confirmed' ? await amountLeft(entry, ports) : null;
    if (left === null) return { entry: withAmount(missing, false), finding };
    // Only the fee was raised, and the page sends the second one again (`OpenSends`): still open, and nothing to remove.
    const isGoingOn = canBeRemade(entry, await ports.txHex(left.txid));
    return { entry: withAmount(missing, !isGoingOn), finding: isGoingOn ? 'replaced-unconfirmed' : finding };
  }
  // The commit is out: the reveal goes first, everything else can wait.
  let refused: string | null = null;
  try {
    if (reveal !== 'mempool') refused = await sendReveal(entry.reveal, ports);
  } catch (err) {
    if (await amountLeft(entry, ports) === null) throw err;
    refused = errorMessage(err);
  }
  if (refused !== null && await amountLeft(entry, ports) !== null) return { entry: withAmount({ ...entry, status: 'commit-only' }, true), finding: 'replaced-confirmed', reason: refused };
  if (reveal === 'mempool' && entry.reveal.hex !== null) rememberOwnSpend(entry.reveal.hex);
  const signed = withAmount(entry.status === 'exported' ? await seenCommit(entry, ports) : entry, false);
  return {
    entry: signed.status === 'exported' ? signed : { ...signed, status: refused === null ? 'pending' : 'commit-only' },
    ...(refused === null ? { finding: 'waiting' as const } : { finding: 'commit-only' as const, reason: refused }),
  };
}

/** Reveals on their way to a node, by their hex. */
const revealsOnTheirWay = new Map<string, Promise<string | null>>();

/**
 * Sends the kept reveal. Null once the node has it, also when it had it before;
 * otherwise why it refused. Rejects when that cannot be told.
 *
 * After a reload the history and the open sends both find the same reveal
 * missing. A call while it is on its way sends nothing and gets the same answer.
 */
export async function sendReveal(reveal: HistoryTx, ports: Pick<HistoryNodePorts, 'txStatus' | 'sendTransaction'>): Promise<string | null> {
  const { hex: signedHex, txid } = reveal;
  if (signedHex === null) throw new Error('an unconfirmed entry holds its reveal');
  const onItsWay = revealsOnTheirWay.get(signedHex);
  if (onItsWay) return onItsWay;
  const sending = sendOnce(signedHex, txid, ports).finally(() => revealsOnTheirWay.delete(signedHex));
  revealsOnTheirWay.set(signedHex, sending);
  return sending;
}

async function sendOnce(signedHex: string, txid: string, ports: Pick<HistoryNodePorts, 'txStatus' | 'sendTransaction'>): Promise<string | null> {
  const { taken, end } = startSending(signedHex);
  if (taken !== null) return `${taken} is spent by another transaction sent from this page`;
  try {
    const refused = await refusalOfReveal(signedHex, txid, ports);
    if (refused === null) rememberOwnSpend(signedHex);
    return refused;
  } finally {
    end();
  }
}

async function refusalOfReveal(signedHex: string, txid: string, ports: Pick<HistoryNodePorts, 'txStatus' | 'sendTransaction'>): Promise<string | null> {
  try {
    await ports.sendTransaction(signedHex);
    return null;
  } catch (err) {
    const reason = errorMessage(err);
    if (describeTxFailure(reason).code === 'already-sent') return null;
    if ((await ports.txStatus(txid)) !== 'missing') return null;
    // Core says this too of a transaction in a block whose outputs are spent.
    if (COIN_GONE_REASONS.some((r) => reason.toLowerCase().includes(r))) throw err;
    return reason;
  }
}

/** An exported entry whose commit the node knows, with the commit it was missing. It stays exported while the node does not hand out that very transaction. */
async function seenCommit(entry: InscribeHistoryEntry, ports: HistoryNodePorts): Promise<InscribeHistoryEntry> {
  const { txid } = entry.commit;
  const signed = await ports.txHex(txid).then((h) => (txidOf(h) === txid ? h : null)).catch(() => null);
  return signed === null ? entry : { ...entry, status: 'pending', commit: { txid, hex: signed } };
}

/** An exported pair is dropped only when one of its coins is spent elsewhere, deep enough that no usual reorganisation gives it back. */
async function checkExported(entry: InscribeHistoryEntry, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  const buried = await coinByCoin(entry.commitInputs ?? [], async (coin) => {
    const spender = await ports.spenderOf(coin);
    return spender.by !== null && spender.by !== entry.commit.txid && spender.height !== null
      && await isDeep(spender.height, ports);
  });
  if (!buried.includes(true)) return { entry, finding: 'exported' };
  // The wallet that signed it can have raised its fee, and then the key is still needed.
  return await amountLeft(entry, ports) !== null ? { entry: withAmount(entry, true), finding: 'replaced-confirmed' } : { entry: null, finding: 'exported-obsolete' };
}

function withAmount({ amountWaits: _, ...entry }: InscribeHistoryEntry, isLeft: boolean): InscribeHistoryEntry {
  return isLeft ? { ...entry, amountWaits: true } : entry;
}

/** The amount that waits for the key of this entry, see `amountLeftBy`. */
async function amountLeft({ oneTimeKey, commit, reveal, commitInputs }: InscribeHistoryEntry, ports: HistoryNodePorts): Promise<SetAsideCoin | null> {
  const setAside = oneTimeKey === undefined || reveal.hex === null ? null : SetAside.of(oneTimeKey, reveal.hex);
  return setAside && amountLeftBy(setAside, { commit, reveal, commitInputs: commitInputs ?? coinsOf(commit) }, ports);
}

/**
 * An inscribe whose amount the person took back. Only the key can spend that
 * coin, so whatever spends it brought the amount back, also an earlier try with
 * another fee. The entry and its key go once that is deep enough; until then the
 * signed transaction is sent again when the node does not know it.
 */
async function checkAmountBack(entry: InscribeHistoryEntry, back: HistoryTx, ports: HistoryNodePorts): Promise<CheckedHistoryEntry> {
  const [coin] = coinsOf(back);
  const spender = await ports.spenderOf(coin);
  const finding = 'replaced-confirmed';
  if (spender.by === null) {
    const refused = await sendReveal(back, ports);
    return { entry, finding, ...(refused === null ? {} : { reason: refused }) };
  }
  return { entry: spender.height !== null && await isDeep(spender.height, ports) ? null : entry, finding };
}

/** Why the node does not know a transaction, from who spends its coins. Rejects when that cannot be told. */
async function whyMissing(tx: HistoryTx, ports: HistoryNodePorts): Promise<'missing' | 'replaced-unconfirmed' | 'replaced-confirmed'> {
  const answers = (await coinByCoin(coinsOf(tx), (coin) => Promise.allSettled([ports.spenderOf(coin)]))).flat();
  const others = answers.flatMap((a) => (a.status === 'fulfilled' && a.value.by !== null && a.value.by !== tx.txid ? [a.value] : []));
  if (others.some((s) => s.height !== null)) return 'replaced-confirmed';
  if (others.length > 0) return 'replaced-unconfirmed';
  const unread = answers.find((a) => a.status === 'rejected');
  if (unread) throw unread.reason;
  if (answers.some((a) => a.status === 'fulfilled' && a.value.by === tx.txid)) throw new Error(`the node names ${tx.txid} as a spender and does not know it`);
  if (tx.hex === null) throw new Error(`the history does not hold ${tx.txid}, so the node cannot be asked about it`);
  const refusal = await ports.refusalOf(tx.hex);
  if (refusal === null) return 'missing';
  switch (whatRefusalSays(refusal)) {
    case 'fee-too-low': return 'missing';
    case 'conflict': return 'replaced-unconfirmed';
    default: throw new Error(`the node refuses ${tx.txid} with ${refusal}, and the index shows neither it nor who spent its coins`);
  }
}

/** The coins a signed transaction spends, `<txid>:<vout>`. */
export function coinsOf({ hex: signed }: HistoryTx): string[] {
  if (signed === null) return [];
  return coinsSpentBy(btc.Transaction.fromRaw(hex.decode(signed), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }));
}

/** The coins a transaction that is still to be signed spends, `<txid>:<vout>`. */
export function coinsOfPsbt(psbt: Uint8Array): string[] {
  return coinsSpentBy(btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }));
}

function coinsSpentBy(tx: btc.Transaction): string[] {
  return Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index } = tx.getInput(i);
    if (!txid || index === undefined) throw new Error('a transaction names every coin it spends');
    return `${hex.encode(txid)}:${index}`;
  });
}
