import { spendsOutputIntoEnvelope, type EnvelopeSpendTx } from '../inscribe/envelope-spend.js';
import { CAT21_LOCK_TIME } from '../cat21-protocol/cat21-lock-time.js';
import { errorMessage } from '../wallet/wallet-error.js';

/**
 * The unconfirmed transactions that spend a transaction about to be replaced,
 * over every generation.
 *
 * A replacement evicts them all (Core v30.2 `src/validation.cpp`
 * `ReplacementChecks`: the fees of `all_conflicts` are summed up). What the
 * recipient does with an output of their own is theirs to send again. These
 * stop a replacement:
 *   - a pending inscription reveal: it is signed for the output it spends,
 *     and that output would be gone;
 *   - a spend of the wallet's own output: a payment of ours would disappear
 *     without a word;
 *   - a cat being minted, and a spend of an output that carries an asset or
 *     whose content is not known;
 *   - more transactions than Core replaces at once, and an answer that cannot
 *     be read, which is never "nothing spends it".
 */

/**
 * The most transactions one replacement may evict, the replaced one included:
 * Core v30.2 `src/policy/rbf.h` `MAX_REPLACEMENT_CANDIDATES`, compared in
 * `rbf.cpp` `GetEntriesForConflicts` with `GetCountWithDescendants()`, which
 * starts at 1 for the transaction itself (`src/kernel/mempool_entry.h`).
 */
export const MAX_REPLACED_TRANSACTIONS = 100;

/** Esplora answers `/txs/outspends` for at most this many txids (ordpool-electrs `src/rest.rs`). */
const OUTSPENDS_AT_ONCE = 50;

/** The two Esplora reads, as parsed JSON. Reject when there is no answer. */
export interface DescendantsPort {
  /** `GET /txs/outspends?txids=<a,b,…>`: per txid, the spend of each of its outputs. */
  outspends(txids: string[]): Promise<unknown>;
  /** `GET /tx/<txid>`. */
  tx(txid: string): Promise<unknown>;
}

export interface Descendant {
  txid: string;
  feeSats: number;
}

export type DescendantsRefusal =
  | { reason: 'descendants-unread'; detail: string }
  | { reason: 'too-many-replaced' }
  | { reason: 'descendant-reveal' | 'own-follow-up' | 'descendant-mints-cat' | 'descendant-moves-asset'; txid: string };

export type DescendantsRead =
  | { ok: true; descendants: Descendant[]; feeSats: number }
  | { ok: false; refusal: DescendantsRefusal };

/** The transaction to replace: each output's script (hex), and whether it is known to carry no asset. */
export interface ReplacedTransaction {
  txid: string;
  outputs: ReadonlyArray<{ script: string; carriesNothing: boolean }>;
}

interface ReadDescendant extends Descendant {
  lockTime: number;
  vin: Array<EnvelopeSpendTx['vin'][number]>;
  scripts: string[];
}

class Unreadable extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The txids that spend outputs of one transaction. Esplora answers `[]` for a txid it does not know, so another count than its outputs is no answer. */
function spendersIn(answer: unknown, outputs: number): string[] {
  if (!Array.isArray(answer) || answer.length !== outputs) throw new Unreadable('outspends: one entry per output was expected');
  return answer.flatMap((spend: unknown) => {
    if (!isRecord(spend) || typeof spend.spent !== 'boolean') throw new Unreadable('outspends: no spent flag');
    if (!spend.spent) return [];
    // A confirmed spender means the transaction itself is confirmed.
    if (typeof spend.txid !== 'string' || !isRecord(spend.status) || spend.status.confirmed !== false) throw new Unreadable('outspends: not an unconfirmed spend');
    return [spend.txid];
  });
}

