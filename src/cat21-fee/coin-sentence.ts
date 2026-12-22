import { shortenOutpoint } from '../format/short-id.js';

/**
 * A sentence that names one coin, in parts, so a page can set the coin as a
 * link or with its full outpoint as `title`. `before` and `after` carry their
 * own spaces and punctuation; `coinSentenceText` joins them.
 */
export interface CoinSentenceParts {
  before: string;
  outpoint: { txid: string; vout: number };
  after: string;
}

/** The sentence as one text, the coin by `shortenOutpoint`. */
export function coinSentenceText({ before, outpoint, after }: CoinSentenceParts): string {
  return `${before}${shortenOutpoint(`${outpoint.txid}:${outpoint.vout}`)}${after}`;
}
