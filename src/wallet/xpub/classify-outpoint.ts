/**
 * Fetch-based classification of one outpoint's ordinals content. Fires the
 * two ord `/output` requests in parallel (the full ord for inscriptions +
 * runes + rare sats; cat21-ord for cats) and delegates the decision to
 * `classifyUtxoContent`, so the "is this UTXO spendable" logic is shared
 * byte-for-byte with the `UtxoContentScanner`.
 *
 * Building block for `makeWatchOnlyProbe`. Throws on any non-2xx from
 * either ord (the caller decides how to treat an unclassifiable outpoint;
 * `makeWatchOnlyProbe` excludes it from spendable funds, conservatively).
 */

import { catReads, coinChecks } from '../../cat21-core/slots.js';
import { OrdHttpStatusError } from '../../cat21-ord/ord-http-status-error.js';
import { type ReadLimit, withinReadLimit } from '../../cat21-core/request-limit.js';
import { CatOnOutpoint, UtxoAssetDetail, UtxoClassification } from '../../cat21-core/ports.js';
import { readRuneBalances } from '../../cat21-mint/rune-amount.js';
import type { ContentScanSetting } from '../../cat21-mint/content-scan-setting.js';
import { catSatIn, lookupCatRecord, sharedCatSat } from '../../cat21-ord/cat-number.js';
import { classifyUtxoContent, partialScan, scanOutcome, UtxoContentClassification } from '../../cat21-mint/utxo-content.classify.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
} from '../../cat21-mint/utxo-content.types.js';

export interface ClassifyOutpointOptions {
  /** Full ord (inscriptions + runes + rare sats), e.g. `https://ord.ordpool.space`. */
  ordApiUrl: string;
  /** cat21-ord (`--index-cat21`, cats), e.g. `https://ord.cat21.space`. */
  cat21OrdApiUrl: string;
  /** The network those ords index; on a test network, whether rare palindromes count. Required. */
  contentScan: ContentScanSetting;
  signal?: AbortSignal;
  /** The time limit of each single request (`READ_TIMEOUT_MS` when not given); a coin with many assets takes as many requests as it needs. */
  timeoutMs?: number;
  /**
   * Look up each cat's number on cat21-ord (`lookupCatNumber`, one request
   * per cat). On by default, because a notice names a cat by its number. A caller
   * that only needs `clean` (`makeWatchOnlyProbe`) passes false and `cats`
   * then carries every cat with `number: null`.
   */
  catNumbers?: boolean;
  /**
   * Called when the check has its place and its requests go out. A caller's
   * own time limit for a coin starts here, or it counts the waiting too.
   */
  onStart?: () => void;
}

export interface OutpointClassification extends UtxoContentClassification {
  outpoint: string;
  /**
   * The cats in `catIds` order with their cat numbers and sats; `number` and
   * `sat` are null when the lookup failed or was not asked for. Display only:
   * `clean` never depends on it.
   */
  cats: CatOnOutpoint[];
  /** The sat every cat sits on (`sharedCatSat`); null when not known or not shared. */
  catSat: number | null;
}

/** Reads what an outpoint carries. At most `COIN_CHECKS_AT_ONCE` of these run at once, whoever asks. */
export function classifyOutpoint(
  outpoint: string,
  options: ClassifyOutpointOptions,
): Promise<OutpointClassification> {
  return coinChecks.run(() => {
    options.onStart?.();
    return readOutpoint(outpoint, options);
  }, options.signal);
}

async function readOutpoint(outpoint: string, options: ClassifyOutpointOptions): Promise<OutpointClassification> {
  const [ord, cat21Ord] = await Promise.all([
    fetchOutput<OrdOutputResponse>(options.ordApiUrl, outpoint, options),
    fetchOutput<Cat21OrdOutputResponse>(options.cat21OrdApiUrl, outpoint, options),
  ]);
  const classification = await classifyUtxoContent(ord, cat21Ord, options.contentScan, options.signal);
  const lookUp = options.catNumbers ?? true;
  const cats = await Promise.all(classification.catIds.map(async (catId): Promise<CatOnOutpoint> => {
    const record = lookUp ? await catReads.run(() => lookupCatRecord(options.cat21OrdApiUrl, catId, options), options.signal) : null;
    return { catId, number: record?.number ?? null, sat: catSatIn(outpoint, record) };
  }));
  return { outpoint, ...classification, cats, catSat: sharedCatSat(cats) };
}

/**
 * The asset detail a `ContentScanPort` reports for a classified outpoint: what
 * a notice and a coin card name, rune balances included. Shared so a port
 * built on `classifyOutpoint` (the wallet's) carries the same detail as the
 * `UtxoContentScanner`.
 */
export function assetDetailOfClassification(c: OutpointClassification): UtxoAssetDetail {
  return {
    inscriptionIds: c.inscriptionIds,
    runeNames: c.runes ? Object.keys(c.runes) : [],
    catIds: c.catIds,
    cats: c.cats,
    catSat: c.catSat,
    rareSat: c.rareSat,
    rareSats: c.rareSats,
    moreRareSats: c.moreRareSats,
    incomplete: partialScan(c),
    runeBalances: readRuneBalances(c.runes),
  };
}

function fetchOutput<T>(baseUrl: string, outpoint: string, limit: ReadLimit): Promise<T> {
  const url = `${baseUrl.replace(/\/+$/, '')}/output/${outpoint}`;
  return withinReadLimit(limit, async (signal) => {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal });
    if (!response.ok) {
      throw new OrdHttpStatusError(`classifyOutpoint: ${url} returned ${response.status}`, response.status, url);
    }
    return (await response.json()) as T;
  });
}

/**
 * The `ContentScanPort` answer for a `classifyOutpoint` result, by the same
 * rule `UtxoContentScanner` applies (`scanOutcome`): a clean coin is
 * `{ verdict: 'clean' }`, a coin with something found is `has-assets` with
 * its named detail (`incomplete` when the rest was not checked), and a coin
 * with nothing found that is still not clean throws, because its content is
 * unknown and a port signals that by rejecting. A wallet's port is
 * `contentScanVerdictOf(await classifyOutpoint(outpoint, options))`.
 */
export function contentScanVerdictOf(c: OutpointClassification): UtxoClassification {
  const outcome = scanOutcome(c, c.outpoint);
  if (outcome.kind === 'clean') return { verdict: 'clean' };
  if (outcome.kind === 'unknown') throw new Error(`content of ${c.outpoint} is unknown: ${outcome.message}`);
  return { verdict: 'has-assets', assets: assetDetailOfClassification(c) };
}
