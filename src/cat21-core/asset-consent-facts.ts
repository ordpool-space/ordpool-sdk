/**
 * What an agent receives when an action is refused for a missing
 * confirmation: the same request a person sees in the dialog (statements
 * word for word, each item with its destination, the token) and the
 * information lines beside it (what stays the wallet's own), with the
 * refusal's code and sentence. An agent never confirms (the operation gates
 * refuse `assetConsents`), so the token never comes back from it; the facts
 * let it report exactly what a person would have been asked.
 */
import type { LandingInfoFields, SentenceCount } from './asset-names.js';
import type { AssetConsentRequest } from './asset-consent.js';
import { CatUtxoRefusedError } from './cat-utxo-content.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';
import { consentRequestsOf, landingInfoOf } from '../inscribe/inscribe-asset-consent.js';

export interface AssetConsentFacts extends LandingInfoFields {
  /** The refusal's code: a `CatUtxoRefusalReason` or an `InscribeInputError` code. */
  code: string;
  /** The refusal's sentence for a person. */
  userMessage: string;
  /** The assets behind every count in `userMessage`. */
  userMessageCounts: SentenceCount[];
  /** Every request the refusal carries, as the dialog shows them. */
  requests: AssetConsentRequest[];
}

/**
 * The facts of a refusal that carries confirmation requests (a cat coin's
 * `CatUtxoRefusedError.consentRequest`, an inscribe's or mint's
 * `consentRequestsOf`); null for any other error, including a refusal no
 * confirmation lifts.
 */
export function assetConsentFactsOf(err: unknown): AssetConsentFacts | null {
  if (err instanceof CatUtxoRefusedError) {
    return err.consentRequest ? { code: err.reason, userMessage: err.userMessage, userMessageCounts: err.userMessageCounts, requests: [err.consentRequest], landingInfo: err.landingInfo, landingInfoDetails: err.landingInfoDetails } : null;
  }
  if (err instanceof InscribeInputError) {
    const requests = consentRequestsOf(err);
    return requests.length > 0 ? { code: err.code, userMessage: err.userMessage, userMessageCounts: err.userMessageCounts, requests, ...landingInfoOf(err) } : null;
  }
  return null;
}
