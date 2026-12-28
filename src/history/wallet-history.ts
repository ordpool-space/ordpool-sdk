/**
 * The format in which a page keeps what a person inscribed and minted: one list
 * for both, from the moment a transaction is signed.
 *
 * Until a transaction has six confirmations its entry holds the signed hex, so
 * it can be sent again without the wallet, and for an inscribe the one-time key
 * of the commit output. After that the entry keeps only the ids. Reading is
 * strict: a stored value that is not an entry is kept as it is
 * (`unreadableWalletHistoryEntries`), because it may hold the only copy of a
 * signed transaction.
 *
 * The payer's address stays in the browser: it is only compared with the
 * connected wallet (`entryBelongsTo`).
 */
import { txidOf } from '../inscribe/wire-txid.js';

/** A transaction by its id; `hex` is null where the entry does not need it or does not have it. */
export interface HistoryTx {
  txid: string;
  hex: string | null;
}

interface HistoryEntryBase {
  v: 2;
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** Where the inscriptions or the cat go. Empty when not known. */
  recipients: string[];
  /** The payment address of the wallet that paid. Null when not known. */
  payer: string | null;
}

/**
 * - `exported`: the commit was handed out to be signed elsewhere and the node has not seen it;
 * - `pending`: sent, the reveal is in the mempool or not checked yet;
 * - `commit-only`: the commit is out and the reveal is not;
 * - `commit-missing`: the node knows neither;
 * - `not-sent`: the node refused both, nothing went out;
 * - `confirmed`: the reveal is in a block; settled once that block is deep enough (`isSettledEntry`).
 */
export type InscribeEntryStatus = 'exported' | 'pending' | 'commit-only' | 'commit-missing' | 'not-sent' | 'confirmed';

export interface InscribeHistoryEntry extends HistoryEntryBase {
  kind: 'inscribe';
  /** `hex` is null while `exported` and once settled, otherwise the signed transaction. */
  commit: HistoryTx;
  /** `hex` is null once settled, otherwise the signed transaction. */
  reveal: HistoryTx;
  /** `<revealTxId>i<n>`, one per inscription the reveal creates. */
  inscriptionIds: string[];
  /** The coins the commit spends, `<txid>:<vout>`. Null when not known; an `exported` entry always names them. */
  commitInputs: string[] | null;
  /** What is inscribed (`inscribeContentId`). Missing when the page that stored it did not say. */
  contentId?: string;
  /**
   * The private key of the commit output, 32 bytes as hex: with it the amount
   * can be fetched back while the reveal is not in a block. Only the storage
   * holds it; the lists a page gets do not (`withoutOneTimeKey`).
   */
  oneTimeKey?: string;
  /** The ordinals address of the wallet that paid. The amount goes there when an asset is on it, otherwise to `payer`. */
  ordinalsAddress?: string;
  /** The inscription is impossible and its amount waits for the key (`amountLeftBy`), as the last check saw it. */
  amountWaits?: true;
  /** The signed transaction that brings the amount back, from the click on. The entry goes once that one is deep enough. */
  amountBack?: { txid: string; hex: string };
  status: InscribeEntryStatus;
}

/**
 * - `pending`: sent, or sent with an unknown outcome;
 * - `missing`: the node does not know it any more;
 * - `not-sent`: the node clearly refused it, nothing went out;
 * - `confirmed`: it is in a block; settled once that block is deep enough (`isSettledEntry`).
 */
export type CatMintEntryStatus = 'pending' | 'missing' | 'not-sent' | 'confirmed';

/** A page draws a cat that waits for its block with the parser's own `MooncatParser.parsePlaceholder()`. */
export interface CatMintHistoryEntry extends HistoryEntryBase {
  kind: 'cat-mint';
  /** `hex` is null once settled, otherwise the signed transaction. */
  tx: HistoryTx;
  status: CatMintEntryStatus;
}

export type WalletHistoryEntry = InscribeHistoryEntry | CatMintHistoryEntry;

/** How many settled entries a history keeps. They hold no transaction, so they are small. */
export const MAX_CONFIRMED_ENTRIES = 500;
/** How many entries that were never sent a history keeps. */
export const MAX_NOT_SENT_ENTRIES = 10;

