/**
 * How a sentence lists assets: by name while a person can read them, as a
 * count once there are too many. No imports, so every subpath can load it.
 */

/** Up to this many assets of one kind are named one by one; more are told as a count. */
export const NAMED_ONE_BY_ONE_MAX = 10;

export type AssetKind = 'inscription' | 'cat' | 'rune' | 'rare-sat';

const PLURAL: Record<AssetKind, string> = { inscription: 'inscriptions', cat: 'cats', rune: 'runes', 'rare-sat': 'rare sats' };

/** "1,000 inscriptions", "12 cats". */
export function assetCount(count: number, kind: AssetKind): string {
  return `${count.toLocaleString('en-US')} ${PLURAL[kind]}`;
}

/**
 * Rare sats beyond the `listed` ones: "more than 1,000 rare sats", and just
 * "rare sats" when none is listed, so no sentence counts from zero.
 */
export function moreRareSatsThan(listed: number): string {
  if (listed === 0) return PLURAL['rare-sat'];
  return listed === 1 ? 'more than 1 rare sat' : `more than ${assetCount(listed, 'rare-sat')}`;
}

/**
 * The names joined for a sentence, in the order given. A kind with more than
 * `NAMED_ONE_BY_ONE_MAX` entries is one count, where its first name would be.
 */
export function joinAssetNames(entries: ReadonlyArray<{ kind: AssetKind; name: string }>, separator = ' and '): string {
  const counts = new Map<AssetKind, number>();
  for (const e of entries) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const told = new Set<AssetKind>();
  return entries.flatMap((e) => {
    const count = counts.get(e.kind)!;
    if (count <= NAMED_ONE_BY_ONE_MAX) return [e.name];
    if (told.has(e.kind)) return [];
    told.add(e.kind);
    return [assetCount(count, e.kind)];
  }).join(separator);
}
