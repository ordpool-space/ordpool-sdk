/**
 * Every string a funding coin card shows, so the sites and the wallet render
 * the same card and never type its text themselves (HQ FORM-CONCEPT.md, "One
 * family, one kit"). Pure and framework-free: a page renders these strings
 * verbatim and owns only the layout and the radio.
 */

import { joinTold, moreRareSatsThan, tell, toldOf, type AssetLink, type NamedAsset, type ToldSentence } from '../cat21-core/asset-names.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { namedAssetOf, namedRuneOf, runeLine } from '../cat21-core/named-asset.js';
import { carriesManyAssets, countRareSats, NAMED_ONE_BY_ONE_MAX, namesAssets } from '../cat21-core/ports.js';
import { PALINDROME_KINDS } from '../cat21-mint/sat-palindrome.js';
import type { CatOnOutpoint, UtxoAssetDetail } from '../cat21-core/ports.js';
import type { DroppedSelection } from '../cat21-core/select-funding.js';
import type { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { ordpoolFamilyMember } from '../family/ordpool-family.js';
import { formatCount, NBSP } from '../format/mempool-format.js';
import { shortenIdentifier, shortenOutpoint } from '../format/short-id.js';
import { roundFeeRate } from './fee-rate-display.js';
import { satsWithFiat, sentenceWithFiat, type FiatRate } from '../format/amount-sentence.js';
import { CandidateFeeRow, classifyCandidateFee, outpointKey } from './candidate-fees.js';
import { COST_LINE_LABELS } from './cost-line-labels.js';
import { COIN_DETAILS_DIFFER_CODE, expertRequiredCause, isRefusedForDetails, LANDING_CHECK_FAILED, recommendationLabel } from './funding-safety.js';
import type { FundingRecommendationStatus, LandingRefusal } from './funding-safety.js';

/**
 * The coin list's visible title.
 *
 * @deprecated Use `COST_LINE_LABELS.payFromHeading`, the same string.
 */
export const COIN_LIST_TITLE = COST_LINE_LABELS.payFromHeading;

/** The coin list's accessible group label (`aria-label` of the radiogroup). */
export const COIN_LIST_ARIA_LABEL = 'Funding coin';

/** Prefix of every reason a coin cannot be picked. Typographic apostrophe. */
export const COIN_CANNOT_BE_PICKED_PREFIX = 'Can’t be picked: ';

/** The reason on the card when building with the coin failed and nobody worded why; the error itself is the row's `unavailableReason`. */
export const COIN_BUILD_FAILED_REASON = 'the transaction cannot be built with this coin.';

export { shortenIdentifier, shortenOutpoint } from '../format/short-id.js';

/**
 * A fee rate as the cards name it: `5 sat/vB`, `0.5 sat/vB`, at most two
 * decimals (the min relay fee is 0.1 sat/vB, so a fraction is a real rate).
 */
export function formatFeeRateLabel(rate: number): string {
  return `${roundFeeRate(rate)}${NBSP}sat/vB`;
}

/** One line of what a coin carries. `href` null renders as plain text. */
export interface CoinCardContentLine {
  text: string;
  /** The full value behind a shortened `text`, for the `title` attribute. Null when `text` hides nothing. */
  title: string | null;
  href: string | null;
  /**
   * Present exactly on a line that names an asset, and absent on the others
   * ("Plain bitcoin", the could-not-check lines). `text` is `label`, a space
   * and `short` joined, or `label` alone when `short` is null, so a surface
   * can set the identifier in its own face without parsing `text`.
   */
  parts?: CoinAssetLineParts;
  /**
   * Set on a line that counts instead of naming ("1 000 inscriptions"): the
   * page shows the count and opens `items`, the full list, on demand.
   */
  collapsed?: true;
  /** With `collapsed`: one line per asset, as they read one by one. */
  items?: CoinCardContentLine[];
}

/** The kind, the words and the identifier of an asset line, as `CoinAssetPart` has them. */
export type CoinAssetLineParts = Pick<CoinAssetPart, 'kind' | 'label' | 'id' | 'short'>;

/** Every string of one coin card. */
export interface CoinCardView {
  /** `outpointKey` of the coin, for tracking and test ids. */
  outpoint: string;
  /** `"21 000 sats ($13.65)"`, or `"21 000 sats"` without a rate. */
  amountLabel: string;
  badge: 'Recommended' | 'Best fit' | 'Best fit, not picked' | null;
  /**
   * `"Fee 954 sats"`, or with the folded change named when the coin over-pays.
   * Null while no fee is known. Rendered as its own muted line.
   */
  feeLine: string | null;
  /** `"aaaaaaaa…aaaaaaaa:0"`, its own muted line under the fee. */
  outpointLine: string;
  /** The full `<txid>:<vout>`, for the outpoint line's `title`. */
  outpointTitle: string;
  /** "Plain bitcoin", one line per asset, or what is unknown about the coin. Empty while unscanned or scanning. */
  contentLines: CoinCardContentLine[];
  /** Why the radio is disabled, or null when the coin can be picked. */
  disabledReason: string | null;
  /**
   * `"Unconfirmed"`, `"Not scanned"`, `"Checking…"`, in that order, each only
   * when it applies. Separate entries: a page renders each as its own line or
   * with space between, never joined by a glyph.
   */
  statusNotes: string[];
  /** Whether this is the coin the action will spend (the checked radio). */
  picked: boolean;
  /**
   * The card's scan button: "Check" while unscanned, "Check again" after a failed scan. Null otherwise,
   * and null for a coin that cannot be picked (`disabledReason` set): a scan does not change that.
   */
  scanAction: { label: 'Check' | 'Check again' } | null;
}

/** A candidate as the card reads it: the annotated funding coin, plus its confirmation when the source knows it. */
export interface CoinCardCandidate {
  txid: string;
  vout: number;
  value: number;
  bucket: UtxoScanBucket;
  assets?: UtxoAssetDetail;
  landingRefusal?: LandingRefusal | null;
  /** Absent when the source does not say; the card then claims nothing about confirmation. */
  status?: { confirmed: boolean };
}

/** A bitcoin price for the coin card. */
export type CoinCardFiat = FiatRate;

export interface CoinCardOptions {
  /** The rate the coins are priced at, named in "too small at 5 sat/vB". Null names it generically. */
  feeRate: number | null;
  /** The flow's funding recommendation; decides the badge. */
  recommendation: { status: FundingRecommendationStatus; recommended: { txid: string; vout: number } | null } | null;
  /** `outpointKey` of the coin the action will spend (the snapshot's resolved funding coin), or null. */
  pickedOutpoint: string | null;
  /** This coin's row of the flow's `candidateFees`. Absent or null: no fee shown. */
  fee?: CandidateFeeRow | null;
  /**
   * The live price of one bitcoin in the currency the page shows, with that
   * currency (and optionally the locale) as `formatFiatAmount` takes them. With
   * it every amount on the card adds its value in that currency ("21 000 sats
   * ($9.80)", "Fee 2 345 sats (€0.97)"), the fee the same amount the page's
   * cost line shows for the same rate. Null while the page has no rate: sats
   * only. Required, so a page that has a rate cannot leave it out unnoticed.
   */
  fiat: CoinCardFiat | null;
  /** The etching txid of a rune when the page has resolved it, for the rune line's link. */
  runeEtchingTxid?: (runeName: string) => string | null;
  /**
   * Where an asset line links. Omitted: the mainnet family pages
   * ({@link defaultCoinLink}). A consumer on testnet or signet passes its own;
   * null means no link.
   */
  linkFor?: CoinLinkFor;
}

/**
 * What an asset line links to. `ref` is the inscription id, the cat number,
 * the sat number, or the rune name, by `kind`.
 */
export type CoinLinkKind = AssetLink['kind'];
export type CoinLinkFor = (kind: CoinLinkKind, ref: string) => string | null;

const ORDPOOL_URL = ordpoolFamilyMember('ordpool').url;
const CAT21_URL = ordpoolFamilyMember('cat21').url;

/**
 * The mainnet links: an inscription to the transaction that created it with
 * the id as the artifact to open, a cat to its cat21.space page, a sat to its
 * cat21.space sat page, a rune to its etching transaction when
 * `runeEtchingTxid` resolves it (null otherwise).
 */
export function defaultCoinLink(
  kind: CoinLinkKind,
  ref: string,
  runeEtchingTxid?: (runeName: string) => string | null,
): string | null {
  switch (kind) {
    case 'inscription':
      return `${ORDPOOL_URL}/tx/${ref.split('i')[0]}?artifact=${ref}`;
    case 'cat':
      return `${CAT21_URL}/cat/${ref}`;
    case 'sat':
      return `${CAT21_URL}/sat/${ref}`;
    case 'rune': {
      const etching = runeEtchingTxid?.(ref) ?? null;
      return etching ? `${ORDPOOL_URL}/tx/${etching}?artifact=${encodeURIComponent(ref)}` : null;
    }
  }
}

/** What an asset line names: an ord inscription, a rune, cats, a rare sat. */
export type CoinAssetKind = 'inscription' | 'rune' | 'cat' | 'rare-sat';

/**
 * One asset line in parts, so a surface can set the identifier apart from the
 * words around it (FORM-CONCEPT: identifiers in monospace, labels in the text
 * face). `coinAssetLines` joins the same parts into `text`.
 */
export interface CoinAssetPart {
  /**
   * What the line names, so a surface tells the lines apart without reading
   * the words: a cat's line and a rare sat's line both link a sat page.
   */
  kind: CoinAssetKind;
  /** The words: "Inscription"; the whole line when it carries no identifier ("Cat #7", a rune, a rare sat). */
  label: string;
  /** The full inscription id the line shortens, or null for a line without one. A cat line never carries one. */
  id: string | null;
  /** `id` as the line shows it (`shortenIdentifier`), or null with `id`. */
  short: string | null;
  href: string | null;
  /** As `CoinCardContentLine.title`. */
  title: string | null;
  /** Set on a counted part: every asset it stands for, in coin order. */
  items?: CoinAssetPart[];
}

function idPart(label: string, id: string, href: string | null): CoinAssetPart {
  return { kind: 'inscription', label, id, short: shortenIdentifier(id), href, title: id };
}

/** "Cat #7", linked to its cat21.space page. */
function numberedCatPart(number: number, link: CoinLinkFor): CoinAssetPart {
  return { kind: 'cat', label: `Cat${NBSP}#${number}`, id: null, short: null, href: link('cat', String(number)), title: null };
}

/**
 * The cats whose number the lookup did not give, as one line: their count,
 * linked to the sat they all sit on (`catSat`, from their records), where
 * cat21.space names every cat on it. Plain text when the sat is not known.
 */
function unnumberedCatsPart(count: number, catSat: number | null, link: CoinLinkFor): CoinAssetPart {
  const label = count === 1 ? 'A cat, number unknown' : `${formatCount(count)}${NBSP}cats, numbers unknown`;
  return {
    kind: 'cat',
    label,
    id: null,
    short: null,
    href: catSat !== null ? link('sat', String(catSat)) : null,
    title: catSat !== null ? `${label}, on sat${NBSP}${catSat}` : null,
  };
}

/** One cat without a number in a counted list; the title tells it from the next one by its id. */
function unnumberedCatPart(cat: CatOnOutpoint, catSat: number | null, link: CoinLinkFor): CoinAssetPart {
  const sat = cat.sat ?? catSat;
  return { ...unnumberedCatsPart(1, sat, link), title: `The cat minted in ${cat.catId}` };
}

/**
 * The asset lines of {@link coinAssetLines} in parts, same order and links:
 * inscriptions, runes, cats, then the rare sats. More than
 * `NAMED_ONE_BY_ONE_MAX` of one kind are one part with their count, the full
 * list in its `items`.
 */
export function coinAssetParts(
  assets: UtxoAssetDetail,
  options: Pick<CoinCardOptions, 'runeEtchingTxid' | 'linkFor'> = {},
): CoinAssetPart[] {
  const link: CoinLinkFor = options.linkFor
    ?? ((kind, ref) => defaultCoinLink(kind, ref, options.runeEtchingTxid));
  const inscriptions = assets.inscriptionIds.map((id) => idPart('Inscription', id, link('inscription', id)));
  const runes: CoinAssetPart[] = [];
  for (const name of assets.runeNames) {
    const text = runeLine(name, assets.runeBalances);
    runes.push({ kind: 'rune', label: text, id: null, short: null, href: link('rune', name), title: text });
  }
  const cats: CatOnOutpoint[] = assets.cats.length > 0 ? assets.cats : assets.catIds.map((catId) => ({ catId, number: null, sat: null }));
  const catParts: CoinAssetPart[] = [];
  for (const cat of cats) if (cat.number !== null) catParts.push(numberedCatPart(cat.number, link));
  const unnumbered = cats.filter((cat) => cat.number === null);
  // Named one by one, the cats without a number share a line; behind a count each has its own.
  if (cats.length > NAMED_ONE_BY_ONE_MAX) catParts.push(...unnumbered.map((cat) => unnumberedCatPart(cat, assets.catSat, link)));
  else if (unnumbered.length > 0) catParts.push(unnumberedCatsPart(unnumbered.length, assets.catSat, link));
  // Every rare sat on the coin. A detail from a port that fills only the
  // headline `rareSat` still names that one.
  const rareSats = assets.rareSats.length > 0
    ? assets.rareSats.map((r) => ({ sat: r.sat, block: r.block, kind: r.kind as string }))
    : assets.rareSat ? [{ sat: assets.rareSat.sat, block: assets.rareSat.block, kind: assets.rareSat.rarity }] : [];
  return [
    ...countedAbove(inscriptions, inscriptions.length, 'inscription', 'inscriptions'),
    ...countedAbove(runes, runes.length, 'rune', 'runes'),
    ...countedAbove(catParts, cats.length, 'cat', 'cats'),
    ...rareSatParts(rareSats, countRareSats(assets), assets.moreRareSats, link),
  ];
}

/** One part per way a sat is rare; behind a count one part per sat, so the list is as long as the count. */
function rareSatParts(rareSats: RareSatEntry[], count: number, more: boolean, link: CoinLinkFor): CoinAssetPart[] {
  const counted = more || count > NAMED_ONE_BY_ONE_MAX;
  const items = counted ? rareSatGroups(rareSats).map((group) => rareSatGroupPart(group, link)) : rareSats.map((r) => rareSatPart(r, link));
  return countedAbove(items, count, 'rare-sat', 'rare sats', more);
}

/**
 * The parts of one kind as they are, or as one counted part when there are
 * too many to read by name: "1 000 inscriptions", "More than 1 000 rare sats".
 */
function countedAbove(items: CoinAssetPart[], count: number, kind: CoinAssetPart['kind'], plural: string, more = false): CoinAssetPart[] {
  if (!more && count <= NAMED_ONE_BY_ONE_MAX) return items;
  const label = more ? keepNumbersOnOneLine(moreRareSatsThan(count).replace(/^./, (c) => c.toUpperCase())) : `${formatCount(count)}${NBSP}${plural}`;
  return [{ kind, label, id: null, short: null, href: null, title: null, items }];
}

/**
 * One rare sat, linked to its sat page. A block start reads "Uncommon sat
 * from block 73"; a rare palindrome reads "Rare sat: 3D palindrome
 * 1234554321", the form named as in `PALINDROME_KINDS`.
 */
/**
 * A rare sat as a sentence names it after "on": "the uncommon sat from block
 * 9", "the rare sat 1234321 (3D palindrome)". The same sat as the notice's
 * line, so one asset is never named two ways.
 */
export function rareSatInSentence(r: { sat: string; block: number; kind: string }): string {
  return rareSatGroupInSentence([r]);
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

type RareSatEntry = { sat: string; block: number; kind: string };

/** The entries of each sat together, in the order the scan lists the sats. */
function rareSatGroups<T extends RareSatEntry>(entries: ReadonlyArray<T>): T[][] {
  const bySat = new Map<string, T[]>();
  for (const r of entries) bySat.set(r.sat, [...(bySat.get(r.sat) ?? []), r]);
  return [...bySat.values()];
}

/** One rare sat with every way it is rare, as a sentence names it. */
function rareSatGroupPart(group: RareSatEntry[], link: CoinLinkFor): CoinAssetPart {
  const part = rareSatPart(group[0], link);
  if (group.length === 1) return part;
  return { ...part, label: capitalised(rareSatGroupInSentence(group).replace(/^the /, '')), title: `Sat${NBSP}${group[0].sat}${NBSP}from block${NBSP}${group[0].block}` };
}

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Every asset the scan names on the coin, one entry each, by its full name. */
function namedAssetsOf(assets: UtxoAssetDetail): Record<NamedAsset['kind'], NamedAsset[]> {
  const cats: CatOnOutpoint[] = assets.cats.length > 0 ? assets.cats : assets.catIds.map((catId) => ({ catId, number: null, sat: null }));
  const headline = assets.rareSat ? [{ sat: assets.rareSat.sat, block: assets.rareSat.block, kind: assets.rareSat.rarity as string }] : [];
  const rareSats: RareSatEntry[] = assets.rareSats.length > 0 ? assets.rareSats : headline;
  return {
    inscription: assets.inscriptionIds.map((inscriptionId) => namedAssetOf({ kind: 'inscription', inscriptionId })),
    rune: assets.runeNames.map((name) => namedRuneOf(name, assets.runeBalances)),
    cat: cats.map((cat) => namedAssetOf({ kind: 'cat', catId: cat.catId, number: cat.number, sat: cat.sat ?? assets.catSat })),
    'rare-sat': rareSatGroups(rareSats).map((group) => ({
      kind: 'rare-sat', id: group[0].sat, name: rareSatGroupInSentence(group), link: { kind: 'sat', ref: group[0].sat },
    })),
  };
}

/** The lines of {@link coinAssetLines} joined into a sentence, every counted line with its assets. */
export function tellCoinAssets(assets: UtxoAssetDetail, separator: string): ToldSentence {
  const named = namedAssetsOf(assets);
  return joinTold(coinAssetLines(assets).map((line) => ({
    text: line.text,
    counts: line.collapsed && line.parts
      ? [{ label: line.text, kind: line.parts.kind, items: named[line.parts.kind], complete: !(line.parts.kind === 'rare-sat' && assets.moreRareSats) }]
      : [],
  })), separator);
}

/**
 * The lines for the assets behind a count (`SentenceCount.items`), in the
 * form and with the links of the coin card, so a page opens every list the
 * same way.
 */
export function namedAssetLines(
  items: ReadonlyArray<NamedAsset>,
  options: Pick<CoinCardOptions, 'runeEtchingTxid' | 'linkFor'> = {},
): CoinCardContentLine[] {
  const link: CoinLinkFor = options.linkFor
    ?? ((kind, ref) => defaultCoinLink(kind, ref, options.runeEtchingTxid));
  return items.map((a) => {
    const href = a.link ? link(a.link.kind, a.link.ref) : null;
    if (a.kind === 'inscription') return lineOfPart(idPart('Inscription', a.id, href));
    const label = keepNumbersOnOneLine(a.kind === 'rare-sat' ? capitalised(a.name.replace(/^the /, '')) : capitalised(a.name));
    const title = a.kind === 'rare-sat' ? `Sat${NBSP}${a.id}` : a.kind === 'cat' && a.link?.kind !== 'cat' ? `The cat minted in ${a.id}` : null;
    return lineOfPart({ kind: a.kind, label, id: null, short: null, href, title });
  });
}

function rareSatPart(r: RareSatEntry, link: CoinLinkFor): CoinAssetPart {
  const form = PALINDROME_KINDS.find((k) => k.kind === r.kind);
  const kind = form ? form.label : r.kind.charAt(0).toUpperCase() + r.kind.slice(1);
  const label = form ? `Rare sat: ${form.label} ${r.sat}` : `${kind} sat from block${NBSP}${r.block}`;
  return {
    kind: 'rare-sat',
    label,
    id: null,
    short: null,
    href: link('sat', r.sat),
    title: `${kind} sat${NBSP}${r.sat}${NBSP}from block${NBSP}${r.block}`,
  };
}

/**
 * One line per named asset, in the order the notice names them: inscriptions,
 * runes, cats, then the rare sats. More than `NAMED_ONE_BY_ONE_MAX` of one
 * kind are one `collapsed` line with their count and the full list in `items`.
 * Each line carries its `parts`.
 */
export function coinAssetLines(
  assets: UtxoAssetDetail,
  options: Pick<CoinCardOptions, 'runeEtchingTxid' | 'linkFor'> = {},
): CoinCardContentLine[] {
  return coinAssetParts(assets, options).map(lineOfPart);
}

function lineOfPart(part: CoinAssetPart): CoinCardContentLine {
  return {
    text: part.short === null ? part.label : `${part.label} ${part.short}`,
    title: part.title,
    href: part.href,
    parts: { kind: part.kind, label: part.label, id: part.id, short: part.short },
    ...(part.items ? { collapsed: true as const, items: part.items.map(lineOfPart) } : {}),
  };
}

/** Under the assets a partial scan did name: the rest of the coin is unknown. */
export const INCOMPLETE_LINE: CoinCardContentLine = { text: 'Other content on this coin could not be checked', title: null, href: null };

/** The line of a coin whose assets the scan could not name. */
export const UNNAMED_LINE: CoinCardContentLine = { text: 'It carries assets that could not be named.', title: null, href: null };

/** The line of a coin whose scan has no answer. */
export const UNCHECKED_LINE: CoinCardContentLine = { text: 'What it carries could not be checked.', title: null, href: null };

function contentLinesOf(candidate: CoinCardCandidate, options: CoinCardOptions): CoinCardContentLine[] {
  // Why it cannot be picked is the whole story of such a coin.
  if (isRefusedForDetails(candidate)) return [];
  switch (candidate.bucket) {
    case 'clean':
      return [{ text: 'Plain bitcoin', title: null, href: null }];
    case 'assets':
      // A coin whose scan cannot name its assets stays pickable: the person
      // may still override deliberately (`describeFundingPick` honours it),
      // and that is the only way out of an `expert-required` stop.
      if (candidate.assets?.incomplete) return [...coinAssetLines(candidate.assets, options), INCOMPLETE_LINE];
      return candidate.assets && namesAssets(candidate.assets)
        ? coinAssetLines(candidate.assets, options)
        : [UNNAMED_LINE];
    case 'failed':
      return [UNCHECKED_LINE];
    case 'unscanned':
    case 'scanning':
      return [];
  }
}

/**
 * The recommended coin's label (`recommendationLabel`), also while the person
 * has picked another one: "Recommended" for a clean coin, "Best fit" for one
 * with assets behind a notice. On `expert-required` it reads "Best fit, not
 * picked", a hint for the deliberate choice that goes away once a coin is
 * picked: the choice it pointed at has been made. A coin with many assets, or
 * one the landing check refuses outright, never carries a label.
 */
function badgeOf(key: string, assets: UtxoAssetDetail | undefined, options: CoinCardOptions): CoinCardView['badge'] {
  const rec = options.recommendation;
  if (!rec?.recommended || outpointKey(rec.recommended) !== key) return null;
  if (carriesManyAssets(assets)) return null;
  const label = recommendationLabel(rec);
  if (label !== null && rec.status === 'expert-required') return options.pickedOutpoint === null ? 'Best fit, not picked' : null;
  return label;
}

/**
 * The card for one funding coin. A coin that cannot fund the action at this
 * rate is the only one that cannot be picked; a coin with unknown or unnamed
 * content is picked only deliberately, and its content line says why.
 */
export function coinCardView(candidate: CoinCardCandidate, options: CoinCardOptions): CoinCardView {
  const key = outpointKey(candidate);
  const outpointLine = shortenOutpoint(key);
  const fee = options.fee ?? null;
  const feeState = fee ? classifyCandidateFee(fee) : null;

  let feeLine: string | null = null;
  if (fee && fee.finalFeeSats != null) {
    const amount = `Fee${NBSP}${satsWithFiat(fee.finalFeeSats, options.fiat)}`;
    feeLine = feeState === 'overpay'
      ? `${amount}, including${NBSP}${satsWithFiat(fee.absorbedSubDustSats ?? 0, options.fiat)} of change too small to send back`
      : amount;
  }

  let disabledReason: string | null = null;
  if (feeState === 'unavailable') {
    const unworded = fee?.unavailableReason == null ? null : COIN_BUILD_FAILED_REASON;
    const builderReason = fee?.unavailableReasonParts ? sentenceWithFiat(fee.unavailableReasonParts, options.fiat) : unworded;
    const rate = options.feeRate === null ? 'this fee rate' : formatFeeRateLabel(options.feeRate);
    disabledReason = COIN_CANNOT_BE_PICKED_PREFIX + (builderReason ?? `too small at${NBSP}${rate}.`);
  }

  const statusNotes: string[] = [];
  if (candidate.status?.confirmed === false) statusNotes.push('Unconfirmed');
  if (candidate.bucket === 'unscanned') statusNotes.push('Not scanned');
  if (candidate.bucket === 'scanning') statusNotes.push('Checking…');

  return {
    outpoint: key,
    amountLabel: satsWithFiat(candidate.value, options.fiat),
    badge: badgeOf(key, candidate.assets, options),
    feeLine,
    outpointLine,
    outpointTitle: key,
    contentLines: contentLinesOf(candidate, options),
    disabledReason,
    statusNotes,
    picked: options.pickedOutpoint === key,
    scanAction: disabledReason !== null ? null
      : candidate.bucket === 'unscanned' ? { label: 'Check' }
      : candidate.bucket === 'failed' ? { label: 'Check again' } : null,
  };
}

/** What the line above the coin list reads: the recommendation, with every coin the landing check has answered for. */
export interface ExpertRequiredList {
  status: FundingRecommendationStatus;
  recommended: ExpertListCoin | null;
  candidates: ReadonlyArray<ExpertListCoin>;
}
type ExpertListCoin = { bucket: UtxoScanBucket; assets?: UtxoAssetDetail; landingRefusal?: LandingRefusal | null };

/**
 * Whether a pick from the list leads anywhere. The recommendation points at a
 * coin the landing check refuses outright only when every covering coin was
 * read and needs a checkbox or is refused; then one that needs a checkbox is
 * the way on.
 */
function anyPickLeadsOn(rec: ExpertRequiredList): boolean {
  return rec.recommended?.landingRefusal?.kind !== 'hard' || rec.candidates.some((c) => c.landingRefusal?.kind === 'confirm');
}

/**
 * The line above the opened coin list when no coin is spent without the
 * person's pick: how to go on. What the coin carries is said by the notice
 * box ({@link fundingNoticeView}) and the cards. With every covering coin
 * refused outright it gives the reason and never says to pick one. Null in
 * every other state: nothing else opens the list this way. `counts` are the
 * assets behind a count in the reason.
 */
export function expertRequiredListDetails(rec: ExpertRequiredList | null): ToldSentence | null {
  if (rec?.status !== 'expert-required') return null;
  const cause = expertRequiredCause(rec);
  if (cause === null) return null;
  const leadsOn = anyPickLeadsOn(rec);
  const refusal = leadsOn ? null : rec.recommended?.landingRefusal ?? null;
  if ((cause === 'unknown-content' && refusal?.code !== COIN_DETAILS_DIFFER_CODE) || refusal?.code === LANDING_CHECK_FAILED) {
    return toldOf(leadsOn
      ? 'What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.'
      : 'What these coins carry could not be checked. Check again, or send plain bitcoin to your payment address.');
  }
  if (refusal) return tell`${{ text: refusal.userMessage, counts: refusal.userMessageCounts }} Send plain bitcoin to your payment address.`;
  return toldOf('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
}

/** The text of {@link expertRequiredListDetails}. */
export function expertRequiredListLine(rec: ExpertRequiredList | null): string | null {
  return expertRequiredListDetails(rec)?.text ?? null;
}

/**
 * The line above the coin list when the person's pick was set aside, or null
 * when it was not. A pick set aside for its changed contents may come back as
 * the recommendation, so that sentence never says the coin was replaced.
 */
export function droppedPickLine(dropped: Pick<DroppedSelection, 'reason'> | null): string | null {
  switch (dropped?.reason) {
    case 'gone':
      return 'The coin you picked is no longer in the wallet, so it was replaced.';
    case 'below-requirement':
      return 'The coin you picked no longer covers this action at this fee rate, so it was replaced.';
    case 'contents-changed':
      return 'What the coin you picked carries has changed since you picked it, so your pick was set aside. Pick it again to pay with it as it is now.';
    case 'scan-failed':
      return 'The coin you picked could not be checked just now, so your pick was set aside. Pick it again in a moment.';
    case 'not-scanned':
      return 'What the coin you picked holds has not been checked yet, so it was replaced.';
    default:
      return null;
  }
}
