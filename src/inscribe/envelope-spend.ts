import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/**
 * Whether a transaction spends an output of a given parent into an ord
 * envelope, the shape of a reveal spending its commit.
 *
 * A wallet asks this before it offers a fee bump (RBF) of an unconfirmed
 * transaction: if an unconfirmed descendant spends one of its outputs into an
 * envelope, that descendant is most likely a pre-signed reveal, and a
 * replacement with a new txid leaves it without its input.
 *
 * The envelope test follows ord (`RawEnvelope::from_tapscript`,
 * src/inscriptions/envelope.rs): only the leaf script of a script-path spend
 * counts (BIP341, after removing an annex), and an envelope starts with an
 * empty push, OP_IF and a push of "ord", in any push encoding. It answers
 * `true` for every such start, also where ord would later drop the envelope,
 * and `true` for data it cannot read: the caller only refuses a fee bump on
 * `true`, so a doubtful case refuses rather than risks a stranded reveal.
 */

/**
 * The parts of an esplora transaction this needs: each input's outpoint,
 * witness (hex) and, when present, the type of the output it spends.
 */
export interface EnvelopeSpendTx {
  vin: ReadonlyArray<{
    txid: string;
    vout: number;
    witness?: ReadonlyArray<string> | null;
    prevout?: { scriptpubkey_type?: string } | null;
  }>;
}

/** esplora's `scriptpubkey_type` for a taproot output, the only kind a script-path spend with a leaf script comes from. */
const TAPROOT = 'v1_p2tr';

/** The protocol identifier "ord". */
const ORD = new Uint8Array([0x6f, 0x72, 0x64]);
const HEX = /^(?:[0-9a-f]{2})*$/i;
const TXID = /^[0-9a-f]{64}$/i;

/** The leaf script of a script-path spend (BIP341), or `null` for a key-path spend. */
function leafScript(witness: ReadonlyArray<string>): string | null {
  const n = witness.length;
  if (n < 2) return null;
  // annex: at least two elements and the last one starts with 0x50
  if (/^50/i.test(witness[n - 1])) return n < 3 ? null : witness[n - 3];
  return witness[n - 2];
}

const isEmptyPush = (op: unknown) => op === 0 || (op instanceof Uint8Array && op.length === 0);
const isOrdPush = (op: unknown) => op instanceof Uint8Array && op.length === ORD.length && op.every((b, i) => b === ORD[i]);

/**
 * Whether a witness starts an ord envelope in its leaf script. `true` when the
 * witness cannot be read (an element that is not hex, a script that does not
 * decode).
 */
export function witnessCarriesEnvelope(witness: ReadonlyArray<string> | null | undefined): boolean {
  if (witness == null) return false;
  if (!Array.isArray(witness)) return true;
  if (witness.length === 0) return false;
  if (!witness.every(e => typeof e === 'string' && HEX.test(e))) return true;
  const script = leafScript(witness);
  if (script === null) return false;
  let ops: ReturnType<typeof btc.Script.decode>;
  try {
    ops = btc.Script.decode(hex.decode(script));
  } catch {
    return true;
  }
  for (let i = 0; i + 2 < ops.length; i++) {
    if (isEmptyPush(ops[i]) && ops[i + 1] === 'IF' && isOrdPush(ops[i + 2])) return true;
  }
  return false;
}

/**
 * The indexes of the inputs that spend an output of `parentTxid` and carry an
 * envelope. An input whose `prevout.scriptpubkey_type` names a non-taproot
 * output is skipped; without a `prevout` its witness is read. A transaction or parent txid that cannot be read lists every input
 * that might match, and `[-1]` when not even the inputs can be read.
 */
export function inputsSpendingIntoEnvelope(tx: EnvelopeSpendTx, parentTxid: string): number[] {
  if (typeof parentTxid !== 'string' || !TXID.test(parentTxid) || !Array.isArray(tx?.vin)) return [-1];
  const parent = parentTxid.toLowerCase();
  const hits: number[] = [];
  tx.vin.forEach((input, i) => {
    const txid = typeof input?.txid === 'string' ? input.txid.toLowerCase() : null;
    if (txid !== null && txid !== parent) return;
    if (txid === null) {
      hits.push(i);
      return;
    }
    const spentType = input.prevout?.scriptpubkey_type;
    // A spend of a non-taproot output has no leaf script; its witness (a
    // signature and a key, a P2WSH script) is never read for an envelope.
    if (typeof spentType === 'string' && spentType !== TAPROOT) return;
    if (witnessCarriesEnvelope(input.witness)) hits.push(i);
  });
  return hits;
}

/**
 * Whether `tx` spends an output of `parentTxid` into an ord envelope. Fails
 * closed: unreadable data answers `true`.
 */
export function spendsOutputIntoEnvelope(tx: EnvelopeSpendTx, parentTxid: string): boolean {
  return inputsSpendingIntoEnvelope(tx, parentTxid).length > 0;
}
