/**
 * Every string a funding coin card shows, so the sites and the wallet render
 * the same card and never type its text themselves (HQ FORM-CONCEPT.md, "One
 * family, one kit"). Pure and framework-free: a page renders these strings
 * verbatim and owns only the layout and the radio.
 */

import { namesAssets } from '../cat21-core/ports.js';
import type { CatOnOutpoint, UtxoAssetDetail } from '../cat21-core/ports.js';
import type { DroppedSelection } from '../cat21-core/select-funding.js';
import { formatRunePile } from '../cat21-mint/rune-amount.js';
import type { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { ordpoolFamilyMember } from '../family/ordpool-family.js';
import { formatSatAmount } from '../format/mempool-format.js';
import { CandidateFeeRow, classifyCandidateFee, outpointKey } from './candidate-fees.js';
import type { FundingRecommendationStatus } from './funding-safety.js';

/** The coin list's visible title. */
export const COIN_LIST_TITLE = 'Pay from';

/** The coin list's accessible group label (`aria-label` of the radiogroup). */
export const COIN_LIST_ARIA_LABEL = 'Funding coin';

/** Prefix of every reason a coin cannot be picked. Typographic apostrophe. */
export const COIN_CANNOT_BE_PICKED_PREFIX = 'Can’t be picked: ';

/**
 * Shorten an identifier to its first and last `keep` characters around a
 * single ellipsis character: `6fb976ab…442799i0`. A value no longer than the
 * two ends together is returned whole, since shortening it would hide nothing.
 */
export function shortenIdentifier(value: string, keep = 8): string {
  if (value.length <= keep * 2) return value;
  return `${value.slice(0, keep)}…${value.slice(-keep)}`;
}

/**
 * A fee rate as the cards name it: `5 sat/vB`, `0.5 sat/vB`, at most two
 * decimals (the min relay fee is 0.1 sat/vB, so a fraction is a real rate).
 */
export function formatFeeRateLabel(rate: number): string {
  return `${Number(rate.toFixed(2))} sat/vB`;
}

/** One line of what a coin carries. `href` null renders as plain text. */
export interface CoinCardContentLine {
  text: string;
  /** The full value behind a shortened `text`, for the `title` attribute. Null when `text` hides nothing. */
  title: string | null;
  href: string | null;
}

/** Every string of one coin card. */
export interface CoinCardView {
  /** `outpointKey` of the coin, for tracking and test ids. */
  outpoint: string;
  /** `"21 000 sat"`. */
  amountLabel: string;
  badge: 'Recommended' | 'Best fit, not picked' | null;
  /** `"Fee 954 sat · aaaaaaaa…aaaaaaaa:0"`; the outpoint alone while no fee is known. */
  metaLine: string;
  /** The full `<txid>:<vout>`, for the meta line's `title`. */
  outpointTitle: string;
  /** "Plain bitcoin", one line per asset, or what is unknown about the coin. Empty while unscanned or scanning. */
  contentLines: CoinCardContentLine[];
  /** Why the radio is disabled, or null when the coin can be picked. */
  disabledReason: string | null;
  /** `"Unconfirmed"`, `"Not scanned"`, `"Checking…"`, in that order, each only when it applies. */
  statusNotes: string[];
  /** Whether this is the coin the action will spend (the checked radio). */
  picked: boolean;
  /** The card's scan button: "Check" while unscanned, "Check again" after a failed scan. Null otherwise. */
  scanAction: { label: 'Check' | 'Check again' } | null;
}

/** A candidate as the card reads it: the annotated funding coin, plus its confirmation when the source knows it. */
export interface CoinCardCandidate {
  txid: string;
  vout: number;
  value: number;
  bucket: UtxoScanBucket;
  assets?: UtxoAssetDetail;
  /** Absent when the source does not say; the card then claims nothing about confirmation. */
  status?: { confirmed: boolean };
}

export interface CoinCardOptions {
  /** The rate the coins are priced at, named in "too small at 5 sat/vB". Null names it generically. */
  feeRate: number | null;
  /** The flow's funding recommendation; decides the badge. */
  recommendation: { status: FundingRecommendationStatus; recommended: { txid: string; vout: number } | null } | null;
  /** `outpointKey` of the coin the action will spend (the snapshot's resolved funding coin), or null. */
  pickedOutpoint: string | null;
  /** This coin's row of the flow's `candidateFees`. Absent or null: no fee shown. */
  fee?: CandidateFeeRow | null;
  /** Rune name to ord's balance object (`UtxoContent.runes`), so a rune line carries its amount. */
  runeBalances?: Readonly<Record<string, unknown>> | null;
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
export type CoinLinkKind = 'inscription' | 'cat' | 'sat' | 'rune';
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

/**
 * A rune balance as ord renders it (`formatRunePile`), or null when the value
 * is not a readable pile. ord serialises the amount as a JSON number; a string
 * or bigint is accepted too. A value that cannot be read leaves the line with
 * the bare name instead of failing the card.
 */
function runePileText(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const { amount, divisibility, symbol } = value as { amount?: unknown; divisibility?: unknown; symbol?: unknown };
  const units = typeof amount === 'number' && Number.isInteger(amount) && amount >= 0
    ? BigInt(amount)
    : typeof amount === 'string' || typeof amount === 'bigint' ? amount : null;
  if (units === null || typeof divisibility !== 'number') return null;
  const sym = typeof symbol === 'string' || symbol === null ? symbol : undefined;
  try {
    return formatRunePile({ amount: units, divisibility, symbol: sym });
  } catch {
    return null;
  }
}

function catLine(cat: CatOnOutpoint, catSat: number | null, link: CoinLinkFor): CoinCardContentLine {
  if (cat.number !== null) {
    return { text: `Cat #${cat.number}`, title: cat.id, href: link('cat', String(cat.number)) };
  }
  return {
    text: `Cat ${shortenIdentifier(cat.id)}`,
    title: cat.id,
    href: catSat !== null ? link('sat', String(catSat)) : link('inscription', cat.id),
  };
}

/** One line per named asset, in the order the notice names them: inscriptions, runes, cats, the rare sat. */
export function coinAssetLines(
  assets: UtxoAssetDetail,
  options: Pick<CoinCardOptions, 'runeBalances' | 'runeEtchingTxid' | 'linkFor'> = {},
): CoinCardContentLine[] {
  const link: CoinLinkFor = options.linkFor
    ?? ((kind, ref) => defaultCoinLink(kind, ref, options.runeEtchingTxid));
  const lines: CoinCardContentLine[] = assets.inscriptionIds.map((id) => ({
    text: `Inscription ${shortenIdentifier(id)}`,
    title: id,
    href: link('inscription', id),
  }));
  for (const name of assets.runeNames) {
    const pile = runePileText(options.runeBalances?.[name]);
    const text = pile === null ? `Rune ${name}` : `Rune ${name} ${pile}`;
    lines.push({
      text,
      title: text,
      href: link('rune', name),
    });
  }
  const cats = assets.cats.length > 0 ? assets.cats : assets.catIds.map((id) => ({ id, number: null }));
  for (const cat of cats) lines.push(catLine(cat, assets.catSat, link));
  if (assets.rareSat) {
    const { rarity, sat, block } = assets.rareSat;
    lines.push({
      text: `Rare sat · ${rarity} · block ${block}`,
      title: `${rarity} · sat ${sat} · block ${block}`,
      href: link('sat', sat),
    });
  }
  return lines;
}

function contentLinesOf(candidate: CoinCardCandidate, options: CoinCardOptions): CoinCardContentLine[] {
  switch (candidate.bucket) {
    case 'clean':
      return [{ text: 'Plain bitcoin', title: null, href: null }];
    case 'assets':
      // A coin whose scan cannot name its assets stays pickable: the person
      // may still override deliberately (`describeFundingPick` honours it),
      // and that is the only way out of an `expert-required` stop.
      return candidate.assets && namesAssets(candidate.assets)
        ? coinAssetLines(candidate.assets, options)
        : [{ text: 'It carries assets that could not be named.', title: null, href: null }];
    case 'failed':
      return [{ text: 'What it carries could not be checked.', title: null, href: null }];
    case 'unscanned':
    case 'scanning':
      return [];
  }
}

/**
 * "Recommended" marks the coin the SDK would spend, also while the person has
 * picked another one. "Best fit, not picked" is a hint for the deliberate
 * choice on `expert-required`, so it goes away once a coin is picked: the
 * choice it pointed at has been made.
 */
function badgeOf(key: string, options: CoinCardOptions): CoinCardView['badge'] {
  const rec = options.recommendation;
  if (!rec?.recommended || outpointKey(rec.recommended) !== key) return null;
  if (rec.status === 'auto' || rec.status === 'asset-notice') return 'Recommended';
  if (rec.status === 'expert-required' && options.pickedOutpoint === null) return 'Best fit, not picked';
  return null;
}

/**
 * The card for one funding coin. A coin that cannot fund the action at this
 * rate is the only one that cannot be picked; a coin with unknown or unnamed
 * content is picked only deliberately, and its content line says why.
 */
export function coinCardView(candidate: CoinCardCandidate, options: CoinCardOptions): CoinCardView {
  const key = outpointKey(candidate);
  const shortOutpoint = `${shortenIdentifier(candidate.txid)}:${candidate.vout}`;
  const fee = options.fee ?? null;
  const feeState = fee ? classifyCandidateFee(fee) : null;

  let metaLine = shortOutpoint;
  if (fee && fee.finalFeeSats != null) {
    const feeText = feeState === 'overpay'
      ? `Fee ${formatSatAmount(fee.finalFeeSats)}, including ${formatSatAmount(fee.absorbedSubDustSats ?? 0)} of change too small to send back`
      : `Fee ${formatSatAmount(fee.finalFeeSats)}`;
    metaLine = `${feeText} · ${shortOutpoint}`;
  }

  let disabledReason: string | null = null;
  if (feeState === 'unavailable') {
    const builderReason = fee?.unavailableReason ?? null;
    const rate = options.feeRate === null ? 'this fee rate' : formatFeeRateLabel(options.feeRate);
    disabledReason = COIN_CANNOT_BE_PICKED_PREFIX + (builderReason ?? `too small at ${rate}.`);
  }

  const statusNotes: string[] = [];
  if (candidate.status?.confirmed === false) statusNotes.push('Unconfirmed');
  if (candidate.bucket === 'unscanned') statusNotes.push('Not scanned');
  if (candidate.bucket === 'scanning') statusNotes.push('Checking…');

  return {
    outpoint: key,
    amountLabel: formatSatAmount(candidate.value),
    badge: badgeOf(key, options),
    metaLine,
    outpointTitle: key,
    contentLines: contentLinesOf(candidate, options),
    disabledReason,
    statusNotes,
    picked: options.pickedOutpoint === key,
    scanAction: candidate.bucket === 'unscanned'
      ? { label: 'Check' }
      : candidate.bucket === 'failed' ? { label: 'Check again' } : null,
  };
}

/** The line above the coin list when the person's pick was replaced, or null when it was not. */
export function droppedPickLine(dropped: Pick<DroppedSelection, 'reason'> | null): string | null {
  switch (dropped?.reason) {
    case 'gone':
      return 'The coin you picked is no longer in the wallet, so it was replaced.';
    case 'below-requirement':
      return 'The coin you picked no longer covers this action at this fee rate, so it was replaced.';
    case 'contents-changed':
      return 'The coin you picked now carries something it did not when you picked it, so it was replaced.';
    default:
      return null;
  }
}
