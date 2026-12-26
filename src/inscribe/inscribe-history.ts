/**
 * A history of the last inscribes, kept by the consumer, so a closed tab or a
 * reload never strands an inscribe whose commit is out, and a person can look
 * up what they inscribed.
 *
 * Each record holds the signed pair (commit and reveal, shown and sent only as
 * a pair), the inscription ids, when it was made and the last known status.
 * Sending a pre-signed reveal needs no key, so the ephemeral private key is not
 * part of a record and is not meant to be stored next to it.
 *
 * The consumer supplies storage through {@link InscribeHistoryStorage} and the
 * node through {@link PendingRevealPorts}:
 *   - the storage is the broadcast transport's `history`. The SDK records every
 *     signed pair there before it sends it: a record written afterwards is
 *     missing exactly when a tab closes in between;
 *   - on load, the consumer calls {@link refreshInscribeHistory}, which resends a reveal
 *     only while it is missing and its commit is out.
 * {@link decidePendingReveal} is the pure decision behind the refresh.
 */

import type { SignedInscribePair } from './inscribe-errors.js';
import { errorMessage as errText } from '../wallet/wallet-error.js';
import { txidOf } from './wire-txid.js';
import { parseJson } from './json-body.js';

/**
 * The last known state of an inscribe:
 *   - `pending`: submitted, the reveal is in the mempool or not checked yet;
 *   - `commit-only`: the commit is out and the reveal is not (a resend failed);
 *   - `confirmed`: the reveal is in a block, the inscription exists;
 *   - `commit-missing`: the node knows neither. That can be for now (not there
 *     yet, dropped from the mempool) or for good (the commit was replaced); the
 *     person checks their wallet;
 *   - `not-sent`: the node refused both when they were sent, nothing went out.
 */
export type InscribeHistoryStatus = 'pending' | 'commit-only' | 'confirmed' | 'commit-missing' | 'not-sent';

/** One inscribe as a consumer stores it. Plain JSON. */
export interface InscribeHistoryRecord {
  v: 1;
  commit: { txid: string; hex: string };
  reveal: { txid: string; hex: string };
  /** `<revealTxId>i<n>`, one per inscription the reveal creates. */
  inscriptionIds: string[];
  /** Milliseconds since the epoch. */
  createdAt: number;
  status: InscribeHistoryStatus;
}

/** How many settled inscribes (`confirmed`, `not-sent`) the history keeps unless the caller says otherwise. */
export const INSCRIBE_HISTORY_DEFAULT_CAP = 10;

/** Where a transaction is, as the node sees it now. */
export type TxChainStatus = 'confirmed' | 'mempool' | 'missing';

export type PendingRevealDecision =
  /** The reveal is in a block: the inscription exists, nothing more to do. */
  | { action: 'done'; why: 'reveal-confirmed' }
  /** The reveal is in the mempool, or the status could not be read: check again later. */
  | { action: 'wait'; why: 'reveal-in-mempool' | 'status-unavailable' }
  /** The commit is out and the reveal is not: send the kept reveal. */
  | { action: 'resend'; why: 'commit-without-reveal' }
  /**
   * Neither is on the network. Either the commit never went out (the funding
   * coin is unspent and nothing is lost) or it was replaced by a transaction
   * with another txid, which the kept reveal cannot spend.
   */
  | { action: 'check-wallet'; why: 'commit-missing' };

const TXID = /^[0-9a-f]{64}$/;
const INSCRIPTION_ID = /^[0-9a-f]{64}i\d+$/;
const STATUSES: readonly InscribeHistoryStatus[] = ['pending', 'commit-only', 'confirmed', 'commit-missing', 'not-sent'];

/** A new record for a signed pair; it starts as `pending`. */
export function inscribeHistoryRecord(
  pair: SignedInscribePair,
  inscriptionIds: readonly string[],
  createdAt: number,
): InscribeHistoryRecord {
  return {
    v: 1,
    commit: { txid: pair.commit.txid, hex: pair.commit.hex },
    reveal: { txid: pair.reveal.txid, hex: pair.reveal.hex },
    inscriptionIds: [...inscriptionIds],
    createdAt,
    status: 'pending',
  };
}

