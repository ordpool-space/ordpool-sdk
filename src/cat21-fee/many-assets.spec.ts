/**
 * @test-kind unit
 * Real:   scanOutcome over classifyUtxoContent, assetDetailOfClassification,
 *         recommendFunding, recommendMultiInputFunding, expertRequiredCause,
 *         recommendationLabel, resolveFundingPick, coinCardView,
 *         fundingNoticeView, assetConsentRequest, joinAssetNames
 * Faked:  both ords' `/output` answers, shaped like the captured fixtures
 * Proves: a coin that carries more than anyone reads by name is known to
 *         carry assets: never clean, never picked on its own on any wallet,
 *         never called a fit, spendable only by an explicit pick; every
 *         surface tells the count, with the full list behind it, and a coin
 *         with more rare sats than the list says that there are more
 */
import { describe, expect, it } from '@jest/globals';

import { assetConsentRequest, type AssetConsentItem } from '../cat21-core/asset-consent.js';
import { joinAssetNames, mentionsOf, moreRareSatsThan, NAMED_ONE_BY_ONE_MAX, type NamedAsset } from '../cat21-core/asset-names.js';
import { carriesManyAssets, type UtxoAssetDetail } from '../cat21-core/ports.js';
import { pickedFundingStatus, resolveFundingPick } from '../cat21-core/select-funding.js';
import { classifyUtxoContent, scanOutcome } from '../cat21-mint/utxo-content.classify.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { RARE_SAT_MAX_LISTED } from '../cat21-mint/utxo-content.types.js';
import { Network } from '../network.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { assetDetailOfClassification } from '../wallet/xpub/classify-outpoint.js';
import { coinAssetLines, coinCardView } from './coin-card.js';
import { fundingNoticeView } from './funding-notice-view.js';
import { recommendMultiInputFunding } from './multi-input-funding.js';
import { type AnnotatedFundingUtxo, expertRequiredCause, recommendationLabel, recommendFunding } from './funding-safety.js';

const OUTPOINT = `${'a'.repeat(64)}:0`;
const SUBSIDY = 5_000_000_000;
const inscriptionId = (i: number) => `${i.toString(16).padStart(64, '0')}i0`;
const inscriptions = (n: number) => Array.from({ length: n }, (_, i) => inscriptionId(i + 1));
/** Page text uses non-breaking spaces inside a count. */
const plain = (s: string) => s.replace(/\u00a0/g, ' ');

const detail = (over: Partial<UtxoAssetDetail> = {}): UtxoAssetDetail => ({
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null,
  rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, ...over,
});
type Coin = AnnotatedFundingUtxo & { assets?: UtxoAssetDetail };
const coin = (id: string, value: number, bucket: Coin['bucket'], assets?: UtxoAssetDetail): Coin =>
  ({ txid: id.repeat(64), vout: 0, value, bucket, ...(assets ? { assets } : {}) });
const TOPOLOGIES = ['separate-payment-address', 'one-address-for-everything'] as const;

async function scanBeyondTheList() {
  const fixture = cleanOutputFixture();
  const sat_ranges: Array<[number, number]> = [[SUBSIDY, SUBSIDY + (RARE_SAT_MAX_LISTED + 1) * SUBSIDY]];
  return classifyUtxoContent({ ...fixture.ord, sat_ranges }, { ...fixture.cat21Ord, sat_ranges }, SCAN_WITHOUT_PALINDROMES);
}

