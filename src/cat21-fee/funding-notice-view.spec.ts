/**
 * @test-kind unit
 * Real:   fundingNoticeView, coinAssetLines, the /core and main barrels
 * Faked:  nothing
 * Proves: the notice box's words for the coin being spent, per case: named
 *         assets are listed under "carries assets"; a failed or missing scan
 *         and an unnamed answer each get their own heading and the
 *         "Whatever it carries" sentence, and never claim named assets; a
 *         clean coin gets no notice; while a coin still has to be chosen every
 *         other coin gets one that names all of it; the layout line follows the
 *         topology
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as main from '../index.js';
import { UtxoAssetDetail } from '../cat21-core/ports.js';
import { fundingNoticeView, keptOutCoinView } from './funding-notice-view.js';

const INSCRIPTION = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
const detail = (over: Partial<UtxoAssetDetail> = {}): UtxoAssetDetail => ({
  inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, runeBalances: null, ...over,
});
const UNKNOWN = 'Whatever it carries leaves the coin and goes to whoever this transaction pays, back to you as change, or to the miners.';

describe('fundingNoticeView', () => {
  it('named assets: lists them under "carries assets"', () => {
    expect(fundingNoticeView({ bucket: 'assets', assets: detail({ inscriptionIds: [INSCRIPTION] }) }, { status: 'asset-notice' })).toEqual({
      heading: 'This payment uses a coin that carries assets',
      assetLines: [{
        text: 'Inscription 6fb976ab…442799i0',
        title: INSCRIPTION,
        href: `https://ordpool.space/tx/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799?artifact=${INSCRIPTION}`,
        parts: { kind: 'inscription', label: 'Inscription', id: INSCRIPTION, short: '6fb976ab…442799i0' },
      }],
      sentence: 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.',
    });
  });

  it('reads each rune amount from the coin, and says so when one is not known', () => {
    const view = fundingNoticeView({ bucket: 'assets', assets: detail({
      runeNames: ['UNCOMMON•GOODS', 'DOG•GO•TO•THE•MOON'],
      runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
    }) }, { status: 'asset-notice' });
    expect(view?.assetLines.map(l => l.text)).toEqual([
      'Rune UNCOMMON•GOODS 1\u00a0⧉',
      'Rune DOG•GO•TO•THE•MOON (amount unknown)',
    ]);
  });

  it('uses a custom linkFor for the asset lines', () => {
    const view = fundingNoticeView(
      { bucket: 'assets', assets: detail({ inscriptionIds: [INSCRIPTION] }) },
      { status: 'asset-notice', linkFor: (kind, ref) => `https://signet.example/${kind}/${ref}` },
    );
    expect(view?.assetLines[0].href).toBe(`https://signet.example/inscription/${INSCRIPTION}`);
  });

  it.each(['failed', 'unscanned', 'scanning'] as const)('content not known (%s): "could not be checked", no asset lines', (bucket) => {
    expect(fundingNoticeView({ bucket }, { status: 'asset-notice' })).toEqual({
      heading: 'This payment uses a coin whose contents could not be checked',
      assetLines: [],
      sentence: UNKNOWN,
    });
  });

  it.each([
    ['without a detail', undefined],
    ['with a detail that names nothing', detail()],
  ])('unnamed assets %s: "could not be named", no asset lines', (_name, assets) => {
    expect(fundingNoticeView({ bucket: 'assets', assets }, { status: 'asset-notice' })).toEqual({
      heading: 'This payment uses a coin with assets that could not be named',
      assetLines: [],
      sentence: UNKNOWN,
    });
  });

  it.each([
    ['named assets', { bucket: 'assets' as const, assets: detail({ inscriptionIds: [INSCRIPTION] }) }, 'Inscription 6fb976ab…442799i0', 'This payment uses a coin that carries assets'],
    ['unnamed assets', { bucket: 'assets' as const }, 'It carries assets that could not be named.', 'This payment uses a coin with assets that could not be named'],
    ['a failed scan', { bucket: 'failed' as const }, 'What it carries could not be checked.', 'This payment uses a coin whose contents could not be checked'],
  ])('%s: while no coin is chosen the heading asks for one and a line says what the coin carries; once spent, it "uses" the coin', (_name, coin, line, spent) => {
    const open = fundingNoticeView(coin, { status: 'expert-required' });
    expect({ heading: open?.heading, lines: open?.assetLines.map((l) => l.text) }).toEqual({ heading: 'Choose a coin for this payment', lines: [line] });
    expect((['asset-notice', 'ready'] as const).map((status) => fundingNoticeView(coin, { status })?.heading)).toEqual([spent, spent]);
  });

  describe('while no coin is chosen the button is locked, and the notice says why', () => {
    const both = detail({ inscriptionIds: [INSCRIPTION], runeNames: ['DOG•GO•TO•THE•MOON'] });
    const none = { inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] };
    const covered = { ...none, inscriptionIds: [INSCRIPTION] };

    it.each([
      ['everything on it would stay', { bucket: 'assets' as const, assets: detail({ inscriptionIds: [INSCRIPTION] }), landingCovered: covered }, ['Inscription 6fb976ab…442799i0']],
      ['some of it would stay', { bucket: 'assets' as const, assets: both, landingCovered: covered }, ['Inscription 6fb976ab…442799i0', 'Rune DOG•GO•TO•THE•MOON (amount unknown)']],
      ['nothing of it is known to stay', { bucket: 'assets' as const, assets: both, landingCovered: none }, ['Inscription 6fb976ab…442799i0', 'Rune DOG•GO•TO•THE•MOON (amount unknown)']],
      ['its assets have no name', { bucket: 'assets' as const, landingCovered: covered }, ['It carries assets that could not be named.']],
      ['its scan failed', { bucket: 'failed' as const, landingCovered: covered }, ['What it carries could not be checked.']],
    ])('%s: every asset is named', (_name, coin, lines) => {
      const view = fundingNoticeView(coin, { status: 'expert-required' });
      expect([view?.heading, view?.assetLines.map((l) => l.text)]).toEqual(['Choose a coin for this payment', lines]);
    });

    it('all of it would stay: the sentence says so when the coin was followed, and only the coin being spent needs no notice', () => {
      const coin = { bucket: 'assets' as const, assets: detail({ inscriptionIds: [INSCRIPTION] }), landingCovered: covered, landingFates: { stays: covered, leaves: none } };
      expect(fundingNoticeView(coin, { status: 'expert-required' })?.sentence).toBe('They stay yours when you pay with this coin.');
      expect((['asset-notice', 'ready'] as const).map((status) => fundingNoticeView(coin, { status }))).toEqual([null, null]);
    });
  });

  it('no notice for a plain-bitcoin coin or no coin', () => {
    expect(fundingNoticeView({ bucket: 'clean' }, { status: 'asset-notice' })).toBeNull();
    expect(fundingNoticeView(null, { status: 'asset-notice' })).toBeNull();
  });

  it.each([
    ['separate-payment-address', 'Your wallet pays from a separate payment address.'],
    ['one-address-for-everything', 'Your wallet keeps bitcoin and assets at one address.'],
  ] as const)('layout line for %s', (topology, line) => {
    expect(fundingNoticeView({ bucket: 'failed' }, { status: 'asset-notice', topology })?.layoutLine).toBe(line);
  });

  it('no layout line without a topology', () => {
    expect(fundingNoticeView({ bucket: 'failed' }, { status: 'asset-notice' })).not.toHaveProperty('layoutLine');
  });

  it('is exported at the main entry and /core', () => {
    expect([core.fundingNoticeView, main.fundingNoticeView]).toEqual([fundingNoticeView, fundingNoticeView]);
  });
});

describe('keptOutCoinView: a coin a payment will not spend', () => {
  const inscription = `${'cd'.repeat(32)}i0`;
  it.each([
    ['a clean coin is never kept out for its content', { bucket: 'clean' as const }, null, []],
    ['named assets', { bucket: 'assets' as const, assets: detail({ inscriptionIds: [inscription] }) }, 'Kept out of this payment: it carries assets', ['Inscription cdcdcdcd…cdcdcdi0']],
    ['assets the scan could not name', { bucket: 'assets' as const }, 'Kept out of this payment: it carries assets that could not be named', []],
    ['a partial scan', { bucket: 'assets' as const, assets: detail({ inscriptionIds: [inscription], incomplete: true }) }, 'Kept out of this payment: its contents could not be fully checked', ['Inscription cdcdcdcd…cdcdcdi0', 'Other content on this coin could not be checked']],
    ['a failed scan', { bucket: 'failed' as const }, 'Kept out of this payment: its contents could not be checked', []],
    ['a coin still being checked', { bucket: 'scanning' as const }, 'Kept out of this payment: its contents could not be checked', []],
  ])('%s', (_name, coin, heading, lines) => {
    const view = keptOutCoinView(coin);
    expect(view?.heading ?? null).toBe(heading);
    expect(view?.assetLines.map((l) => l.text) ?? []).toEqual(lines);
  });
});
