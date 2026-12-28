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
import { afterSomethingFound, PartReads } from '../../cat21-core/unanswered-read.js';
import { withinReadLimit } from '../../cat21-core/request-limit.js';
import { CatOnOutpoint, UtxoAssetDetail, UtxoClassification } from '../../cat21-core/ports.js';
import { esploraHistoryNode } from '../../history/esplora-history-node.js';
import { readRuneBalances } from '../../cat21-mint/rune-amount.js';
import type { ContentScanSetting } from '../../cat21-mint/content-scan-setting.js';
import { catSatIn, lookupCatRecord, sharedCatSat } from '../../cat21-ord/cat-number.js';
import type { ReadOptions } from '../../cat21-ord/cats-at-output.js';
import { classifyUtxoContent, foundOnCoin, partialScan, scanOutcome, UtxoContentClassification } from '../../cat21-mint/utxo-content.classify.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
} from '../../cat21-mint/utxo-content.types.js';

export interface ClassifyOutpointOptions extends ReadOptions {
  /** Full ord (inscriptions + runes + rare sats), e.g. `https://ord.ordpool.space`. */
  ordApiUrl: string;
  /** cat21-ord (`--index-cat21`, cats), e.g. `https://ord.cat21.space`. */
  cat21OrdApiUrl: string;
  /** The network those ords index; on a test network, whether rare palindromes count. Required. */
  contentScan: ContentScanSetting;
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

/** What one index lists on a coin while the other gave no usable answer. `indexed` is false: the missing answer is never "nothing there". */
export const partClassifications = new PartReads<UtxoContentClassification>();

async function readOutpoint(outpoint: string, options: ClassifyOutpointOptions): Promise<OutpointClassification> {
  const reads = [
    fetchOutput<OrdOutputResponse>(options.ordApiUrl, outpoint, options),
    fetchOutput<Cat21OrdOutputResponse>(options.cat21OrdApiUrl, outpoint, options),
  ] as const;
  const [ord, cat21Ord] = await Promise.all(reads).catch(async (err: unknown) => {
    // One failed: what the other lists is known all the same.
    const [fromOrd, fromCat21Ord] = await Promise.allSettled(reads);
    if (options.signal?.aborted || (fromOrd.status === 'rejected' && fromCat21Ord.status === 'rejected')) throw err;
    const part = await classifyUtxoContent(
      fromOrd.status === 'fulfilled' ? fromOrd.value ?? {} : { indexed: false },
      fromCat21Ord.status === 'fulfilled' ? fromCat21Ord.value ?? {} : { indexed: false },
      options.contentScan, options.signal,
    ).catch(() => null);
    // An answer the SDK does not accept is no empty one: it counts as something found, and names nothing.
    if (part === null) throw afterSomethingFound(err);
    if (part.spent || foundOnCoin(part)) partClassifications.keep(err, outpoint, part);
    throw foundOnCoin(part) ? afterSomethingFound(err) : err;
  });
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

function fetchOutput<T>(baseUrl: string, outpoint: string, options: ReadOptions): Promise<T> {
  const url = `${baseUrl.replace(/\/+$/, '')}/output/${outpoint}`;
  return withinReadLimit(options, async (signal) => {
    const response = await (options.fetch ?? fetch)(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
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

export interface ClassifyReplacedInputOptions extends ClassifyOutpointOptions {
  /** The Esplora server that says which transaction spends the coin. */
  esploraApiUrl: string;
  /** The pending transaction that is replaced: the only one that may spend the coin. */
  replacedTxid: string;
}

/**
 * The coin is no input of the pending transaction that was to be replaced,
 * with what the server said about it. An answer that could not be read is
 * another error, so "could not be checked" is told for that one alone.
 */
export class NotReplacedInputError extends Error {
  /** Survives a realm or serialisation boundary where `instanceof` does not. */
  readonly code = 'not-replaced-input';
  constructor(
    readonly outpoint: string,
    readonly replacedTxid: string,
    /** The transaction that spends the coin; null when nothing does. It is `replacedTxid` itself once that is in a block. */
    readonly spentBy: string | null,
    /** The block of `spentBy`; null while it is pending, and when nothing spends the coin. */
    readonly height: number | null,
  ) {
    const found = spentBy === null ? 'nothing spends it' : `${spentBy} spends it${height === null ? '' : ` in block ${height}`}`;
    super(`${outpoint} is no input of the pending ${replacedTxid}: ${found}`);
  }
}

/**
 * What sits on an input of a pending transaction that is about to be replaced,
 * as a `ContentScanPort` answers it. That transaction spends the coin already,
 * so `contentScanVerdictOf(classifyOutpoint(...))` never calls it clean. Here
 * the spend does not count, and the content is judged by the same rule.
 *
 * Rejects with `NotReplacedInputError` unless the server names exactly
 * `replacedTxid`, still in the mempool, as the spender: a coin that is unspent,
 * spent by another transaction or spent in a block is no input of a
 * replacement. Rejects with another error when an answer cannot be read, and
 * when the content is unknown.
 */
export async function classifyReplacedInput(outpoint: string, options: ClassifyReplacedInputOptions): Promise<UtxoClassification> {
  const { esploraApiUrl, replacedTxid, ...scan } = options;
  const node = esploraHistoryNode([esploraApiUrl], { fetchImpl: scan.fetch, timeoutMs: scan.timeoutMs });
  const spender = await node.spenderOf(outpoint);
  scan.signal?.throwIfAborted();
  const height = spender.by === null ? null : spender.height;
  if (spender.by !== replacedTxid || height !== null) throw new NotReplacedInputError(outpoint, replacedTxid, spender.by, height);
  const content = await classifyOutpoint(outpoint, scan);
  // What an index could not read is judged there, whatever `clean` says (`scanOutcome`).
  return contentScanVerdictOf({ ...content, spent: false, clean: !foundOnCoin(content) });
}
