/**
 * The id of a CAT-21 cat. One transaction mints one cat, so a cat's id is
 * its mint txid: 64 hex characters, no suffix. A cat is not an inscription
 * and has no inscription id.
 *
 * cat21-ord keys a cat as `<txid>i0` internally. That key is formed and read
 * only in `cat21-ord/cat21-ord-cat-key.ts`, at the calls into cat21-ord.
 */

const CAT_ID = /^[0-9a-fA-F]{64}$/;

/** A cat id in lower-case hex, as `parseCatId` returns it. */
export type CatId = string & { readonly __catId: true };

/**
 * The cat id `raw` names, in lower-case hex. Throws a `TypeError` on
 * anything that is not 64 hex characters, an inscription-style
 * `<txid>i<n>` included.
 */
export function parseCatId(raw: unknown): CatId {
  if (typeof raw !== 'string' || !CAT_ID.test(raw)) throw new TypeError(`invalid cat id ${String(raw)}`);
  return raw.toLowerCase() as CatId;
}

/** True when `raw` is a cat id `parseCatId` accepts. */
export function isCatId(raw: unknown): raw is string {
  return typeof raw === 'string' && CAT_ID.test(raw);
}

/** Cat ids as one list: each in lower-case hex, each once, ascending. Throws on a value that is not a cat id. */
export function canonicalCatIds(ids: readonly unknown[]): CatId[] {
  return [...new Set(ids.map(parseCatId))].sort();
}