/** A stored transaction whose hex is the transaction its txid names, or `null`. */
function readSignedTx(value: unknown): { txid: string; hex: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { txid, hex } = value as Record<string, unknown>;
  if (typeof txid !== 'string' || !TXID.test(txid) || typeof hex !== 'string') return null;
  let actual: string;
  try {
    actual = txidOf(hex);
  } catch {
    return null;
  }
  return actual === txid ? { txid, hex } : null;
}

/**
 * A stored value read back as a record, or `null` when it is not one: wrong
 * shape, or a hex that is not the transaction its txid names.
 */
export function readInscribeHistoryRecord(value: unknown): InscribeHistoryRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (r['v'] !== 1) return null;
  const commit = readSignedTx(r['commit']);
  const reveal = readSignedTx(r['reveal']);
  if (!commit || !reveal) return null;
  const ids = r['inscriptionIds'];
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string' && INSCRIPTION_ID.test(id))) return null;
  const createdAt = r['createdAt'];
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
  const status = r['status'];
  if (!STATUSES.includes(status as InscribeHistoryStatus)) return null;
  return { v: 1, commit, reveal, inscriptionIds: [...ids], createdAt, status: status as InscribeHistoryStatus };
}

/** The records of a stored history. What is stored next to them and is no record: {@link unreadableInscribeEntries}. */
export function readInscribeHistory(value: unknown): InscribeHistoryRecord[] {
  return storedEntries(value).map(readInscribeHistoryRecord).filter((r): r is InscribeHistoryRecord => r !== null);
}

/**
 * The stored entries that are not records, as they are. One of them may hold a
 * signed reveal, so {@link recordInscribe} and {@link refreshInscribeHistory}
 * store them again behind the records and never drop one.
 */
export function unreadableInscribeEntries(value: unknown): unknown[] {
  return storedEntries(value).filter(entry => readInscribeHistoryRecord(entry) === null);
}

