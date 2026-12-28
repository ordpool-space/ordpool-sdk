import type { AssetConsentRequest } from '../cat21-core/asset-consent.js';
import { formatTold, tell, type ToldSentence } from '../cat21-core/asset-names.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { fundingCarries } from './funding-carries.js';

/**
 * The sentence for a page that keeps a coin with more rare sats than the scan
 * lists from paying, instead of offering a checkbox for it: "The coin paying
 * for this mint carries more than 1 000 rare sats, some of which can leave
 * your wallet with this transaction. Pick another coin." What else leaves the
 * wallet with the coin is named too.
 *
 * Null for every other request: a coin whose list is whole, one that could not
 * be read (it has a sentence of its own), and one that pays for no mint. Only
 * `/core` exports it: a page that offers the checkbox shows the sentence of the
 * refusal, which ends in "Confirm them below to use this coin."
 */
export function pickAnotherCoinSentence(request: AssetConsentRequest): ToldSentence | null {
  if (request.role !== 'funding' || request.action !== 'mint') return null;
  if (request.unchecked !== null || request.moreRareSats === null) return null;
  const { lead } = fundingCarries(request);
  return lead && formatTold(tell`${lead}. Pick another coin.`, keepNumbersOnOneLine);
}