describe('a coin with more rare sats than the list holds', () => {
  it('is known to carry assets, not clean and not unknown', async () => {
    const outcome = scanOutcome(await scanBeyondTheList(), OUTPOINT);
    expect(outcome.kind).toBe('assets');
  });

  it.each(TOPOLOGIES)('is never picked on its own on %s, and an explicit pick spends it', async (topology) => {
    const assets = assetDetailOfClassification({ ...await scanBeyondTheList(), outpoint: OUTPOINT, cats: [], catSat: null });
    expect(assets.moreRareSats).toBe(true);
    const c = coin('a', 100_000, 'assets', assets);
    const rec = recommendFunding([c], 10_000, undefined, topology);
    expect({ status: rec.status, cause: expertRequiredCause(rec), label: recommendationLabel(rec) }).toEqual({ status: 'expert-required', cause: 'many-assets', label: null });
    expect(resolveFundingPick(rec, 10_000)).toBeNull();
    // The pin carries what the person was shown; one that saw nothing on the coin does not hold.
    expect(resolveFundingPick(rec, 10_000, c)).toBe(c);
    expect(resolveFundingPick(rec, 10_000, { txid: c.txid, vout: c.vout })).toBeNull();
    expect(resolveFundingPick(rec, 10_000, { ...c, assets: { ...assets, moreRareSats: false } })).toBeNull();
    expect(pickedFundingStatus(c)).toEqual({ status: 'asset-notice', pickCause: 'many-assets' });
  });

  it('the card and the notice say that there are more than the list, and the list is behind the line', async () => {
    const assets = assetDetailOfClassification({ ...await scanBeyondTheList(), outpoint: OUTPOINT, cats: [], catSat: null });
    const c = coin('a', 100_000, 'assets', assets);
    const [line, ...rest] = coinCardView(c, { feeRate: null, recommendation: null, pickedOutpoint: null, fiat: null }).contentLines;
    expect(rest).toEqual([]);
    expect(plain(line.text)).toBe('More than 1 000 rare sats');
    expect(line.collapsed).toBe(true);
    expect(line.items).toHaveLength(RARE_SAT_MAX_LISTED);
    expect(fundingNoticeView(c, { status: 'asset-notice' })?.assetLines.map((l) => plain(l.text))).toEqual(['More than 1 000 rare sats']);
  });
});

describe('many inscriptions on one coin', () => {
  it('the limit is a count per kind: ten are named, eleven are told as a count', () => {
    const lines = (n: number) => coinCardView(coin('a', 10_000, 'assets', detail({ inscriptionIds: inscriptions(n) })), { feeRate: null, recommendation: null, pickedOutpoint: null, fiat: null }).contentLines;
    expect(lines(NAMED_ONE_BY_ONE_MAX)).toHaveLength(NAMED_ONE_BY_ONE_MAX);
    expect(lines(NAMED_ONE_BY_ONE_MAX).every((l) => l.collapsed === undefined)).toBe(true);
    const [counted, ...rest] = lines(NAMED_ONE_BY_ONE_MAX + 1);
    expect(rest).toEqual([]);
    expect(plain(counted.text)).toBe('11 inscriptions');
    expect(counted.items?.map((l) => l.title)).toEqual(inscriptions(NAMED_ONE_BY_ONE_MAX + 1));
  });

  it('carriesManyAssets counts each kind on its own', () => {
    const ten = inscriptions(NAMED_ONE_BY_ONE_MAX);
    const runes = Array.from({ length: NAMED_ONE_BY_ONE_MAX }, (_, i) => `RUNE${i}`);
    expect(carriesManyAssets(detail({ inscriptionIds: ten, runeNames: runes }))).toBe(false);
    expect(carriesManyAssets(detail({ inscriptionIds: inscriptions(11) }))).toBe(true);
    expect(carriesManyAssets(detail({ runeNames: [...runes, 'ONE•MORE'] }))).toBe(true);
    expect(carriesManyAssets(detail({ moreRareSats: true }))).toBe(true);
  });

  it('is the last coin pointed at, after a named, an unnamed and a failed one', () => {
    const many = coin('a', 10_000, 'assets', detail({ inscriptionIds: inscriptions(11) }));
    const others = [
      coin('b', 90_000, 'assets', detail({ inscriptionIds: inscriptions(1) })),
      coin('c', 80_000, 'assets'),
      coin('d', 70_000, 'failed'),
    ];
    for (const other of others) {
      expect(recommendFunding([many, other], 9_000, undefined, 'separate-payment-address').recommended).toBe(other);
    }
    expect(recommendFunding([many], 9_000, undefined, 'separate-payment-address').recommended).toBe(many);
  });

  it('joins a multi-coin selection only when all others together fall short', () => {
    const many = coin('a', 50_000, 'assets', detail({ inscriptionIds: inscriptions(11) }));
    const one = coin('b', 20_000, 'assets', detail({ inscriptionIds: inscriptions(1) }));
    const sum = (target: number) => (s: ReadonlyArray<Coin>) => s.reduce((n, c) => n + c.value, 0) >= target;
    expect(recommendMultiInputFunding([many, one], sum(15_000), 'separate-payment-address')).toMatchObject({ status: 'asset-notice', inputs: [one] });
    expect(recommendMultiInputFunding([many, one], sum(60_000), 'separate-payment-address')).toMatchObject({ status: 'expert-required', cause: 'many-assets' });
  });
});