/** A stored value that is no list counts as one entry. */
function storedEntries(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The history with `record` added: newest first, a record with the same commit
 * replaced, and of the settled ones only the newest `cap` kept.
 */
export function addToInscribeHistory(
  history: readonly InscribeHistoryRecord[],
  record: InscribeHistoryRecord,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): InscribeHistoryRecord[] {
  return capped([record, ...history.filter(r => r.commit.txid !== record.commit.txid)]
    .sort((a, b) => b.createdAt - a.createdAt), cap);
}

const isSettled = (r: InscribeHistoryRecord): boolean => r.status === 'confirmed' || r.status === 'not-sent';

/**
 * `history`, newest first, with the newest `cap` settled records. Any other
 * record may hold the only copy of a reveal that is still needed, also a
 * `commit-missing` one: a commit the mempool dropped can come back.
 */
function capped(history: readonly InscribeHistoryRecord[], cap: number): InscribeHistoryRecord[] {
  let settled = 0;
  return history.filter(r => !isSettled(r) || ++settled <= cap);
}

/** The decision for the statuses of both transactions. */
export function decidePendingReveal(status: { commit: TxChainStatus; reveal: TxChainStatus }): PendingRevealDecision {
  if (status.reveal === 'confirmed') return { action: 'done', why: 'reveal-confirmed' };
  if (status.reveal === 'mempool') return { action: 'wait', why: 'reveal-in-mempool' };
  if (status.commit === 'missing') return { action: 'check-wallet', why: 'commit-missing' };
  return { action: 'resend', why: 'commit-without-reveal' };
}

/** The node IO a refresh needs. */
export interface PendingRevealPorts {
  /** Rejects when the status cannot be read; never answers `missing` for "could not ask". */
  txStatus(txid: string): Promise<TxChainStatus>;
  /** Core `sendrawtransaction`: resolves to the txid or rejects with the node's reason. */
  sendTransaction(hex: string): Promise<string>;
}

export type PendingRevealResult =
  | { decision: PendingRevealDecision; resend?: undefined; reason?: string }
  | { decision: { action: 'resend'; why: 'commit-without-reveal' }; resend: 'sent' | 'failed'; reason?: string };

/** Core's reject reason for a transaction it already holds. */
const ALREADY_IN_MEMPOOL = 'txn-already-in-mempool';

/**
 * Read both statuses, decide, and on `resend` send the kept reveal. A status
 * that cannot be read answers `wait` with the reason. A node that already
 * holds the reveal counts as `sent`.
 */
export async function resumePendingReveal(
  record: Pick<InscribeHistoryRecord, 'commit' | 'reveal'>,
  ports: PendingRevealPorts,
): Promise<PendingRevealResult> {
  let reveal: TxChainStatus;
  let commit: TxChainStatus = 'missing';
  try {
    reveal = await ports.txStatus(record.reveal.txid);
    if (reveal === 'missing') commit = await ports.txStatus(record.commit.txid);
  } catch (err) {
    return { decision: { action: 'wait', why: 'status-unavailable' }, reason: errText(err) };
  }
  const decision = decidePendingReveal({ commit, reveal });
  if (decision.action !== 'resend') return { decision };
  try {
    await ports.sendTransaction(record.reveal.hex);
    return { decision, resend: 'sent' };
  } catch (err) {
    const reason = errText(err);
    return { decision, resend: reason.includes(ALREADY_IN_MEMPOOL) ? 'sent' : 'failed', reason };
  }
}

/** The record's status after a refresh; an unreadable status keeps the last known one. */
export function statusAfter(previous: InscribeHistoryStatus, result: PendingRevealResult): InscribeHistoryStatus {
  switch (result.decision.action) {
    case 'done': return 'confirmed';
    case 'check-wallet': return previous === 'not-sent' ? 'not-sent' : 'commit-missing';
    case 'resend': return result.resend === 'sent' ? 'pending' : 'commit-only';
    case 'wait': return result.decision.why === 'reveal-in-mempool' ? 'pending' : previous;
  }
}

const STATUS_SENTENCES: Record<InscribeHistoryStatus, string> = {
  'pending': 'Your inscription was sent. Waiting for it to be confirmed in a block.',
  'commit-only': 'The first transaction is out, the second is not yet. Sending it again.',
  'commit-missing': 'The network does not know these transactions. Check your wallet before you try again.',
  'confirmed': 'Your inscription is confirmed.',
  'not-sent': 'The network did not accept these transactions, so nothing was sent.',
};

/**
 * What a page says about a record. `result` is the record's entry in the last
 * refresh's `results`, `undefined` when it has none (a confirmed record is not
 * asked for): a check that got no answer says so instead of repeating the last
 * known status as if it were the current one.
 */
export function inscribeStatusSentence(record: Pick<InscribeHistoryRecord, 'status'>, result: PendingRevealResult | undefined): string {
  if (result?.decision.action === 'wait' && result.decision.why === 'status-unavailable') {
    return 'We could not check your inscription just now. We will ask again.';
  }
  return STATUS_SENTENCES[record.status];
}

/** Where the consumer keeps the history (localStorage, IndexedDB, a file). */
export interface InscribeHistoryStorage {
  /** The stored value as it was saved, or `undefined`/`null` when there is none. */
  load(): unknown | Promise<unknown>;
  /** Replaces the stored value: the records, then any entry that could not be read as one. */
  save(history: readonly unknown[]): void | Promise<void>;
  /**
   * Runs `work` while no other work on the same stored value runs, in this tab
   * or in another one. A list is read, changed and saved as a whole, so two
   * tabs doing that at once lose what one of them wrote. Not reentrant: `work`
   * calls `load` and `save`, never this. `pageQueue` is one for a value that
   * only this page can reach.
   */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}

/** An `InscribeHistoryStorage.exclusive` for a value that only this page can reach: one piece of work after the other. */
export function pageQueue(): InscribeHistoryStorage['exclusive'] {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const mine = last.then(work);
    last = mine.catch(() => undefined);
    return mine;
  };
}

