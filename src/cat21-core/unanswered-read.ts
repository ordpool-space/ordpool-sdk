/** What tells a coin nobody could read just now from one about which something is known (`AssetConsentRequest.unchecked.unanswered`). */
import type { CatUtxoContent, CatUtxoRefusal, CatUtxoUnknownCause } from './cat-utxo-content.js';

/** Whether reading again later may answer: no answer, a status other than 2xx, or an index that is behind. */
export const isWithoutAnswer = (cause: CatUtxoUnknownCause | null): boolean =>
  cause?.kind === 'read-failed' || cause?.kind === 'http-status' || cause?.kind === 'not-indexed';

/** Whether a read says nothing about the coin: it is not indexed, and neither index lists anything on it. */
export const saysNothing = (content: CatUtxoContent): boolean => 
  !content.indexed && content.assets.length === 0 && content.runeNames.length === 0 && content.rareSats.length === 0 && !content.moreRareSats;

/** The errors of reads that broke off after an index had already listed something on the coin. */
const brokeOffLater = new WeakSet<object>();

/** Marks the error of a read that broke off after something was found on the coin. Returns it, to be thrown. */
export function afterSomethingFound(err: unknown): unknown {
  if (typeof err === 'object' && err !== null) brokeOffLater.add(err);
  return err;
}

/** Whether the read had already found something on the coin when it broke off with this error. */
export const hadFoundSomething = (err: unknown): boolean => typeof err === 'object' && err !== null && brokeOffLater.has(err);

/**
 * What was read of a coin before the read failed, kept beside the error that
 * is thrown. By coin as well: several reads can end with the same error, an
 * abort signal's reason for one.
 */
export class PartReads<T> {
  private readonly byError = new WeakMap<object, Map<string, T>>();

  /** Keeps `part` for the read of `outpoint` that fails with `err`. Returns `err`, to be thrown. */
  keep(err: unknown, outpoint: string, part: T): unknown {
    if (typeof err !== 'object' || err === null) return err;
    const parts = this.byError.get(err) ?? new Map<string, T>();
    this.byError.set(err, parts.set(outpoint, part));
    return err;
  }

  /** What was read of `outpoint` before `err`; null when nothing was. */
  of(err: unknown, outpoint: string): T | null {
    return typeof err === 'object' && err !== null ? this.byError.get(err)?.get(outpoint) ?? null : null;
  }
}

/** The content of a coin whose read failed after something was found on it: `indexed` is false, so it never counts as all there is. */
export const partContents = new PartReads<CatUtxoContent>();

/** Whether all that is known of the refused coin is that reading it had no usable answer. */
export const isUnanswered = ({ unknownCause, content }: CatUtxoRefusal): boolean =>
  isWithoutAnswer(unknownCause) && !(unknownCause && 'foundSomething' in unknownCause) && (content === null || saysNothing(content));
