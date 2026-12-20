/**
 * @test-kind unit
 * Real:   UtxoContentScanner (with fetch faked at its IO boundary),
 *         assetDetailOfClassification, namesAssets, expertRequiredCause,
 *         pickedFundingStatus, recommendFunding, recommendMultiInputFunding,
 *         pinContentHeld, fundingNoticeView, coinCardView, toFundingCoinJson
 * Faked:  fetch (ord's /output answers, shaped like the captured fixtures)
 * Proves: when a scan finds assets but cannot check the whole coin (an index
 *         not caught up, or the rare-sat check skipped), the detail says
 *         `incomplete`; such a coin is never treated as named, its cause is
 *         unknown-content, and the notice and the coin card name what was
 *         found plus "Other content on this coin could not be checked"
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { UtxoContentScanner } from '../cat21-mint/utxo-content-scanner.service.js';
import { RARE_SAT_MAX_RANGES } from '../cat21-mint/utxo-content.types.js';
import { assetDetailOfClassification } from '../wallet/xpub/classify-outpoint.js';
import { namesAssets, UtxoAssetDetail } from '../cat21-core/ports.js';
import { pickedFundingStatus, pinContentHeld } from '../cat21-core/select-funding.js';
import { AnnotatedFundingUtxo, expertRequiredCause, recommendFunding } from './funding-safety.js';
import { recommendMultiInputFunding } from './multi-input-funding.js';
import { fundingNoticeView } from './funding-notice-view.js';
import { coinCardView, INCOMPLETE_LINE } from './coin-card.js';
import { toFundingCoinJson } from './funding-coin-json.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

const INSCRIPTION = 'b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71i0';
const OUTPOINT = `${'a'.repeat(64)}:0`;

const partly: UtxoAssetDetail = {
  inscriptionIds: [INSCRIPTION], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null,
  rareSat: null, rareSats: [], incomplete: true,
};
const coin = (assets: UtxoAssetDetail, value = 100_000): AnnotatedFundingUtxo & { assets: UtxoAssetDetail } =>
  ({ txid: 'a'.repeat(64), vout: 0, value, bucket: 'assets', assets });

afterEach(() => { jest.restoreAllMocks(); });

/** Real answers name the output's address; the network check reads it. */
const REGTEST_ADDRESS = 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la';

describe('the scanner marks a partial answer incomplete', () => {
  function scannerAnswering(ordBody: unknown) {
    globalThis.fetch = jest.fn((input: string | URL | Request) => {
      const body = String(input).startsWith('https://cat21ord.test')
        ? { value: 10_000, cats: [], runes: null, sat_ranges: [[5_000_000_001, 5_000_010_001]], address: REGTEST_ADDRESS }
        : { ...(ordBody as object), address: REGTEST_ADDRESS };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    }) as unknown as typeof fetch;
    return new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: SCAN_WITHOUT_PALINDROMES });
  }

  it.each([
    ['ord without a rune index (runes null)', { value: 10_000, inscriptions: [INSCRIPTION], runes: null, sat_ranges: [[5_000_000_001, 5_000_010_001]] }, true],
    ['more ranges than the rare-sat check covers', { value: 10_000, inscriptions: [INSCRIPTION], runes: {}, sat_ranges: Array.from({ length: RARE_SAT_MAX_RANGES + 1 }, (_, i) => [5_000_000_001 + 2 * i, 5_000_000_002 + 2 * i]) }, true],
    ['a fully checked coin', { value: 10_000, inscriptions: [INSCRIPTION], runes: {}, sat_ranges: [[5_000_000_001, 5_000_010_001]] }, false],
  ])('%s: incomplete %s', async (_name, ordBody, incomplete) => {
    const state = await firstValueFrom(scannerAnswering(ordBody).scan(OUTPOINT));
    if (state.kind !== 'scanned-with-assets') throw new Error(`expected assets, got ${state.kind}`);
    expect(state.content.inscriptionIds).toEqual([INSCRIPTION]);
    expect(state.content.incomplete).toBe(incomplete);
  });

  it('the port detail the scanner reports carries incomplete', async () => {
    const scanner = scannerAnswering({ value: 10_000, inscriptions: [INSCRIPTION], runes: null, sat_ranges: [[5_000_000_001, 5_000_010_001]] });
    const answer = await scanner.classify(OUTPOINT);
    expect(typeof answer === 'object' && answer.assets?.incomplete).toBe(true);
  });

  it('classifyOutpoint\'s detail is incomplete when either half of the check is missing', () => {
    const base = {
      outpoint: OUTPOINT, clean: false, networkChecked: true, inscriptionIds: [INSCRIPTION], runes: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], spent: false,
    };
    expect(assetDetailOfClassification({ ...base, indexed: false, rarityChecked: true }).incomplete).toBe(true);
    expect(assetDetailOfClassification({ ...base, indexed: true, rarityChecked: false }).incomplete).toBe(true);
    expect(assetDetailOfClassification({ ...base, indexed: true, rarityChecked: true }).incomplete).toBe(false);
    expect(assetDetailOfClassification({ ...base, indexed: true, rarityChecked: true, networkChecked: false }).incomplete).toBe(true);
  });
});

describe('an incomplete detail is never treated as named', () => {
  it('namesAssets is false, though an inscription is listed', () => {
    expect(namesAssets(partly)).toBe(false);
    expect(namesAssets({ ...partly, incomplete: false })).toBe(true);
  });

  it('its cause is unknown-content, for a recommendation and for a deliberate pick', () => {
    const rec = recommendFunding([coin(partly)], 10_000, undefined, 'separate-payment-address');
    expect(rec.status).toBe('expert-required');
    expect(expertRequiredCause(rec)).toBe('unknown-content');
    expect(pickedFundingStatus(coin(partly))).toEqual({ status: 'asset-notice', pickCause: 'unknown-content' });
  });

  it('a multi-input selection that needs it has the cause unknown-content', () => {
    const r = recommendMultiInputFunding([coin(partly)], (s) => s.length > 0, 'separate-payment-address');
    expect(r.status).toBe('expert-required');
    expect(r.cause).toBe('unknown-content');
  });
});

describe('what a person sees', () => {
  it('the notice names what was found and says the rest could not be checked', () => {
    const view = fundingNoticeView(coin(partly));
    expect(view?.heading).toBe('This payment uses a coin whose contents could not be checked');
    expect(view?.assetLines.map((l) => l.text)).toEqual([`Inscription ${'b484e7b2…8bbc71i0'}`, 'Other content on this coin could not be checked']);
  });

  it('the coin card does the same', () => {
    const view = coinCardView(coin(partly), { feeRate: null, recommendation: null, pickedOutpoint: null });
    expect(view.contentLines.at(-1)).toEqual(INCOMPLETE_LINE);
    expect(view.contentLines).toHaveLength(2);
  });
});

describe('a pin on a partly checked coin', () => {
  it.each([
    ['shown as partly checked, unchanged', { bucket: 'assets' as const, assets: partly }, partly, true],
    ['shown as fully checked', { bucket: 'assets' as const, assets: { ...partly, incomplete: false } }, partly, false],
    ['shown as partly checked, now naming more', { bucket: 'assets' as const, assets: partly }, { ...partly, inscriptionIds: [INSCRIPTION, `${'c'.repeat(64)}i0`] }, false],
  ])('%s => held %s', (_name, pin, now, held) => {
    expect(pinContentHeld(pin, coin(now))).toBe(held);
  });
});

it('the funding-coin JSON keeps incomplete', () => {
  expect(toFundingCoinJson(coin(partly)).assets?.incomplete).toBe(true);
});