const pageQueues = new Map<string, InscribeHistoryStorage['exclusive']>();

/** One queue per key, shared by every storage this page opens for it. */
function pageQueueOf(key: string): InscribeHistoryStorage['exclusive'] {
  const queue = pageQueues.get(key) ?? pageQueue();
  pageQueues.set(key, queue);
  return queue;
}

/**
 * The history as JSON text under `key` of a browser storage. `open` is called
 * for every access, because a browser that blocks site data already throws on
 * `window.localStorage`. Text that is no JSON is handed on as one entry, so it
 * counts as unreadable and stays stored.
 *
 * `exclusive` holds a Web Lock named after the key, across all tabs of the
 * site. A page that is not served over https (or from localhost) has no Web
 * Locks: there the work is only kept apart within the page, and a second tab
 * writing in the same moment can overwrite an entry.
 */
export function browserInscribeHistory(open: () => Pick<Storage, 'getItem' | 'setItem'>, key: string): InscribeHistoryStorage {
  return {
    load: () => {
      const text = open().getItem(key);
      return text === null ? null : parseJson(text) ?? text;
    },
    save: (history) => open().setItem(key, JSON.stringify(history)),
    exclusive: <T>(work: () => Promise<T>): Promise<T> => {
      const locks = globalThis.navigator?.locks as LockManager | undefined;
      return locks ? locks.request(`wallet-history:${key}`, work) as Promise<T> : pageQueueOf(key)(work);
    },
  };
}

/**
 * Save the records and the unreadable entries, and return the records that
 * were saved. When the storage refuses (browser storage is small and a reveal
 * carries the whole file), settled records make room: the pairs that were not
 * sent, then the confirmed ones, oldest first. Rejects with the
 * storage's error once none is left.
 */
async function saveMakingRoom(
  storage: InscribeHistoryStorage,
  history: InscribeHistoryRecord[],
  unreadable: readonly unknown[],
): Promise<InscribeHistoryRecord[]> {
  for (;;) {
    try {
      await storage.save([...history, ...unreadable]);
      return history;
    } catch (err) {
      const oldest = (status: InscribeHistoryStatus) => history.filter(r => r.status === status).pop();
      const dropped = oldest('not-sent') ?? oldest('confirmed');
      if (!dropped) throw err;
      history = history.filter(r => r !== dropped);
    }
  }
}

/**
 * Add one inscribe to the stored history and return the history as saved.
 * Rejects when the storage has no room for it next to the open records, and
 * when it does not read back as it was saved.
 */
export async function recordInscribe(
  storage: InscribeHistoryStorage,
  record: InscribeHistoryRecord,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): Promise<InscribeHistoryRecord[]> {
  return storage.exclusive(async () => {
    const before = await storage.load();
    const history = await saveMakingRoom(
      storage, addToInscribeHistory(readInscribeHistory(before), record, cap), unreadableInscribeEntries(before),
    );
    const stored = await storage.load();
    const readsBack = Array.isArray(stored) && (stored as Array<InscribeHistoryRecord | null>).some(r =>
      r?.commit?.hex === record.commit.hex && r.reveal?.hex === record.reveal.hex && r.status === record.status);
    if (!readsBack) throw new Error('the storage does not return the record it was given');
    return history;
  });
}

/**
 * Check every record that is not `confirmed`, resend a reveal that is missing
 * while its commit is out, save the updated statuses, and return each result
 * by commit txid. `unreadable` are the stored entries that are no records; they
 * stay stored. `saveError` is why the statuses could not be saved, `null` when
 * they were: what was found out and resent holds either way.
 *
 * The checks take time, and another tab may write meanwhile, so the statuses go
 * into the history as it is stored after them, read and saved in one `exclusive`. A record that was written in
 * between keeps what it says there, unless its reveal was seen in a block.
 */
