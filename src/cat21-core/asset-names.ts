/**
 * How a sentence lists assets: by name while a person can read them, as a
 * count with its list once there are too many. The count and the list come
 * from the same entries. Imports only the formatters, which import nothing, so
 * every subpath can load it.
 */

import { formatCount, keepNumbersOnOneLine } from '../format/mempool-format.js';
import { shortenIdentifier } from '../format/short-id.js';

/** Up to this many assets of one kind are named one by one; more are told as a count. */
export const NAMED_ONE_BY_ONE_MAX = 10;

export type AssetKind = 'inscription' | 'cat' | 'rune' | 'rare-sat';

const PLURAL: Record<AssetKind, string> = { inscription: 'inscriptions', cat: 'cats', rune: 'runes', 'rare-sat': 'rare sats' };

/** "1 000 inscriptions", "12 cats". */
export function assetCount(count: number, kind: AssetKind): string {
  return `${formatCount(count)} ${PLURAL[kind]}`;
}

/**
 * Rare sats beyond the `listed` ones: "more than 1 000 rare sats", and just
 * "rare sats" when none is listed, so no sentence counts from zero.
 */
export function moreRareSatsThan(listed: number): string {
  if (listed === 0) return PLURAL['rare-sat'];
  return listed === 1 ? 'more than 1 rare sat' : `more than ${assetCount(listed, 'rare-sat')}`;
}

/** What a page links an asset to: the kind of page and what identifies it there. */
export interface AssetLink {
  kind: 'inscription' | 'cat' | 'sat' | 'rune';
  /** The inscription id, the cat number, the sat number, or the rune name, by `kind`. */
  ref: string;
}

/** One asset, so a person can look it up: what it is, its full name, and where it is shown. */
export interface NamedAsset {
  kind: AssetKind;
  /** The inscription id, the cat id, the rune name, or the sat number: two assets never share one within a kind. */
  id: string;
  /** The full name: "Inscription <id>", "Cat #12", "Rune UNCOMMON•GOODS 1 ⧉". */
  name: string;
  /** Null when no page shows it (a cat with neither number nor sat known). */
  link: AssetLink | null;
}

/**
 * Words inside a sentence that say less than what they stand for, with the
 * assets behind them: a count, or one inscription by its shortened id.
 */
export interface SentenceCount {
  /** The words exactly as `text` holds them: "12 inscriptions", "more than 1 000 rare sats", "Inscription 6fb976ab…442799i0". */
  label: string;
  kind: AssetKind;
  /** Every asset counted, in the order of the coin read; the one asset, with its full id, behind a shortened name. */
  items: NamedAsset[];
  /** False when the coin carries more of the kind than `items` lists: `label` then says "more than". */
  complete: boolean;
}

/**
 * A sentence and its counts, in the order they appear in it. `counts` is
 * empty when everything is named in full. A page shows the list of every
 * count next to the sentence, so nobody confirms or reads about assets they
 * cannot look up, and a shortened id is never the only one shown.
 */
export interface ToldSentence {
  text: string;
  counts: SentenceCount[];
}

/** An asset as one sentence names it (`name`, often shortened), and the asset itself. */
export interface AssetMention {
  name: string;
  asset: NamedAsset;
}

/** A sentence from a template: text and told parts in order, with the counts of the parts. */
export function tell(strings: TemplateStringsArray, ...parts: ReadonlyArray<string | ToldSentence>): ToldSentence {
  return {
    text: strings.reduce((text, s, i) => {
      const part = parts[i - 1];
      return text + (typeof part === 'string' ? part : part.text) + s;
    }),
    counts: parts.flatMap((part) => (typeof part === 'string' ? [] : part.counts)),
  };
}

/**
 * The information lines, as every simulation and snapshot carries them: what the landing sat of a mint or an inscribe
 * already carries, and which rare sats of a cat's coin stay the wallet's own.
 */
export interface LandingInfoFields {
  /** The sentences, one line each. */
  landingInfo: string[];
  /**
   * The same sentences in the same order, each with the assets behind every
   * count in it. Where `counts` is not empty, a page shows each list next to
   * the line.
   */
  landingInfoDetails: ToldSentence[];
}

export function landingInfoFields(details: ToldSentence[]): LandingInfoFields {
  return { landingInfo: details.map((d) => d.text), landingInfoDetails: details };
}

/** A plain sentence as one that counts nothing; a told one as it is. */
export function toldOf(sentence: string | ToldSentence): ToldSentence {
  return typeof sentence === 'string' ? { text: sentence, counts: [] } : sentence;
}

/** The told parts joined by `separator`, the last two by `last`. */
export function joinTold(parts: ReadonlyArray<ToldSentence>, separator: string, last = separator): ToldSentence {
  return {
    text: parts.map((p, i) => (i === 0 ? '' : i === parts.length - 1 ? last : separator) + p.text).join(''),
    counts: parts.flatMap((p) => p.counts),
  };
}

/** The sentence with `format` applied to its text and to every label, so a label stays the words of the text. */
export function formatTold(told: ToldSentence, format: (text: string) => string): ToldSentence {
  return { text: format(told.text), counts: told.counts.map((c) => ({ ...c, label: format(c.label) })) };
}