const TXID = /^[0-9a-f]{64}$/;
const INSCRIPTION_ID = /^[0-9a-f]{64}i\d+$/;
const OUTPOINT = /^[0-9a-f]{64}:\d+$/;
const ONE_TIME_KEY = /^[0-9a-f]{64}$/;
const INSCRIBE_STATUSES: readonly string[] = ['exported', 'pending', 'commit-only', 'commit-missing', 'not-sent', 'confirmed'] satisfies InscribeEntryStatus[];
const CAT_MINT_STATUSES: readonly string[] = ['pending', 'missing', 'not-sent', 'confirmed'] satisfies CatMintEntryStatus[];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isListOf = (value: unknown, pattern: RegExp): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string' && pattern.test(v));

/** A stored transaction; a hex counts only when it is the transaction the txid names, and null only where `mayLackHex`. */
function readTx(value: unknown, mayLackHex: boolean): HistoryTx | null {
  if (!isObject(value)) return null;
  const { txid, hex } = value;
  if (typeof txid !== 'string' || !TXID.test(txid)) return null;
  if (hex === null) return mayLackHex ? { txid, hex } : null;
  if (typeof hex !== 'string') return null;
  try {
    return txidOf(hex) === txid ? { txid, hex } : null;
  } catch {
    return null;
  }
}

/** A stored value read back as an entry, or null when it is not one. */
export function readWalletHistoryEntry(value: unknown): WalletHistoryEntry | null {
  if (!isObject(value) || value['v'] !== 2) return null;
  const { createdAt, recipients, payer, status } = value;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
  if (!isListOf(recipients, /./) || (payer !== null && (typeof payer !== 'string' || payer === ''))) return null;
  if (typeof status !== 'string') return null;
  const base = { v: 2 as const, createdAt, recipients: [...recipients], payer };
  const confirmed = status === 'confirmed';

  if (value['kind'] === 'cat-mint') {
    const tx = readTx(value['tx'], confirmed);
    if (!tx || !CAT_MINT_STATUSES.includes(status)) return null;
    return { ...base, kind: 'cat-mint', tx, status: status as CatMintEntryStatus };
  }
  if (value['kind'] !== 'inscribe' || !INSCRIBE_STATUSES.includes(status)) return null;
  const exported = status === 'exported';
  const commit = readTx(value['commit'], confirmed || exported);
  const reveal = readTx(value['reveal'], confirmed);
  const { inscriptionIds, commitInputs, contentId, oneTimeKey, ordinalsAddress } = value;
  const amountBack = readTx(value['amountBack'], false);
  if (!commit || !reveal || !isListOf(inscriptionIds, INSCRIPTION_ID)) return null;
  if (commitInputs === null ? exported : !isListOf(commitInputs, OUTPOINT) || commitInputs.length === 0) return null;
  return {
    ...base, kind: 'inscribe', commit, reveal, inscriptionIds: [...inscriptionIds],
    commitInputs: commitInputs === null ? null : [...commitInputs as string[]], status: status as InscribeEntryStatus,
    // Only a hint for a warning: a value that is none does not make the entry unreadable.
    ...(typeof contentId === 'string' ? { contentId } : {}),
    // The signed reveal is worth keeping without it.
    ...(typeof oneTimeKey === 'string' && ONE_TIME_KEY.test(oneTimeKey) ? { oneTimeKey } : {}),
    ...(typeof ordinalsAddress === 'string' && ordinalsAddress !== '' ? { ordinalsAddress } : {}),
    ...(value['amountWaits'] === true ? { amountWaits: true as const } : {}),
    ...(amountBack !== null && amountBack.hex !== null ? { amountBack: { txid: amountBack.txid, hex: amountBack.hex } } : {}),
  };
}

/** The entry as a page may hold, show and log it. */
export function withoutOneTimeKey(entry: InscribeHistoryEntry): InscribeHistoryEntry;
export function withoutOneTimeKey(entry: WalletHistoryEntry): WalletHistoryEntry;
export function withoutOneTimeKey(entry: WalletHistoryEntry): WalletHistoryEntry {
  if (entry.kind !== 'inscribe') return entry;
  const { oneTimeKey: _, ...rest } = entry;
  return rest;
}

