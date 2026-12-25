import { isCatId, type CatId } from '../cat21-core/cat-id.js';
import { withinReadLimit } from '../cat21-core/request-limit.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';
import type { ReadOptions } from './cats-at-output.js';

/**
 * The cat number of one CAT-21 cat, from cat21-ord's
 * `GET /inscription/<key>` (`number`, the key from `cat21OrdKeyOfCat`).
 * cat21-ord indexes only cats, so the number it stores is the cat number.
 *
 * Resolves `null` when the lookup fails or answers without an integer
 * `number`. The number is for display: its absence must never turn a scan that
 * found a cat into a failed one.
 *
 * A value that is not a cat id is never asked for. The answer counts only
 * when its `id` is the key asked for. cat21-ord also
 * resolves `/inscription/<number>`, so a path that is not the cat's key
 * would come back as another cat's record, and the UI would name a cat that
 * is not on the coin.
 */
export async function lookupCatNumber(
  cat21OrdApiUrl: string,
  catId: CatId,
  opts: ReadOptions = {},
): Promise<number | null> {
  return (await lookupCatRecord(cat21OrdApiUrl, catId, opts))?.number ?? null;
}

/** What cat21-ord's record of one cat says: its number, and where it sits (`satpoint`, and `sat` with `--index-sats`). */
export interface CatRecord {
  number: number | null;
  satpoint: string | null;
  sat: number | null;
}

/**
 * The record of one cat from cat21-ord's `GET /inscription/<key>`, under the
 * same rules as `lookupCatNumber`: null when the lookup fails or the answer
 * is not the record of the key asked for.
 */
export async function lookupCatRecord(
  cat21OrdApiUrl: string,
  catId: CatId,
  opts: ReadOptions = {},
): Promise<CatRecord | null> {
  if (!isCatId(catId)) return null;
  const key = cat21OrdKeyOfCat(catId);
  const url = `${cat21OrdApiUrl.replace(/\/+$/, '')}/inscription/${key}`;
  try {
    const body = await withinReadLimit(opts, async (signal) => {
      const response = await (opts.fetch ?? fetch)(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
      return response.ok ? (await response.json()) as { id?: unknown; number?: unknown; satpoint?: unknown; sat?: unknown } : null;
    });
    if (body?.id !== key) return null;
    return {
      number: typeof body.number === 'number' && Number.isSafeInteger(body.number) ? body.number : null,
      satpoint: typeof body.satpoint === 'string' ? body.satpoint : null,
      sat: typeof body.sat === 'number' && Number.isSafeInteger(body.sat) ? body.sat : null,
    };
  } catch {
    return null;
  }
}

/**
 * The sat a cat sits on in `outpoint`, from its record: null unless the
 * record places the cat on that very output (`<txid>:<vout>:<offset>`). A
 * cat can sit anywhere on a coin, so the output's first sat says nothing
 * about it.
 */
export function catSatIn(outpoint: string, record: CatRecord | null): number | null {
  if (!record || record.sat === null || record.satpoint === null) return null;
  return record.satpoint.startsWith(`${outpoint}:`) ? record.sat : null;
}

/**
 * The sat all the cats sit on, when each one's sat on the output is known
 * and they share it; null otherwise (no cats, a cat without a known sat,
 * cats on different sats). Each cat carries its own `sat` beside it.
 */
export function sharedCatSat(cats: ReadonlyArray<{ sat: number | null }>): number | null {
  const first = cats[0]?.sat ?? null;
  return first !== null && cats.every((c) => c.sat === first) ? first : null;
}
