/**
 * What each part of an inscription costs in the reveal, so a person can
 * decide what to put into the transaction: the body, its content type and
 * encoding, metadata, properties (title, traits, gallery), a note, a parent
 * or delegate, and the rest (envelope frame, signing key, inputs, outputs).
 *
 * The parts are read from the envelope script the reveal actually carries,
 * by decoding it back into its pushes, so the breakdown cannot drift from
 * the encoder. The envelope lives in the witness, where a byte is one weight
 * unit, so a part's weight is its encoded bytes. Everything not attributed to
 * a part is `rest`: the envelope frame (`OP_FALSE OP_IF "ord" … OP_ENDIF`),
 * `<pubkey> OP_CHECKSIG`, the script's length prefix, the control block, the
 * signature, the inputs and outputs.
 *
 * The parts add up exactly: weights to the reveal's weight, vbytes to its
 * vsize, sats to its fee. Each part's sats are its weight's share of the fee
 * rounded down; the remainder of that rounding goes to `rest`, and so does
 * the vsize rounding (vsize = ceil(weight / 4)).
 */

import { Script } from '@scure/btc-signer';

import { ORD_TAGS } from './inscription-envelope.js';

/** The parts of one inscription, in the order a breakdown lists them. */
export const REVEAL_PART_NAMES = [
  'body', 'contentType', 'metadata', 'properties', 'note', 'parent', 'delegate', 'otherFields',
] as const;

export type RevealPartName = typeof REVEAL_PART_NAMES[number];

/** One part's share of the reveal. */
export interface RevealCostPart {
  /** Bytes of the envelope script this part takes (its tag and value pushes). */
  envelopeBytes: number;
  /** Weight units; a witness byte is one. */
  weight: number;
  /** The part's share of the reveal's vsize: weight / 4, a multiple of 0.25. */
  vbytes: number;
  /** The part's share of the reveal fee, in whole sats. */
  feeSats: number;
}

export type InscriptionRevealParts = Record<RevealPartName, RevealCostPart>;

export interface RevealBreakdown {
  /** One entry per inscription in the envelope script, in order. */
  inscriptions: InscriptionRevealParts[];
  /** Everything shared that no inscription's part covers. */
  rest: RevealCostPart;
}

const PART_OF_TAG: Record<number, RevealPartName> = {
  [ORD_TAGS.content_type]: 'contentType',
  [ORD_TAGS.content_encoding]: 'contentType',
  [ORD_TAGS.metadata]: 'metadata',
  [ORD_TAGS.properties]: 'properties',
  [ORD_TAGS.property_encoding]: 'properties',
  [ORD_TAGS.note]: 'note',
  [ORD_TAGS.parent]: 'parent',
  [ORD_TAGS.delegate]: 'delegate',
};

type ScriptItem = ReturnType<typeof Script.decode>[number];

/** Encoded length of one decoded item: what it took in the script. */
const itemBytes = (item: ScriptItem): number => Script.encode([item]).length;

/** A tag as decoded: a 1-byte push, or a pushnum (`OP_1`..`OP_16`, decoded as a number). */
function tagOf(item: ScriptItem): number | null {
  if (item instanceof Uint8Array) return item.length === 1 ? item[0] : null;
  return typeof item === 'number' ? item : null;
}

const isOrdMarker = (item: ScriptItem): boolean =>
  item instanceof Uint8Array && item.length === 3 && item[0] === 0x6f && item[1] === 0x72 && item[2] === 0x64;

const emptyBytes = (): Record<RevealPartName, number> =>
  Object.fromEntries(REVEAL_PART_NAMES.map((name) => [name, 0])) as Record<RevealPartName, number>;

/**
 * The envelope bytes per part of each inscription in a reveal script built by
 * `buildBatchInscriptionScript`. The frame of each envelope is not counted.
 */
export function envelopePartBytes(envelopeScript: Uint8Array): Array<Record<RevealPartName, number>> {
  const items = Script.decode(envelopeScript);
  const result: Array<Record<RevealPartName, number>> = [];
  let i = 0;
  while (i < items.length) {
    // An envelope opens with OP_FALSE OP_IF "ord".
    if (!(items[i] === 0 && items[i + 1] === 'IF' && isOrdMarker(items[i + 2]))) {
      i++;
      continue;
    }
    i += 3;
    const parts = emptyBytes();
    // Tag/value pairs until the body separator (a tag position holding OP_0) or the close.
    while (i < items.length && items[i] !== 'ENDIF' && items[i] !== 0) {
      const tag = tagOf(items[i]);
      const part = (tag !== null && PART_OF_TAG[tag]) || 'otherFields';
      parts[part] += itemBytes(items[i]) + (i + 1 < items.length ? itemBytes(items[i + 1]) : 0);
      i += 2;
    }
    // The separator and every body push belong to the body.
    while (i < items.length && items[i] !== 'ENDIF') {
      parts.body += itemBytes(items[i]);
      i++;
    }
    i++; // ENDIF
    result.push(parts);
  }
  return result;
}

/**
 * The reveal's cost split into the parts of each inscription and the rest.
 * `revealWeight`, `revealVsize` and `revealFeeSats` are the reveal's own
 * measured numbers; the parts sum to each of them exactly.
 */
export function revealBreakdown(
  envelopeScript: Uint8Array,
  revealWeight: number,
  revealVsize: number,
  revealFeeSats: number,
): RevealBreakdown {
  let weightSum = 0;
  let vbyteSum = 0;
  let feeSum = 0;
  const inscriptions = envelopePartBytes(envelopeScript).map((bytes) => {
    const parts = {} as InscriptionRevealParts;
    for (const name of REVEAL_PART_NAMES) {
      const weight = bytes[name];
      // Integer division: the share rounds down, the remainder goes to rest.
      const feeSats = Math.floor((revealFeeSats * weight) / revealWeight);
      parts[name] = { envelopeBytes: weight, weight, vbytes: weight / 4, feeSats };
      weightSum += weight;
      vbyteSum += weight / 4;
      feeSum += feeSats;
    }
    return parts;
  });
  const restWeight = revealWeight - weightSum;
  const scriptBytes = envelopeScript.length;
  return {
    inscriptions,
    rest: {
      envelopeBytes: scriptBytes - weightSum,
      weight: restWeight,
      vbytes: revealVsize - vbyteSum,
      feeSats: revealFeeSats - feeSum,
    },
  };
}
