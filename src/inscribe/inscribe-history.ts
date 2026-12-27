/**
 * The list of inscribe records (`v: 1`) a page can hold beside its wallet
 * history, the storage both lists use, and the question where a transaction is.
 *
 * A record holds a signed pair (commit and reveal), the inscription ids, when
 * it was made and the last known status. It can be the only copy of a reveal
 * whose commit is out, so it stays until it is in a block or the person takes it
 * off: `refreshWalletHistory` gets the list as `WalletHistoryStores.earlier`,
 * asks the node, sends a missing reveal and moves a confirmed record over.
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

/** Where a transaction is, as the node sees it now. */
export type TxChainStatus = 'confirmed' | 'mempool' | 'missing';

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
 * signed reveal, so whoever saves the list stores them again behind the records.
 */
export function unreadableInscribeEntries(value: unknown): unknown[] {
  return storedEntries(value).filter(entry => readInscribeHistoryRecord(entry) === null);
}

/** A stored value that is no list counts as one entry. */
function storedEntries(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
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

