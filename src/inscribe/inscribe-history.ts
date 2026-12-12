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
 *   - after submitting a pair (or on an error that carries `signedPair`), it
 *     calls {@link recordInscribe};
 *   - on load, it calls {@link refreshInscribeHistory}, which resends a reveal
 *     only while it is missing and its commit is out.
 * {@link decidePendingReveal} is the pure decision behind the refresh.
 */

import type { SignedInscribePair } from './inscribe-errors.js';
import { errorMessage as errText } from '../wallet/wallet-error.js';
import { txidOf } from './inscribe-signed-pair.js';
import { parseJson } from './json-body.js';

/**
 * The last known state of an inscribe:
 *   - `pending`: submitted, the reveal is in the mempool or not checked yet;
 *   - `commit-only`: the commit is out and the reveal is not (a resend failed);
 *   - `confirmed`: the reveal is in a block, the inscription exists;
 *   - `commit-missing`: neither is on the network (never sent, or the commit
 *     was replaced); the person checks their wallet.
 */
export type InscribeHistoryStatus = 'pending' | 'commit-only' | 'confirmed' | 'commit-missing';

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

/** How many inscribes the history keeps unless the caller says otherwise. */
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
const STATUSES: readonly InscribeHistoryStatus[] = ['pending', 'commit-only', 'confirmed', 'commit-missing'];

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

/** A stored history read back; entries that are not records are left out. */
export function readInscribeHistory(value: unknown): InscribeHistoryRecord[] {
  if (!Array.isArray(value)) return [];
  return value.map(readInscribeHistoryRecord).filter((r): r is InscribeHistoryRecord => r !== null);
}

/**
 * The history with `record` added: newest first, a record with the same commit
 * replaced, and only the newest `cap` kept (the oldest drop out).
 */
export function addToInscribeHistory(
  history: readonly InscribeHistoryRecord[],
  record: InscribeHistoryRecord,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): InscribeHistoryRecord[] {
  return [record, ...history.filter(r => r.commit.txid !== record.commit.txid)]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, Math.max(0, cap));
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
    case 'check-wallet': return 'commit-missing';
    case 'resend': return result.resend === 'sent' ? 'pending' : 'commit-only';
    case 'wait': return result.decision.why === 'reveal-in-mempool' ? 'pending' : previous;
  }
}

/** Where the consumer keeps the history (localStorage, IndexedDB, a file). */
export interface InscribeHistoryStorage {
  /** The stored value as it was saved, or `undefined`/`null` when there is none. */
  load(): unknown | Promise<unknown>;
  save(history: InscribeHistoryRecord[]): void | Promise<void>;
}

/** Add one inscribe to the stored history and return the history as saved. */
export async function recordInscribe(
  storage: InscribeHistoryStorage,
  record: InscribeHistoryRecord,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): Promise<InscribeHistoryRecord[]> {
  const history = addToInscribeHistory(readInscribeHistory(await storage.load()), record, cap);
  await storage.save(history);
  return history;
}

/**
 * Check every record that is not `confirmed`, resend a reveal that is missing
 * while its commit is out, save the updated statuses, and return each result
 * by commit txid. `confirmed` records are not looked up again.
 */
export async function refreshInscribeHistory(
  storage: InscribeHistoryStorage,
  ports: PendingRevealPorts,
  cap: number = INSCRIBE_HISTORY_DEFAULT_CAP,
): Promise<{ history: InscribeHistoryRecord[]; results: Record<string, PendingRevealResult> }> {
  const history = readInscribeHistory(await storage.load()).slice(0, Math.max(0, cap));
  const results: Record<string, PendingRevealResult> = {};
  const updated: InscribeHistoryRecord[] = [];
  for (const record of history) {
    if (record.status === 'confirmed') {
      updated.push(record);
      continue;
    }
    const result = await resumePendingReveal(record, ports);
    results[record.commit.txid] = result;
    updated.push({ ...record, status: statusAfter(record.status, result) });
  }
  await storage.save(updated);
  return { history: updated, results };
}

/** Options for {@link esploraTxStatus}. */
export interface EsploraTxStatusOptions {
  /** Per-request timeout in milliseconds. Default 15s. */
  timeoutMs?: number;
  /** For tests and environments without a global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * A `txStatus` port over Esplora-compatible base URLs (`GET /tx/:txid/status`).
 * The first endpoint that answers `200` decides (`confirmed: true` is
 * `confirmed`, otherwise `mempool`). `missing` only when every endpoint answers
 * `404`; any other failure on an endpoint that did not answer rejects, so an
 * unreachable node is never read as a missing transaction.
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
    const failures: string[] = [];
    let notFound = 0;
    for (const base of bases) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}/tx/${txid}/status`, { signal: controller.signal });
        const text = await res.text();
        if (res.status === 404) {
          notFound++;
          continue;
        }
        if (res.ok) {
          const parsed = parseJson(text) as { confirmed?: unknown } | undefined;
          if (typeof parsed?.confirmed === 'boolean') return parsed.confirmed ? 'confirmed' : 'mempool';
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