/** A stored value that is no list counts as one entry. */
function storedEntries(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** The entries of a stored history, as they are stored. */
export function readWalletHistory(value: unknown): WalletHistoryEntry[] {
  return storedEntries(value).flatMap((stored) => readWalletHistoryEntry(stored) ?? []);
}

/** What is stored beside the entries and is none. It is stored again as it is and never dropped. */
export function unreadableWalletHistoryEntries(value: unknown): unknown[] {
  return storedEntries(value).filter((stored) => readWalletHistoryEntry(stored) === null);
}

/** The transaction an entry is known by: the commit of an inscribe, the mint of a cat. */
export function historyEntryTxid(entry: WalletHistoryEntry): string {
  return entry.kind === 'inscribe' ? entry.commit.txid : entry.tx.txid;
}

/**
 * Whether nothing more can happen to an entry: its transaction is so deep in
 * the chain that the signed one is not kept any more (`settledHistoryEntry`).
 * A `confirmed` entry that still holds it can lose its block, and is asked
 * about and kept like one that waits.
 */
export function isSettledEntry(entry: WalletHistoryEntry): boolean {
  return entry.status === 'confirmed' && (entry.kind === 'inscribe' ? entry.reveal : entry.tx).hex === null;
}

/** The entry once its block is deep enough: the ids stay, the signed transactions and the key go. */
export function settledHistoryEntry(entry: WalletHistoryEntry): WalletHistoryEntry {
  const idOnly = ({ txid }: HistoryTx): HistoryTx => ({ txid, hex: null });
  return entry.kind === 'inscribe'
    ? { ...withoutOneTimeKey(entry), status: 'confirmed', commit: idOnly(entry.commit), reveal: idOnly(entry.reveal) }
    : { ...entry, status: 'confirmed', tx: idOnly(entry.tx) };
}

/**
 * The history with `entry` added: newest first, an entry for the same
 * transaction replaced. Only settled entries and those never sent fall out, the oldest first
 * (`MAX_CONFIRMED_ENTRIES`, `MAX_NOT_SENT_ENTRIES`); any other may hold the
 * only copy of a transaction that is still needed.
 *
 * A page has its entries without the key, so one it gives back keeps the key
 * that is stored, and so does the way back of its amount. An entry that was
 * never sent needs neither.
 */
export function addToWalletHistory(history: readonly WalletHistoryEntry[], entry: WalletHistoryEntry): WalletHistoryEntry[] {
  const room = { settled: MAX_CONFIRMED_ENTRIES, 'not-sent': MAX_NOT_SENT_ENTRIES };
  const stored = history.find((e) => historyEntryTxid(e) === historyEntryTxid(entry));
  return [keyed(entry, stored), ...history.filter((e) => historyEntryTxid(e) !== historyEntryTxid(entry))]
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((e) => {
      const of = isSettledEntry(e) ? 'settled' : e.status === 'not-sent' ? e.status : null;
      return of === null || room[of]-- > 0;
    });
}

function keyed(entry: WalletHistoryEntry, stored: WalletHistoryEntry | undefined): WalletHistoryEntry {
  if (entry.kind !== 'inscribe') return entry;
  if (entry.status === 'not-sent' || isSettledEntry(entry)) return withoutOneTimeKey(entry);
  const { oneTimeKey, amountBack } = { ...(stored?.kind === 'inscribe' ? stored : {}), ...entry };
  // An own `amountBack: undefined` takes the stored one out.
  const { amountBack: _, ...rest } = entry;
  return { ...rest, ...(oneTimeKey === undefined ? {} : { oneTimeKey }), ...(amountBack === undefined ? {} : { amountBack }) };
}

/**
 * Whether an entry is the connected wallet's: it paid, or something goes to
 * one of its addresses. An entry that does not say who paid counts too, since
 * hiding it could hide a transaction its owner still has to send.
 */
export function entryBelongsTo(entry: Pick<WalletHistoryEntry, 'recipients' | 'payer'>, wallet: { paymentAddress: string; ordinalsAddress: string }): boolean {
  if (entry.payer === null) return true;
  const own = [wallet.paymentAddress, wallet.ordinalsAddress];
  return own.includes(entry.payer) || entry.recipients.some((address) => own.includes(address));
}
