/**
 * How one cat, inscription, rune or rare sat is named, in a list and in a sentence.
 * Apart from the coin read, so the funding cards name assets without loading
 * it.
 */
import { formatRunePile, type RuneBalance } from '../cat21-mint/rune-amount.js';
import { PALINDROME_KINDS } from '../cat21-mint/sat-palindrome.js';
import { NBSP } from '../format/mempool-format.js';
import { shortenIdentifier } from '../format/short-id.js';
import type { AssetMention, NamedAsset } from './asset-names.js';

/** "Rune UNCOMMON•GOODS 1 ⧉", with "(amount unknown)" when ord gave no readable amount: on the coin card and in every sentence. */
export function runeLine(name: string, balances: Record<string, RuneBalance> | null): string {
  const balance = balances?.[name];
  return `Rune ${name} ${balance ? formatRunePile(balance) : '(amount unknown)'}`;
}

/** What naming an asset needs of it: a scan knows this much, the coin read adds where it sits. */
export type UnplacedAsset =
  | { kind: 'inscription'; inscriptionId: string }
  | { kind: 'cat'; catId: string; number: number | null; sat: number | string | null };

/**
 * How a line names one asset: "Cat #12", a cat without a number by the sat it
 * sits on ("a cat on sat 1234"), "inscription <id>". A cat is never named by
 * an inscription id.
 */
export function catUtxoAssetLabel(a: UnplacedAsset): string {
  if (a.kind === 'inscription') return `inscription ${a.inscriptionId}`;
  if (a.number !== null) return `Cat #${a.number}`;
  return a.sat !== null ? `a cat on sat ${a.sat}` : 'a cat whose number is not known';
}

/** The asset with its full name, its id and its page: a cat without a number is shown on the page of its sat. */
export function namedAssetOf(a: UnplacedAsset): NamedAsset & { kind: 'cat' | 'inscription' } {
  const label = catUtxoAssetLabel(a);
  const name = label.charAt(0).toUpperCase() + label.slice(1);
  if (a.kind === 'inscription') return { kind: 'inscription', id: a.inscriptionId, name, link: { kind: 'inscription', ref: a.inscriptionId } };
  if (a.number !== null) return { kind: 'cat', id: a.catId, name, link: { kind: 'cat', ref: String(a.number) } };
  return { kind: 'cat', id: a.catId, name, link: a.sat !== null ? { kind: 'sat', ref: String(a.sat) } : null };
}

/** A rune on the coin with its amount (`runeLine`). */
export function namedRuneOf(name: string, balances: Record<string, RuneBalance> | null): NamedAsset {
  return { kind: 'rune', id: name, name: runeLine(name, balances), link: { kind: 'rune', ref: name } };
}

/**
 * An asset as a sentence a person reads names it: a cat by its number
 * (`catUtxoAssetLabel`), an inscription by the short form of its id, as the
 * funding notice shows it. Log lines and ord's own wording keep full ids.
 */
export function mentionOf(a: UnplacedAsset): AssetMention {
  return { name: a.kind === 'inscription' ? `Inscription ${shortenIdentifier(a.inscriptionId)}` : catUtxoAssetLabel(a), asset: namedAssetOf(a) };
}

/** What naming a rare sat needs of the scan's entry. */
export type RareSatEntry = { sat: string; block: number; kind: string };

/** The entries of each sat together, in the order the scan lists the sats. */
export function rareSatGroups<T extends RareSatEntry>(entries: ReadonlyArray<T>): T[][] {
  const bySat = new Map<string, T[]>();
  for (const r of entries) bySat.set(r.sat, [...(bySat.get(r.sat) ?? []), r]);
  return [...bySat.values()];
}

/**
 * One sat that is rare in several ways, named once with every kind, in the
 * order the scan lists them: "the rare sat 5000110005 (Paliblock palindrome,
 * 3D palindrome)", or with a block rarity "the uncommon sat from block 1,
 * also a 2D palindrome" ("..., also a 2D palindrome and a Paliblock
 * palindrome"). `entries` are the scan's entries for that one sat.
 */
export function rareSatGroupInSentence(entries: ReadonlyArray<{ sat: string; block: number; kind: string }>): string {
  const palindromes = entries.flatMap((r) => PALINDROME_KINDS.filter((k) => k.kind === r.kind).map((k) => k.label));
  const block = entries.find((r) => !PALINDROME_KINDS.some((k) => k.kind === r.kind));
  if (block) {
    return `the ${block.kind} sat from block${NBSP}${block.block}${palindromes.length > 0 ? `, also a ${palindromes.join(' and a ')}` : ''}`;
  }
  return `the rare sat ${entries[0].sat} (${palindromes.join(', ')})`;
}

/** A rare sat with its page, named by every way it is rare: `entries` are the scan's entries for that one sat. */
export function namedRareSatOf(entries: ReadonlyArray<RareSatEntry>): NamedAsset & { kind: 'rare-sat' } {
  return { kind: 'rare-sat', id: entries[0].sat, name: rareSatGroupInSentence(entries), link: { kind: 'sat', ref: entries[0].sat } };
}