function descendantOf(txid: string, tx: unknown): ReadDescendant {
  if (!isRecord(tx) || tx.txid !== txid) throw new Unreadable(`tx ${txid}: another transaction`);
  const { fee, locktime, vin, vout } = tx;
  if (typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0 || typeof locktime !== 'number') throw new Unreadable(`tx ${txid}: no fee or lock time`);
  if (!Array.isArray(vin) || !vin.every((i) => isRecord(i) && typeof i.txid === 'string' && typeof i.vout === 'number')) throw new Unreadable(`tx ${txid}: unreadable inputs`);
  if (!Array.isArray(vout) || vout.length === 0 || !vout.every((o) => isRecord(o) && typeof o.scriptpubkey === 'string')) throw new Unreadable(`tx ${txid}: unreadable outputs`);
  return { txid, feeSats: fee, lockTime: locktime, vin, scripts: vout.map((o) => (o as { scriptpubkey: string }).scriptpubkey) };
}

/** Reads every generation of descendants of `replaced` and judges them. `ownScripts` are the wallet's output scripts, hex. */
export async function readDescendants(replaced: ReplacedTransaction, ownScripts: ReadonlySet<string>, port: DescendantsPort): Promise<DescendantsRead> {
  const refuse = (refusal: DescendantsRefusal): DescendantsRead => ({ ok: false, refusal });
  const found = new Map<string, ReadDescendant>();
  const scriptsOf = (txid: string): string[] | undefined => (txid === replaced.txid ? replaced.outputs.map((o) => o.script) : found.get(txid)?.scripts);
  try {
    let level = [replaced.txid];
    while (level.length > 0) {
      const next = new Set<string>();
      for (let i = 0; i < level.length; i += OUTSPENDS_AT_ONCE) {
        const batch = level.slice(i, i + OUTSPENDS_AT_ONCE);
        const answer = await port.outspends(batch);
        if (!Array.isArray(answer) || answer.length !== batch.length) throw new Unreadable('outspends: one answer per transaction was expected');
        batch.forEach((txid, k) => {
          for (const spender of spendersIn(answer[k], scriptsOf(txid)?.length ?? 0)) if (!found.has(spender)) next.add(spender);
        });
      }
      if (1 + found.size + next.size > MAX_REPLACED_TRANSACTIONS) return refuse({ reason: 'too-many-replaced' });
      for (const txid of next) found.set(txid, descendantOf(txid, await port.tx(txid)));
      level = [...next];
    }
  } catch (err) {
    return refuse({ reason: 'descendants-unread', detail: errorMessage(err) });
  }

  const nothingOn = new Map<string, boolean>();
  /** Whether the replaced output an input spends is known to carry no asset. */
  const carriesNothing = (txid: string, vout: number): boolean => {
    if (txid === replaced.txid) return replaced.outputs[vout]?.carriesNothing ?? false;
    const known = nothingOn.get(txid);
    if (known !== undefined) return known;
    const parent = found.get(txid);
    // A coin from outside the replaced set may bring anything.
    const nothing = parent !== undefined && parent.vin.every((i) => carriesNothing(i.txid, i.vout));
    nothingOn.set(txid, nothing);
    return nothing;
  };

  const descendants = [...found.values()];
  for (const { txid, vin } of descendants) {
    const replacedInputs = vin.filter((i) => i.txid === replaced.txid || found.has(i.txid));
    if (replacedInputs.length === 0) return refuse({ reason: 'descendants-unread', detail: `tx ${txid}: spends none of the replaced transactions` });
    if (replacedInputs.some((i) => spendsOutputIntoEnvelope({ vin }, i.txid))) return refuse({ reason: 'descendant-reveal', txid });
  }
  for (const { txid, vin } of descendants) {
    if (vin.some((i) => ownScripts.has(scriptsOf(i.txid)?.[i.vout] ?? ''))) return refuse({ reason: 'own-follow-up', txid });
  }
  for (const { txid, vin, lockTime } of descendants) {
    if (lockTime === CAT21_LOCK_TIME) return refuse({ reason: 'descendant-mints-cat', txid });
    if (vin.some((i) => scriptsOf(i.txid) && !carriesNothing(i.txid, i.vout))) return refuse({ reason: 'descendant-moves-asset', txid });
  }
  return { ok: true, descendants: descendants.map(({ txid, feeSats }) => ({ txid, feeSats })), feeSats: descendants.reduce((sum, d) => sum + d.feeSats, 0) };
}
