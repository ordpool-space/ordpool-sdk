/**
 * The one place a cat id meets cat21-ord's key for it.
 *
 * cat21-ord (`--index-cat21`) stores a cat in ord's inscription tables, so
 * its `/output` `cats`, `/address` `cats` and `/inscription/<key>` speak of a
 * cat as `<mint txid>i0`. A cat's id is its mint txid (`CatId`): one
 * transaction mints one cat, so the index is always 0. Code that calls
 * cat21-ord converts here and nowhere else; the key never leaves that code.
 */

import { parseCatId, type CatId } from '../cat21-core/cat-id.js';

/** cat21-ord's key for a cat, as its JSON spells it. */
const CAT21_ORD_CAT_KEY = /^([0-9a-f]{64})i0$/;

/** cat21-ord's key for the cat `catId`, for a cat21-ord request path. */
export function cat21OrdKeyOfCat(catId: CatId): string {
  return `${catId}i0`;
}

/**
 * The cat id behind a key cat21-ord answered with. Throws on anything else,
 * an index other than 0 included, so an answer the SDK does not expect fails
 * loudly instead of naming a cat that is not there.
 */
export function catIdOfCat21OrdKey(key: unknown): CatId {
  const m = typeof key === 'string' ? CAT21_ORD_CAT_KEY.exec(key) : null;
  if (!m) throw new TypeError(`cat21-ord answered ${JSON.stringify(key)}, not a cat key`);
  return parseCatId(m[1]);
}
