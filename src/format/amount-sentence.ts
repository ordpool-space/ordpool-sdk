import { formatFiatAmount, formatInSats, formatSatAmount, keepNumbersOnOneLine, NBSP, type FiatDisplayOptions } from './mempool-format.js';

/** A bitcoin price: `rate` is one BTC in `currency`. */
export interface FiatRate extends FiatDisplayOptions {
  rate: number;
}

/** A piece of a sentence: its words, or an amount a page shows with its value in the visitor's currency. */
export type SentencePart = string | { readonly sats: number };

/** A sentence from a template: its amounts, and the words between them each as one part. */
export function amountSentence(strings: TemplateStringsArray, ...values: ReadonlyArray<string | { sats: number }>): SentencePart[] {
  const parts: SentencePart[] = [];
  let words = strings[0];
  values.forEach((value, i) => {
    if (typeof value === 'string') words += value + strings[i + 1];
    else {
      parts.push(words, value);
      words = strings[i + 1];
    }
  });
  return [...parts, words].filter((part) => part !== '');
}

/** The parts with their numbers kept on one line, as `keepNumbersOnOneLine` does for a finished sentence. */
export function partsOnOneLine(parts: ReadonlyArray<SentencePart>): SentencePart[] {
  return parts.map((part, i) => {
    if (typeof part !== 'string') return part;
    // An amount begins with a digit, so the space before it is one next to a digit.
    return typeof parts[i + 1] === 'object' ? keepNumbersOnOneLine(`${part}0`).slice(0, -1) : keepNumbersOnOneLine(part);
  });
}

/**
 * "21 000 sats ($13.65)", or "21 000 sats" without a rate; in bitcoin from
 * `SHOWN_IN_BITCOIN_FROM_SATS` on (`formatSatAmount`). Joined by no-break
 * spaces throughout, so a line never breaks inside an amount.
 */
export function satsWithFiat(sats: number, fiat: FiatRate | null): string {
  const value = fiat === null ? null : formatFiatAmount(sats, fiat.rate, fiat);
  return `${formatSatAmount(sats)}${value === null ? '' : `${NBSP}(${value})`}`;
}

/**
 * A sentence of the SDK with every amount of money in it valued at `fiat`.
 * With null it is the finished sentence (`userMessage`), character for
 * character. A page calls it when it renders, so a new rate reaches a sentence
 * that is already on the page; the rate decides nothing but the words.
 *
 * `fiat` is required, so a page that has a rate cannot leave it out unnoticed.
 */
export function sentenceWithFiat(parts: ReadonlyArray<SentencePart>, fiat: FiatRate | null): string {
  return parts.map((part) => (typeof part === 'string' ? part : satsWithFiat(part.sats, fiat))).join('');
}

/**
 * The same sentence with every amount in sats whatever its size, for an agent:
 * it reckons in the unit the fields and the APIs use.
 */
export function sentenceInSats(parts: ReadonlyArray<SentencePart>): string {
  return parts.map((part) => (typeof part === 'string' ? part : formatInSats(part.sats))).join('');
}