export async function refreshInscribeHistory(
  storage: InscribeHistoryStorage,
  ports: PendingRevealPorts,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): Promise<{ history: InscribeHistoryRecord[]; results: Record<string, PendingRevealResult>; unreadable: unknown[]; saveError: string | null }> {
  const results: Record<string, PendingRevealResult> = {};
  const checked = new Map<string, { asked: InscribeHistoryRecord; status: InscribeHistoryStatus }>();
  for (const record of readInscribeHistory(await storage.load())) {
    if (record.status === 'confirmed') continue;
    const result = await resumePendingReveal(record, ports);
    results[record.commit.txid] = result;
    checked.set(record.commit.txid, { asked: record, status: statusAfter(record.status, result) });
  }
  return storage.exclusive(async () => {
    const now = await storage.load();
    const unreadable = unreadableInscribeEntries(now);
    const updated = capped(readInscribeHistory(now), cap).map((record) => {
      const seen = checked.get(record.commit.txid);
      const unchanged = seen?.asked.createdAt === record.createdAt && seen.asked.status === record.status;
      return seen && (unchanged || seen.status === 'confirmed') ? { ...record, status: seen.status } : record;
    });
    try {
      return { history: await saveMakingRoom(storage, updated, unreadable), results, unreadable, saveError: null };
    } catch (err) {
      return { history: updated, results, unreadable, saveError: errText(err) };
    }
  });
}

/** Options for {@link esploraTxStatus}. */
export interface EsploraTxStatusOptions {
  /** Per-request timeout in milliseconds. Default 15s. */
  timeoutMs?: number;
  /** For tests and environments without a global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * A `txStatus` port over Esplora-compatible base URLs (`GET /tx/:txid`). Not
 * `/tx/:txid/status`: electrs answers that with `200 {"confirmed":false}` for a
 * transaction it does not know. The first endpoint that answers `200` decides
 * (`status.confirmed: true` is `confirmed`, `false` is `mempool`), if it is
 * about this very transaction. `missing` only when every endpoint answers
 * `404`; any other failure on an endpoint that did not answer rejects, so an
 * unreachable node is never read as a missing transaction. A text that is no
 * txid rejects before any request: electrs answers it `400`, a backend that
 * opens only the route of a txid `404`.
 */
export function esploraTxStatus(
  endpoints: ReadonlyArray<string>,
  options: EsploraTxStatusOptions = {},
): (txid: string) => Promise<TxChainStatus> {
  if (endpoints.length === 0) throw new Error('esploraTxStatus needs at least one endpoint');
  const bases = endpoints.map(e => e.replace(/\/+$/, ''));
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  return async (txid) => {
    if (!TXID.test(txid)) throw new Error(`esploraTxStatus: ${JSON.stringify(txid)} is not a txid`);
    const failures: string[] = [];
    let notFound = 0;
    for (const base of bases) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}/tx/${txid}`, { cache: 'no-store', signal: controller.signal });
        const text = await res.text();
        if (res.status === 404) {
          notFound++;
          continue;
        }
        if (res.ok) {
          const body = parseJson(text) as { txid?: unknown; status?: { confirmed?: unknown } } | null | undefined;
          const confirmed = body?.status?.confirmed;
          if (body?.txid === txid && typeof confirmed === 'boolean') return confirmed ? 'confirmed' : 'mempool';
        }
        failures.push(`${base}: HTTP ${res.status} ${text.slice(0, 200)}`);
      } catch (err) {
        failures.push(`${base}: ${errText(err)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    if (notFound === bases.length) return 'missing';
    throw new Error(`status of ${txid} unavailable: ${failures.join(' | ')}`);
  };
}

