/**
 * @test-kind unit
 * Real:   assetConsentFactsOf, assetConsentRequest, CatUtxoRefusedError,
 *         InscribeInputError, catUtxoRefusal
 * Faked:  nothing; the refusals are built with the classes the actions throw
 * Proves: an agent's answer to a refusal carries exactly the requests the
 *         dialog shows, in the dialog's order, with the refusal's code and
 *         sentence; a refusal no confirmation lifts and any other error give
 *         null.
 */
import { describe, expect, it } from '@jest/globals';

import { Network } from '../network.js';
import { assetConsentRequest, type AssetConsentRequest } from './asset-consent.js';
import { assetConsentFactsOf } from './asset-consent-facts.js';
import { CatUtxoRefusedError, catUtxoRefusal, parseCatId, type CatUtxoContent } from './cat-utxo-content.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';

const request = (outpoint: string, text: string): AssetConsentRequest => assetConsentRequest({
  network: Network.Mainnet,
  action: 'transfer',
  role: 'cat-utxo',
  outpoint,
  reason: 'runes',
  items: [{ kind: 'rune', text, id: text, link: null, destination: { kind: 'recipient', vout: 0, script: '5120' + 'ab'.repeat(32), address: 'bc1precipient' } }],
  unchecked: null,
  moreRareSats: null,
  reinscription: null,
});
const catContent: CatUtxoContent = {
  indexed: true,
  assets: [{ kind: 'cat', catId: parseCatId('a'.repeat(64)), number: 1, satpoint: `${'f'.repeat(64)}:0:0`, sat: 1 }],
  runeNames: ['UNCOMMON•GOODS'],
  runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
};

describe('assetConsentFactsOf: what an agent receives for a refusal', () => {
  it('a cat coin refused for its runes: the one request the dialog shows, with code and sentence', () => {
    const refusal = catUtxoRefusal(catContent);
    if (!refusal) throw new Error('the runes must refuse');
    const r = request(`${'f'.repeat(64)}:0`, 'Rune UNCOMMON•GOODS (amount unknown)');
    const err = new CatUtxoRefusedError(`${'f'.repeat(64)}:0`, refusal, r);
    expect(assetConsentFactsOf(err)).toEqual({ code: 'runes', userMessage: err.userMessage, userMessageCounts: [], requests: [r], landingInfo: [], landingInfoDetails: [] });
  });

  it('an inscribe refused for several coins: every request, in the order the dialog renders them, and the information lines', () => {
    const first = request(`${'1'.repeat(64)}:0`, 'Cat #7');
    const second = request(`${'2'.repeat(64)}:0`, 'Inscription x');
    const stays = { text: 'Cat #9 is not lost: it stays yours.', counts: [] };
    const err = new InscribeInputError('funding-sat-unconfirmed', 'm', 'The coin paying for this inscription …', { consentRequests: [first, second], landingInfo: [stays] });
    expect(assetConsentFactsOf(err)).toEqual({ code: 'funding-sat-unconfirmed', userMessage: err.userMessage, userMessageCounts: [], requests: [first, second], landingInfo: [stays.text], landingInfoDetails: [stays] });
  });

  it('a refusal no confirmation lifts, and any other error, give null', () => {
    const refusal = catUtxoRefusal({ ...catContent, indexed: false });
    if (!refusal) throw new Error('an unindexed coin must refuse');
    expect([
      assetConsentFactsOf(new CatUtxoRefusedError('x:0', refusal)),
      assetConsentFactsOf(new InscribeInputError('funding-sat-unconfirmed', 'm', 'u', {})),
      assetConsentFactsOf(new Error('boom')),
      assetConsentFactsOf('a string'),
      assetConsentFactsOf(undefined),
      assetConsentFactsOf(null),
    ]).toEqual([null, null, null, null, null, null]);
  });
});
