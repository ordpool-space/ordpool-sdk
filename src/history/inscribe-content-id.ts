/**
 * What an inscribe puts on the chain, as one id: the same files with the same
 * details give the same id, whatever pays for them and wherever they go. It
 * tells a page that the inscription it is about to make may be on its way
 * already.
 */
import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { hex } from '@scure/base';

import type { InscribeBatchContent, InscribeContent } from '../inscribe/inscribe-mint-orchestrator.js';

type BatchEntry = InscribeBatchContent['inscriptions'][number];

/**
 * Whether an option is part of what is inscribed. Left out is what a second
 * try may change while it still inscribes the same thing: the coins, the fee, the
 * amounts, the recipient, the sat, and how the bytes are packed. Every option
 * is listed, so a new one does not compile before it is decided here.
 */
const SINGLE: Record<keyof InscribeContent, boolean> = {
  source: true, envelopeFields: true, note: true, contentEncoding: true, pointer: true, metadata: true, metaprotocol: true, rune: true,
  properties: true, propertyEncoding: true, title: true, traits: true, gallery: true,
  tip: false, minimalTagPush: false, recipient: false, compressProperties: false, compressBody: false, postageSats: false,
  satTarget: false, paddingUtxo: false, commitFeeRatePerVbyte: false,
};
const ENTRY: Record<keyof BatchEntry, boolean> = {
  source: true, contentEncoding: true, metadata: true, metaprotocol: true, title: true, traits: true, gallery: true, rune: true, note: true, envelopeFields: true,
  compressProperties: false, compressBody: false, destination: false, satpoint: false,
};
const BATCH: Record<keyof InscribeBatchContent, boolean> = {
  inscriptions: true, parents: true, parentIds: true,
  mode: false, postageSats: false, recipient: false, tip: false, commitFeeRatePerVbyte: false, minimalTagPush: false,
};

/** Decided for every option, read by the test that tries each one. */
export const INSCRIBE_CONTENT_PARTS = { single: SINGLE, entry: ENTRY, batch: BATCH };

/**
 * One value as bytes that no other value has: a letter for its kind, its
 * length, then itself. So no text can stand for the end of one field and the
 * start of the next. The fields of an object are sorted by name, and one that
 * is undefined counts as absent.
 */
function encoded(value: unknown): Uint8Array {
  const framed = (kind: string, size: number, ...parts: Uint8Array[]) => concatBytes(utf8ToBytes(`${kind}${size}:`), ...parts);
  if (value === null) return framed('z', 0);
  // By name, because a value can come from another window, where `instanceof` is false.
  const type = Object.prototype.toString.call(value);
  if (type === '[object Uint8Array]') return framed('b', (value as Uint8Array).length, Uint8Array.from(value as Uint8Array));
  if (type === '[object Map]') return encoded([...value as Map<unknown, unknown>]);
  if (Array.isArray(value)) return framed('a', value.length, ...value.map(encoded));
  switch (typeof value) {
    case 'string': { const text = utf8ToBytes(value); return framed('s', text.length, text); }
    case 'number':
    case 'bigint': { const text = utf8ToBytes(String(value)); return framed('n', text.length, text); }
    case 'boolean': return framed('t', value ? 1 : 0);
    case 'object': {
      if (type !== '[object Object]') throw new Error('an inscription holds plain data only');
      const fields = Object.entries(value as object).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
      return framed('o', fields.length, ...fields.flatMap(([name, v]) => [encoded(name), encoded(v)]));
    }
    default: throw new Error(`an inscription holds no ${typeof value}`);
  }
}

/** The options that count. A gallery names an inscription by its bare id or as an item, which is the same. */
function partsOf<T extends Pick<InscribeContent, 'gallery'>>(from: T, parts: Record<keyof T, boolean>): object {
  const kept = Object.fromEntries(Object.entries(from).filter(([name]) => parts[name as keyof T]));
  return { ...kept, gallery: from.gallery?.map((item) => (typeof item === 'string' ? { id: item } : item)) };
}

const idOf = (inscriptions: object[], parents: string[]): string => hex.encode(sha256(encoded({ inscriptions, parents })));

/** The id of one inscription. A batch of only this one has the same. */
export function inscribeContentId(content: InscribeContent): string {
  return idOf([partsOf(content, SINGLE)], []);
}

/** The id of a batch: all of its inscriptions in their order, and its parents. */
export function inscribeBatchContentId(batch: InscribeBatchContent): string {
  const parents = batch.parents?.map((parent) => parent.id) ?? batch.parentIds ?? [];
  return idOf(batch.inscriptions.map((entry) => partsOf(entry, ENTRY)), [...parents]);
}
