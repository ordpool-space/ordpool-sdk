import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { errorMessage } from '../wallet/wallet-error.js';

/**
 * The value and script of the coins a transaction spends, read from the
 * transactions that created them.
 *
 * A PSBT states the value of each input itself, and whoever built the PSBT
 * wrote it. Where an asset lands follows from the values of all inputs before
 * it, so a wrong value moves every destination. The values here come from the
 * parent transaction, whose hash must be the txid the input names: whoever
 * serves it cannot change them.
 */

declare const READ_FROM_PARENT: unique symbol;

/** One spent coin as its parent transaction states it. Only `readPrevouts` makes one. */
export interface ReadPrevout {
  readonly txid: string;
  readonly vout: number;
  readonly value: bigint;
  /** The output script, hex. */
  readonly script: string;
  /** The parent transaction, hex: a legacy input is signed with it. */
  readonly transactionHex: string;
  readonly [READ_FROM_PARENT]: true;
}

/** A coin whose parent transaction gave no usable answer. */
export interface UnreadPrevout {
  readonly txid: string;
  readonly vout: number;
  readonly unread: 'no-answer' | 'too-large' | 'wrong-transaction' | 'no-such-output';
  /** For a log line. */
  readonly detail: string;
}

/** Serves raw transactions, for example an Esplora `GET /tx/<txid>/hex`. */
export interface RawTransactionPort {
  /** The raw transaction as hex. Stop on `signal`, and do not read more than `maxHexLength` characters. */
  rawTransactionHex(txid: string, limits: { signal: AbortSignal; maxHexLength: number }): Promise<string>;
}

/** No transaction in a block is larger: Core v30.2 `src/consensus/consensus.h`, `MAX_BLOCK_WEIGHT` 4,000,000, one weight unit per witness byte. */
export const MAX_PARENT_TX_BYTES = 4_000_000;

/** How long one parent transaction may take. */
export const PARENT_TX_TIMEOUT_MS = 10_000;

/** How many parent transactions are read at the same time. */
const PARENT_READS_AT_ONCE = 4;

export interface ReadPrevoutsOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

export function isReadPrevout(prevout: ReadPrevout | UnreadPrevout): prevout is ReadPrevout {
  return !('unread' in prevout);
}

/**
 * Reads the coins behind `outpoints`, in their order; each parent transaction
 * is asked for once. A parent that does not come, is too large, or is not the
 * transaction asked for leaves its coins unread, with the reason. There is no
 * other source to fall back to.
 */
export async function readPrevouts(
  port: RawTransactionPort,
  outpoints: ReadonlyArray<{ txid: string; vout: number }>,
  options: ReadPrevoutsOptions = {},
): Promise<Array<ReadPrevout | UnreadPrevout>> {
  const txids = [...new Set(outpoints.map((o) => o.txid))];
  const parents = new Map<string, ReadTransaction | Pick<UnreadPrevout, 'unread' | 'detail'>>();
  for (let i = 0; i < txids.length; i += PARENT_READS_AT_ONCE) {
    await Promise.all(txids.slice(i, i + PARENT_READS_AT_ONCE).map(async (txid) => {
      parents.set(txid, await readTransaction(port, txid, options));
    }));
  }
  return outpoints.map(({ txid, vout }) => {
    const parent = parents.get(txid)!; // why: every txid was read above
    if ('unread' in parent) return { txid, vout, ...parent };
    const output = vout < parent.tx.outputsLength ? parent.tx.getOutput(vout) : undefined;
    if (output?.script === undefined || output.amount === undefined) {
      return { txid, vout, unread: 'no-such-output', detail: `${txid} has no output ${vout}` };
    }
    return { txid, vout, value: output.amount, script: hex.encode(output.script), transactionHex: parent.hex } as ReadPrevout;
  });
}

/** A transaction whose hash is the txid it was asked for by. */
export interface ReadTransaction {
  tx: btc.Transaction;
  hex: string;
}

/** Reads one transaction and checks its hash against `txid`. */
export async function readTransaction(
  port: RawTransactionPort,
  txid: string,
  options: ReadPrevoutsOptions = {},
): Promise<ReadTransaction | Pick<UnreadPrevout, 'unread' | 'detail'>> {
  const maxHexLength = 2 * (options.maxBytes ?? MAX_PARENT_TX_BYTES);
  const timeoutMs = options.timeoutMs ?? PARENT_TX_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raw: string;
  try {
    // The port may ignore the signal, so the wait ends here as well.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error(`no answer within ${timeoutMs} ms`)); }, timeoutMs);
    });
    raw = (await Promise.race([port.rawTransactionHex(txid, { signal: controller.signal, maxHexLength }), late])).trim();
  } catch (err) {
    return { unread: 'no-answer', detail: `${txid}: ${errorMessage(err)}` };
  } finally {
    clearTimeout(timer);
  }
  if (raw.length > maxHexLength) return { unread: 'too-large', detail: `${txid}: ${raw.length / 2} bytes` };
  try {
    const tx = btc.Transaction.fromRaw(hex.decode(raw), {
      allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true,
    });
    if (tx.id === txid) return { tx, hex: raw };
    return { unread: 'wrong-transaction', detail: `asked for ${txid}, got ${tx.id}` };
  } catch (err) {
    return { unread: 'wrong-transaction', detail: `${txid}: ${errorMessage(err)}` };
  }
}
