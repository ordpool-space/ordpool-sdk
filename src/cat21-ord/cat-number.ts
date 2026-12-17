import { isCatId, type CatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';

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
  opts: { signal?: AbortSignal } = {},
): Promise<number | null> {
  if (!isCatId(catId)) return null;
  const key = cat21OrdKeyOfCat(catId);
  const url = `${cat21OrdApiUrl.replace(/\/+$/, '')}/inscription/${key}`;
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: opts.signal });
    if (!response.ok) return null;
    const body = (await response.json()) as { id?: unknown; number?: unknown };
    if (body.id !== key) return null;
    return typeof body.number === 'number' && Number.isSafeInteger(body.number) ? body.number : null;
  } catch {
    return null;
  }
}
