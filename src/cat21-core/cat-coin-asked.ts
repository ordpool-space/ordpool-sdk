/** The part of a transfer's or an accepted bid's snapshot that is about the cat's coin. */
import type { AssetConsentRequest } from './asset-consent.js';
import { landingInfoFields, type LandingInfoFields } from './asset-names.js';
import type { CatUtxoRefusedError } from './cat-utxo-content.js';

/** What a snapshot says about the cat's coin: what is asked, and what stays. */
export interface CatCoinAsked extends LandingInfoFields {
  assetConsentRequest: AssetConsentRequest | null;
  assetConsentGiven: boolean;
}

/** Nothing is asked and nothing is told. */
export const NOTHING_ASKED: CatCoinAsked = { assetConsentRequest: null, assetConsentGiven: true, ...landingInfoFields([]) };

/** What a refusal asks, unconfirmed, with what stays beside it. */
export function askedBy(refused: CatUtxoRefusedError): CatCoinAsked {
  const { consentRequest, landingInfo, landingInfoDetails } = refused;
  return { assetConsentRequest: consentRequest, assetConsentGiven: consentRequest === null, landingInfo, landingInfoDetails };
}
