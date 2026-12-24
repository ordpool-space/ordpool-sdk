/**
 * How one cat, inscription or rune is named, in a list and in a sentence.
 * Apart from the coin read, so the funding cards name assets without loading
 * it.
 */
import { formatRunePile, type RuneBalance } from '../cat21-mint/rune-amount.js';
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
