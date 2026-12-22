/**
 * @test-kind unit
 * Real:   recommendFunding, fundingNoticeView, expertRequiredListLine, insufficientFunds
 * Faked:  nothing
 * Proves: every funding status that stops or informs a person comes with words from the SDK: the notice, the
 *         line over the coin list, or the insufficient-funds sentence, on both wallet layouts and for every
 *         cause; `auto` and `scanning` are the only two without
 */
import { describe, expect, it } from '@jest/globals';

import type { UtxoAssetDetail } from '../cat21-core/ports.js';
import { expertRequiredListLine } from './coin-card.js';
import { fundingNoticeView } from './funding-notice-view.js';
import { expertRequiredCause, recommendFunding, type AnnotatedFundingUtxo, type FundingRecommendationStatus, type WalletAddressTopology } from './funding-safety.js';
import { insufficientFunds } from './insufficient-funds.js';

const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const ids = (n: number) => Array.from({ length: n }, (_, i) => `${i.toString(16).padStart(64, '0')}i0`);
const coin = (bucket: AnnotatedFundingUtxo['bucket'], assets?: UtxoAssetDetail, value = 50_000): AnnotatedFundingUtxo => ({ txid: 'a'.repeat(64), vout: 0, value, bucket, ...(assets ? { assets } : {}) });

const CASES: Array<[string, AnnotatedFundingUtxo[], Record<WalletAddressTopology, FundingRecommendationStatus>]> = [
  ['a clean coin', [coin('clean')], { 'one-address-for-everything': 'auto', 'separate-payment-address': 'auto' }],
  ['a coin still being checked', [coin('unscanned')], { 'one-address-for-everything': 'scanning', 'separate-payment-address': 'scanning' }],
  ['named assets', [coin('assets', { ...NOTHING, inscriptionIds: ids(1) })], { 'one-address-for-everything': 'expert-required', 'separate-payment-address': 'asset-notice' }],
  ['more assets than anyone reads by name', [coin('assets', { ...NOTHING, inscriptionIds: ids(11) })], { 'one-address-for-everything': 'expert-required', 'separate-payment-address': 'expert-required' }],
  ['unnamed assets', [coin('assets')], { 'one-address-for-everything': 'expert-required', 'separate-payment-address': 'expert-required' }],
  ['a failed check', [coin('failed')], { 'one-address-for-everything': 'expert-required', 'separate-payment-address': 'expert-required' }],
  ['no coin', [], { 'one-address-for-everything': 'insufficient', 'separate-payment-address': 'insufficient' }],
  ['a coin too small', [coin('unscanned', undefined, 10)], { 'one-address-for-everything': 'insufficient', 'separate-payment-address': 'insufficient' }],
];

describe.each(['one-address-for-everything', 'separate-payment-address'] as const)('%s', (topology) => {
  it.each(CASES)('%s: the status and whether it has words', (_name, candidates, expected) => {
    const rec = recommendFunding(candidates, 1_000, undefined, topology);
    const words = rec.status === 'insufficient'
      ? insufficientFunds({ action: 'mint', candidates, requiredSats: 1_000, paymentAddress: 'bc1qpay' }).userMessage
      : expertRequiredListLine(rec) ?? fundingNoticeView(rec.recommended, { status: rec.status, topology })?.sentence ?? null;
    const silent = rec.status === 'auto' || rec.status === 'scanning';
    expect({ status: rec.status, hasWords: words !== null && words.length > 0 }).toEqual({ status: expected[topology], hasWords: !silent });
    if (rec.status === 'expert-required') expect(expertRequiredCause(rec)).not.toBeNull();
  });
});