describe('the confirmation for many assets', () => {
  const ADDRESS = 'bc1pmfr3p9j00pfxjh0zmgp99y8zftmd3s5pmedqhyptwy6lm87hf5sspknck9';
  const fee = { kind: 'fee' as const, vout: null, script: null, address: null };
  const foreign = { kind: 'other' as const, vout: 1, script: '5120' + 'ab'.repeat(32), address: ADDRESS };
  const items = (n: number, destination: AssetConsentItem['destination']): AssetConsentItem[] =>
    inscriptions(n).map((id) => ({ kind: 'inscription', text: `Inscription ${id}`, id, link: { kind: 'inscription', ref: id }, destination }));
  const rareSats = (n: number): NamedAsset[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'rare-sat', id: String(SUBSIDY * (i + 1)), name: `the uncommon sat from block ${i + 1}`, link: null }));
  const request = (list: AssetConsentItem[], moreRareSats: Parameters<typeof assetConsentRequest>[0]['moreRareSats'] = null) => assetConsentRequest({
    network: Network.Mainnet, action: 'mint', role: 'funding', outpoint: OUTPOINT, reason: 'funding-assets', items: list, unchecked: null, moreRareSats, reinscription: null,
  });

  it('is one statement per destination, with the count', () => {
    expect(request([...items(1_000, fee), ...items(12, foreign)]).statements.map(plain)).toEqual([
      'I know that 1 000 inscriptions on this coin go to the miner as fee and are lost.',
      `I know that 12 inscriptions on this coin go to an address that is not yours (${ADDRESS}).`,
    ]);
  });

  it('names each of ten', () => {
    expect(request(items(NAMED_ONE_BY_ONE_MAX, fee)).statements).toHaveLength(NAMED_ONE_BY_ONE_MAX);
  });

  it('still lists every asset, and another asset behind the same count is another token', () => {
    const list = items(12, fee);
    const swapped = [...list.slice(0, 11), { ...list[11], id: inscriptionId(99), text: `Inscription ${inscriptionId(99)}` }];
    expect(request(list).items).toEqual(list);
    expect(request(swapped).statements).toEqual(request(list).statements);
    expect(request(swapped).token).not.toBe(request(list).token);
  });

  it('rare sats beyond the list have a statement of their own, naming every destination', () => {
    expect(request([], { items: rareSats(RARE_SAT_MAX_LISTED), destinations: [foreign, fee] }).statements.map(plain)).toEqual([
      `I know that this coin carries more than 1 000 rare sats, and whatever of them leaves goes to an address that is not yours (${ADDRESS}) and the miner as fee, where it is lost.`,
    ]);
  });
});

it('a sentence names up to ten of a kind and counts more, kind by kind', () => {
  const cats = mentionsOf([{ kind: 'cat', id: 'c', name: 'Cat #7', link: null }]);
  const many = mentionsOf(inscriptions(12).map((id) => ({ kind: 'inscription', id, name: id, link: null })));
  expect(joinAssetNames([...cats, ...many]).text).toBe('Cat #7 and 12 inscriptions');
  expect(joinAssetNames([...cats, ...many.slice(0, 1)], ', ').text).toBe(`Cat #7, ${many[0].name}`);
});

it('rare sats beyond the list are never counted from zero, in a sentence and on the card', () => {
  expect([0, 1, 2, 1_000].map(moreRareSatsThan)).toEqual(['rare sats', 'more than 1 rare sat', 'more than 2 rare sats', 'more than 1\u00a0000 rare sats']);
  expect(coinAssetLines(detail({ moreRareSats: true })).map((l) => plain(l.text))).toEqual(['Rare sats']);
});