/**
 * The sentence with every shortened name written in full, for a reader that
 * gets the text alone, without the lists beside it. Counts stay counts.
 */
export function inFull({ text, counts }: ToldSentence): string {
  let done = '';
  let rest = text;
  for (const { label, items, complete } of counts) {
    const at = rest.indexOf(label);
    const isName = complete && items.length === 1;
    done += rest.slice(0, at) + (isName ? keepNumbersOnOneLine(items[0].name) : label);
    rest = rest.slice(at + label.length);
  }
  return done + rest;
}

/** What `agentMessageOf` reads of an `AssetConsentRequest`. */
interface AgentRequest {
  statementDetails: ReadonlyArray<ToldSentence>;
  unchecked: { unanswered?: true } | null;
}

/**
 * What an agent is told for a refusal. An agent confirms nothing and sees no
 * checkbox, so a refusal that a confirmation lifts says who has to confirm,
 * with the statements, every id in full; every other one reads as `userMessage`.
 * Where every request is only about a coin nobody could read just now, the
 * same request can go through later, so the agent may try again before it
 * asks the person.
 * Every request is checked before anything is signed.
 */
export function agentMessageOf(refusal: {
  userMessage: string;
  /** Code 'asset-consent-stale': a confirmation was given, for something that has since changed. */
  stale: boolean;
  requests: ReadonlyArray<AgentRequest>;
}): string {
  if (refusal.requests.length === 0) return refusal.userMessage;
  const statements = refusal.requests.flatMap((r) => r.statementDetails.map(inFull)).join(' ');
  return refusal.stale
    ? `What was confirmed has changed since, so nothing was signed. The person who owns the wallet has to confirm again: ${statements}`
    : refusal.requests.every((r) => r.unchecked?.unanswered)
    ? `The contents of a coin could not be read just now, so nothing was signed. Try the same request again later. If the coin still cannot be read then, stop: only the person who owns the wallet can decide. What they would have to confirm: ${statements}`
    : `This needs a confirmation by the person who owns the wallet, so nothing was signed. Do not send this again on your own. What has to be confirmed: ${statements}`;
}

/** `items`, all of `kind`, as one count. Not `complete`: the coin carries more than these. */
export function countAssets(kind: AssetKind, items: NamedAsset[], complete = true): ToldSentence {
  const label = complete ? assetCount(items.length, kind) : moreRareSatsThan(items.length);
  return { text: label, counts: [{ label, kind, items, complete }] };
}

/** The mentions, with the full name where the short names of two different assets read the same. */
export function distinctMentions(mentions: ReadonlyArray<AssetMention>): AssetMention[] {
  const idsOf = new Map<string, Set<string>>();
  for (const { name, asset } of mentions) idsOf.set(name, (idsOf.get(name) ?? new Set()).add(asset.id));
  return mentions.map((m) => (m.asset.kind === 'inscription' && (idsOf.get(m.name)?.size ?? 0) > 1 ? { ...m, name: m.asset.name } : m));
}

/**
 * The names joined for a sentence, in the order given. A kind with more than
 * `NAMED_ONE_BY_ONE_MAX` entries is one count, where its first name would be;
 * an inscription named by a shortened id brings the full one along.
 */
export function joinAssetNames(mentions: ReadonlyArray<AssetMention>, separator = ' and ', last = separator): ToldSentence {
  const entries = distinctMentions(mentions);
  const byKind = new Map<AssetKind, NamedAsset[]>();
  for (const { asset } of entries) byKind.set(asset.kind, [...(byKind.get(asset.kind) ?? []), asset]);
  const told = new Set<AssetKind>();
  return joinTold(entries.flatMap(({ name, asset }) => {
    const items = byKind.get(asset.kind)!;
    if (items.length <= NAMED_ONE_BY_ONE_MAX) {
      const shortened = asset.kind === 'inscription' && !name.includes(asset.id);
      return [{ text: name, counts: shortened ? [{ label: name, kind: asset.kind, items: [asset], complete: true }] : [] }];
    }
    if (told.has(asset.kind)) return [];
    told.add(asset.kind);
    return [countAssets(asset.kind, items)];
  }), separator, last);
}

/**
 * How a sentence names an asset: an inscription by the short form of its id
 * (`joinAssetNames` brings the full one along), everything else by its full
 * name. That name also opens a line, so a cat without a number is written
 * "A cat whose number is not known" there; every other name is a proper one
 * and keeps its capital.
 */
export function nameInSentence({ kind, id, name }: Pick<NamedAsset, 'kind' | 'id' | 'name'>): string {
  if (kind === 'inscription') return `Inscription ${shortenIdentifier(id)}`;
  return kind === 'cat' && name.startsWith('A ') ? `a${name.slice(1)}` : name;
}

/** Every asset as a sentence names it. */
export function mentionsOf(assets: ReadonlyArray<NamedAsset>): AssetMention[] {
  return assets.map((asset) => ({ name: nameInSentence(asset), asset }));
}
