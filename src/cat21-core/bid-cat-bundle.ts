import type { CatUtxoContent } from './cat-utxo-content.js';
import { normalizeInscriptionId } from './inscription-id.js';

/**
 * Why a bid's cat bundle cannot be built from what was read on the coin.
 * Each one is a refusal: a bundle built anyway would not match what
 * cat21-ord reports for the coin, and the marketplace backend refuses such
 * a bid as `cats-bundle-drift`.
 */
export type BidCatBundleRefusalReason =
  /** One of the two indexes has not indexed the coin (`CatUtxoContent.indexed` false). */
  | 'content-unknown'
  /** The coin carries no cat. */
  | 'no-cats'
  /** The headline cat is not among the cats on the coin, or its id is not an inscription id. */
  | 'headline-cat-not-on-coin'
  /** A cat on the coin came back without its number, so the bundle cannot name it. */
  | 'cat-number-unknown';

export type BidCatBundle =
  | {
      ok: true;
      /** Every cat number on the coin, ascending, each once: the `cats` a bid carries. */
      cats: number[];
      /** The headline cat's number, a member of `cats`. */
      headlineCatNumber: number;
    }
  | {
      ok: false;
      reason: BidCatBundleRefusalReason;
      /** The cat ids the reason is about: the headline on `headline-cat-not-on-coin`, the cats without a number on `cat-number-unknown`; empty otherwise. */
      catIds: string[];
    };

/**
 * The cat bundle a bid on a coin carries, from the coin's content
 * (`inspectCatUtxoViaOrd`): every cat number on it, ascending and each once,
 * and the headline cat's number. The marketplace backend compares `cats`
 * with cat21-ord's `/output` cats as a set of the same length and requires
 * the headline among them; this builds exactly that set. ord inscriptions
 * stay out: the bundle names cats only.
 */
export function bidCatBundle(content: CatUtxoContent, headlineCatId: string): BidCatBundle {
  if (!content.indexed) return { ok: false, reason: 'content-unknown', catIds: [] };
  const cats = new Map<string, number | null>();
  for (const asset of content.assets) {
    if (asset.kind === 'cat') cats.set(normalizeInscriptionId(asset.id), asset.number);
  }
  if (cats.size === 0) return { ok: false, reason: 'no-cats', catIds: [] };
  const headline = headlineIdOf(headlineCatId);
  if (headline === null || !cats.has(headline)) return { ok: false, reason: 'headline-cat-not-on-coin', catIds: [headlineCatId] };
  const numbered = new Map<string, number>();
  const unnumbered: string[] = [];
  for (const [id, number] of cats) {
    if (number === null) unnumbered.push(id);
    else numbered.set(id, number);
  }
  if (unnumbered.length > 0) return { ok: false, reason: 'cat-number-unknown', catIds: unnumbered };
  const headlineCatNumber = numbered.get(headline);
  // The headline is on the coin (checked above) and every cat on it is
  // numbered here, so the lookup always finds it; the check narrows the type.
  if (headlineCatNumber === undefined) throw new Error(`bidCatBundle: headline ${headline} is on the coin but has no number`);
  return {
    ok: true,
    cats: [...new Set(numbered.values())].sort((a, b) => a - b),
    headlineCatNumber,
  };
}

/** The headline id in ord's spelling; null when it is not an inscription id. */
function headlineIdOf(id: string): string | null {
  try {
    return normalizeInscriptionId(id);
  } catch {
    return null;
  }
}
