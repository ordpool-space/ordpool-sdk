/**
 * Which CAT-21 cats ride on one output, read from a cat21-ord instance
 * (`--index-cat21`).
 *
 * cat21-ord's `GET /output/<txid>:<vout>` lists the cats on the output in its
 * `cats` field by cat21-ord's key for a cat (`cat21-ord-cat-key.ts`), never as
 * cat numbers. Each key resolves through `GET /inscription/<key>`, whose
 * `number` is the cat number: cat21-ord indexes nothing but cats, so the
 * number it stores is the cat number, the same one its `/address` index
 * returns as `cat_numbers` (an i32; a cursed entry is negative and is kept,
 * as there). Shapes:
 * `cat21OrdOutputWithCatFixture`, `cat21OrdOutputWithoutCatsFixture`,
 * `cat21OrdCatInscriptionFixture` (captured from cat21-ord).
 *
 * The answer feeds an ask check (the cats a seller signed for against the
 * cats on the output now), so every shape it does not expect fails loudly
 * instead of shrinking the list: a cat dropped from the answer reads as "the
 * bundle changed" or, worse, as "nothing here".
 *
 * No host is built in: the caller hands in a {@link Cat21OrdReader}, usually
 * {@link cat21OrdFetchReader} over its own cat21-ord base URL.
 */

import type { CatId } from '../cat21-core/cat-id.js';
import { type ReadLimit, withinReadLimit } from '../cat21-core/request-limit.js';
import { cat21OrdKeyOfCat, catIdOfCat21OrdKey } from './cat21-ord-cat-key.js';
import { OrdHttpStatusError } from './ord-http-status-error.js';

/** How a read asks its servers. */
export interface ReadOptions extends ReadLimit {
  /** Sends every request of the read, the global one when not given. For a caller that decides itself which servers may be asked. */
  fetch?: typeof fetch;
}

/** GET one cat21-ord JSON path. */
export interface Cat21OrdReader {
  /**
   * GET `path` (starting with `/`) as JSON: the parsed body for a 2xx, `null`
   * for a 404, a throw for any other status.
   */
  getJson(path: string): Promise<unknown>;
}

/**
 * A {@link Cat21OrdReader} over `fetch`. `baseUrl` is the caller's cat21-ord
 * (a trailing slash is tolerated); `fetch` defaults to the global one.
 * cat21-ord answers only a JSON `Accept` (`--disable-html` sends 406
 * otherwise), so every request asks for JSON. Each request has its own time limit.
 */
export function cat21OrdFetchReader(
  baseUrl: string,
  opts: ReadOptions = {},
): Cat21OrdReader {
  const base = baseUrl.replace(/\/+$/, '');
  const fetchImpl = opts.fetch ?? fetch;
  return {
    getJson(path: string): Promise<unknown> {
      const url = `${base}${path}`;
      return withinReadLimit(opts, async (signal) => {
        const response = await fetchImpl(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
        if (response.status === 404) return null;
        if (!response.ok) throw new OrdHttpStatusError(`cat21-ord ${url} answered ${response.status}`, response.status, url);
        return await response.json() as unknown;
      });
    },
  };
}

/**
 * How many `/inscription/<key>` requests one call keeps in flight. cat21-ord's
 * `/output` names the cats only by their key, so each cat costs one
 * request; an output carrying many cats would otherwise open one request per
 * cat at once against the single cat21-ord that the ask, bid and pruner
 * checks share. Four keeps such an output's lookups from crowding that instance
 * out, and leaves the common output, with one cat, at one request.
 */
export const CATS_AT_OUTPUT_CONCURRENCY = 4;

/**
 * The cat numbers on `txid:vout`, ascending and without duplicates.
 *
 * - `null`: the output carries no cat any more, or never existed: cat21-ord
 *   answers 404 (unknown), or 200 with `spent: true` (spent; that answer also
 *   says `indexed: false` and drops the sat ranges, so it is read first).
 * - `[]`: the output exists, is unspent and carries no cat.
 * - throws: cat21-ord has not indexed the unspent output yet (`indexed: false`,
 *   or no sat ranges), answers another error, `cats` is missing or holds
 *   something other than a cat key, a key does not resolve, or its `number`
 *   is not a cat number.
 */
export async function getCatsAtOutput(reader: Cat21OrdReader, txid: string, vout: number): Promise<number[] | null> {
  if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error(`getCatsAtOutput: ${txid} is not a txid`);
  if (!Number.isSafeInteger(vout) || vout < 0) throw new Error(`getCatsAtOutput: ${vout} is not an output index`);
  const outpoint = `${txid.toLowerCase()}:${vout}`;

  const output = await reader.getJson(`/output/${outpoint}`);
  if (output === null) return null;
  const { cats, indexed, sat_ranges, spent } = output as {
    cats?: unknown; indexed?: unknown; sat_ranges?: unknown; spent?: unknown;
  };
  if (spent === true) return null;
  if (indexed === false || !Array.isArray(sat_ranges) || sat_ranges.length === 0) {
    throw new Error(`getCatsAtOutput: cat21-ord has not indexed /output/${outpoint} yet`);
  }
  if (!Array.isArray(cats)) throw new Error(`getCatsAtOutput: cat21-ord /output/${outpoint} has no cats list`);

  const ids: CatId[] = [];
  for (const key of cats) {
    try {
      ids.push(catIdOfCat21OrdKey(key));
    } catch {
      throw new Error(`getCatsAtOutput: /output/${outpoint} lists ${JSON.stringify(key)}, not a cat`);
    }
  }
  const catNumberOf = async (id: CatId): Promise<number> => {
    const path = `/inscription/${cat21OrdKeyOfCat(id)}`;
    const record = await reader.getJson(path);
    if (record === null) throw new Error(`getCatsAtOutput: /output/${outpoint} lists cat ${id}, which ${path} does not know`);
    const number = (record as { number?: unknown }).number;
    if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
      throw new Error(`getCatsAtOutput: cat ${id} has number ${JSON.stringify(number)}, not a cat number`);
    }
    return number;
  };

  // A pool of at most CATS_AT_OUTPUT_CONCURRENCY workers, each taking the next
  // id when its request is answered. After the first failure no worker starts
  // another request, and the call rejects with that failure.
  const numbers: number[] = new Array(ids.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < ids.length) {
      const i = next++;
      try {
        numbers[i] = await catNumberOf(ids[i]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CATS_AT_OUTPUT_CONCURRENCY, ids.length) }, worker));
  return [...new Set(numbers)].sort((a, b) => a - b);
}
