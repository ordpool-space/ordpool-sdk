/**
 * @test-kind unit
 * Real:   coinCardView, coinAssetLines, coinAssetParts, droppedPickLine, formatSatAmount,
 *         shortenIdentifier, formatFeeRateLabel, the /core and main barrels
 * Faked:  nothing
 * Proves: every string of a funding coin card, per state, exactly as the sites
 *         and the wallet render it: amount, badge, meta line with fee and
 *         over-pay, the content lines with links and full titles, the reason a
 *         coin cannot be picked, the status notes, the replaced-pick line; and
 *         that a coin of unknown or unnamed content stays pickable
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as main from '../index.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { UtxoAssetDetail } from '../cat21-core/ports.js';
import { formatFiatAmount, formatSatAmount } from '../format/mempool-format.js';
import { CandidateFeeRow, resolveCandidateFees } from './candidate-fees.js';
import {
  COIN_LIST_ARIA_LABEL,
  COIN_LIST_TITLE,
  coinAssetLines,
  coinAssetParts,
  CoinCardCandidate,
  CoinCardOptions,
  coinCardView,
  droppedPickLine,
  expertRequiredListDetails,
  expertRequiredListLine,
  formatFeeRateLabel,
  shortenOutpoint,
  shortenIdentifier,
} from './coin-card.js';

const TXID = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const KEY = `${TXID}:0`;
const SHORT = 'aaaaaaaa…aaaaaaaa:0';
const INSCRIPTION = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
const CAT_ID = parseCatId('c'.repeat(64));
const D_CAT_ID = parseCatId('d'.repeat(64));
const ONE_UNNUMBERED_CAT_PARTS = { kind: 'cat', label: 'A cat, number unknown', id: null, short: null };

const coin = (over: Partial<CoinCardCandidate> = {}): CoinCardCandidate => ({
  txid: TXID, vout: 0, value: 21_000, bucket: 'clean', status: { confirmed: true }, ...over,
});
const feeRow = (over: Partial<CandidateFeeRow> = {}): CandidateFeeRow => ({
  txid: TXID, vout: 0, finalFeeSats: 954, vsize: 190, absorbedSubDustSats: 0, unavailableReason: null, ...over,
});
const opts = (over: Partial<CoinCardOptions> = {}): CoinCardOptions => ({
  feeRate: 5,
  recommendation: { status: 'auto', recommended: { txid: TXID, vout: 0 } },
  pickedOutpoint: KEY,
  fee: feeRow(),
  fiat: null,
  ...over,
});
const detail = (over: Partial<UtxoAssetDetail> = {}): UtxoAssetDetail => ({
  inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, runeBalances: null, ...over,
});

describe('number and identifier formatting', () => {
  it.each([
    [21_000, '21\u00a0000\u00a0sats'],
    [1_583, '1\u00a0583\u00a0sats'],
    [546, '546\u00a0sats'],
    [1_234_567n, '0.01234567\u00a0BTC'],
  ])('formatSatAmount(%p) = %p', (sats, expected) => {
    expect(formatSatAmount(sats)).toBe(expected);
  });

  it('shortens to 8 + 8 around one ellipsis and leaves a short value whole', () => {
    expect(shortenIdentifier(INSCRIPTION)).toBe('6fb976ab…442799i0');
    expect([shortenIdentifier(''), shortenIdentifier('abc')]).toEqual(['', 'abc']);
    expect(shortenIdentifier('a'.repeat(16))).toBe('a'.repeat(16));
    expect(shortenIdentifier('a'.repeat(17))).toBe('aaaaaaaa…aaaaaaaa');
  });

  it('an outpoint keeps its output index whole', () => {
    expect(shortenOutpoint(`1a2b3c4d${'0'.repeat(48)}9e8f7a6b:12`)).toBe('1a2b3c4d…9e8f7a6b:12');
  });

  it.each([[5, '5\u00a0sat/vB'], [0.1, '0.1\u00a0sat/vB'], [1.25, '1.25\u00a0sat/vB'], [2.5, '2.5\u00a0sat/vB'], [2.675, '2.68\u00a0sat/vB'], [0.14, '0.14\u00a0sat/vB']])(
    'formatFeeRateLabel(%p) = %p', (rate, expected) => {
      expect(formatFeeRateLabel(rate)).toBe(expected);
    });
});

describe('coinCardView', () => {
  it('a clean, recommended, picked, confirmed coin with a normal fee', () => {
    expect(coinCardView(coin(), opts())).toEqual({
      outpoint: KEY,
      amountLabel: '21\u00a0000\u00a0sats',
      badge: 'Recommended',
      feeLine: 'Fee\u00a0954\u00a0sats',
      outpointLine: SHORT,
      outpointTitle: KEY,
      contentLines: [{ text: 'Plain bitcoin', title: null, href: null }],
      disabledReason: null,
      statusNotes: [],
      picked: true,
      scanAction: null,
    });
  });

  it('names the change folded into the fee when the coin over-pays', () => {
    const view = coinCardView(coin(), opts({ fee: feeRow({ finalFeeSats: 1_200, absorbedSubDustSats: 246 }) }));
    expect(view.feeLine).toBe('Fee\u00a01\u00a0200\u00a0sats, including\u00a0246\u00a0sats of change too small to send back');
  });

  it('adds the fee in dollars after the sats when a USD rate is given', () => {
    const view = coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: { rate: 100_000, currency: 'USD' } }));
    expect(view.feeLine).toBe('Fee\u00a0954\u00a0sats\u00a0($0.95)');
  });

  it('puts the dollars on the fee and on the folded change', () => {
    const view = coinCardView(coin(), opts({ fee: feeRow({ finalFeeSats: 1_200, absorbedSubDustSats: 246 }), fiat: { rate: 100_000, currency: 'USD' } }));
    expect(view.feeLine).toBe('Fee\u00a01\u00a0200\u00a0sats\u00a0($1.20), including\u00a0246\u00a0sats\u00a0($0.25) of change too small to send back');
  });

  it('shows the fee in the currency the page shows, as formatFiatAmount writes it for the cost line', () => {
    const eur = { rate: 92_000, currency: 'EUR' };
    expect(coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: eur })).feeLine)
      .toBe(`Fee\u00a0954\u00a0sats\u00a0(${formatFiatAmount(954, eur.rate, eur)})`);
    expect(coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: eur })).feeLine).toBe('Fee\u00a0954\u00a0sats\u00a0(€0.88)');
    expect(coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: { ...eur, locale: 'de-DE' } })).feeLine)
      .toBe('Fee\u00a0954\u00a0sats\u00a0(0,88\u00a0€)');
    expect(coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: { rate: 15_000_000, currency: 'JPY' } })).feeLine)
      .toBe('Fee\u00a0954\u00a0sats\u00a0(¥143)');
  });

  it('values the coin itself, and an amount in the reason why it cannot be picked', () => {
    const fee = feeRow({
      finalFeeSats: null, vsize: null, absorbedSubDustSats: null, unavailableReason: 'It needs 230 sats.', unavailableReasonParts: ['It needs ', { sats: 230 }, '.'],
    });
    const seen = (fiat: CoinCardOptions['fiat']) => { const v = coinCardView(coin(), opts({ fee, fiat })); return [v.amountLabel, v.disabledReason]; };
    expect([seen({ rate: 100_000, currency: 'USD' }), seen(null)]).toEqual([
      ['21\u00a0000\u00a0sats\u00a0($21.00)', 'Can’t be picked: It needs 230\u00a0sats\u00a0($0.23).'],
      ['21\u00a0000\u00a0sats', 'Can’t be picked: It needs 230\u00a0sats.'],
    ]);
  });

  it('a rate changes only amounts: every other field of the card stays', () => {
    const c = coin({ bucket: 'assets', assets: detail({ inscriptionIds: [INSCRIPTION] }) });
    const rest = (fiat: CoinCardOptions['fiat']) => { const { amountLabel: _a, feeLine: _f, ...others } = coinCardView(c, opts({ fiat })); return others; };
    expect([1, 65_000, 1e9].map((rate) => rest({ rate, currency: 'USD' }))).toEqual([rest(null), rest(null), rest(null)]);
  });

  it('shows sats only without a rate', () => {
    expect(coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }), fiat: null })).feeLine).toBe('Fee\u00a0954\u00a0sats');
  });

  it('claims nothing about over-pay when the fold is not reported', () => {
    const view = coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }) }));
    expect(view.feeLine).toBe('Fee\u00a0954\u00a0sats');
  });

  it('has no fee line without a fee row, and the outpoint line always', () => {
    for (const fee of [null, undefined]) {
      const view = coinCardView(coin(), opts({ fee }));
      expect({ feeLine: view.feeLine, outpointLine: view.outpointLine }).toEqual({ feeLine: null, outpointLine: SHORT });
    }
  });

  describe('a coin that cannot fund the action', () => {
    const unavailable = feeRow({ finalFeeSats: null, vsize: null, absorbedSubDustSats: null });

    it('names the rate', () => {
      const view = coinCardView(coin(), opts({ fee: unavailable }));
      expect({ feeLine: view.feeLine, disabledReason: view.disabledReason })
        .toEqual({ feeLine: null, disabledReason: 'Can’t be picked: too small at\u00a05\u00a0sat/vB.' });
    });

    it('names a fractional rate', () => {
      expect(coinCardView(coin(), opts({ fee: unavailable, feeRate: 0.5 })).disabledReason)
        .toBe('Can’t be picked: too small at\u00a00.5\u00a0sat/vB.');
    });

    it('names the rate generically when it is not known', () => {
      expect(coinCardView(coin(), opts({ fee: unavailable, feeRate: null })).disabledReason)
        .toBe('Can’t be picked: too small at\u00a0this fee rate.');
    });

    it('puts the builder reason after the prefix when the builder worded it for the person', () => {
      const view = coinCardView(coin(), opts({ fee: { ...unavailable, unavailableReason: 'This sat needs a second coin.', unavailableReasonParts: ['This sat needs a second coin.'] } }));
      expect(view.disabledReason).toBe('Can’t be picked: This sat needs a second coin.');
    });

    it.each([
      'Funding insufficient: input=700, padding=0, commitOutput=1546, commitFee=0',
      'missing transactionHex for a legacy input',
      '{"code":-1}',
      '',
    ])('says in plain words that building failed, never the text of the error: %j', (thrown) => {
      const [fee] = resolveCandidateFees([coin()], { feeRatePerVbyte: 5, feeBudgetFor: () => 21_000, simulate: () => { throw new Error(thrown); } });
      expect({ kept: fee.unavailableReason, shown: coinCardView(coin(), opts({ fee })).disabledReason })
        .toEqual({ kept: thrown, shown: 'Can’t be picked: the transaction cannot be built with this coin.' });
    });
  });

  describe('badge', () => {
    it.each([
      ['auto', 'Recommended'],
      // A coin with assets is never "recommended" (maintainer's ruling).
      ['asset-notice', 'Best fit'],
      ['expert-required', 'Best fit, not picked'],
    ] as const)('%s on the recommended coin, nothing picked: %s', (status, badge) => {
      expect(coinCardView(coin(), opts({ pickedOutpoint: null, recommendation: { status, recommended: { txid: TXID, vout: 0 } } })).badge).toBe(badge);
    });

    it('"Recommended" stays on the recommended coin while another coin is picked', () => {
      expect(coinCardView(coin(), opts({ pickedOutpoint: `${OTHER}:0` })).badge).toBe('Recommended');
    });

    it('"Best fit" stays on an asset-notice coin while another coin is picked', () => {
      const rec = { status: 'asset-notice' as const, recommended: { txid: TXID, vout: 0 } };
      expect(coinCardView(coin(), opts({ recommendation: rec, pickedOutpoint: `${OTHER}:0` })).badge).toBe('Best fit');
    });

    it.each([
      ['another coin', `${OTHER}:0`],
      ['the best-fit coin itself', KEY],
    ])('"Best fit, not picked" goes away once %s is picked', (_name, picked) => {
      const rec = { status: 'expert-required' as const, recommended: { txid: TXID, vout: 0 } };
      expect(coinCardView(coin(), opts({ recommendation: rec, pickedOutpoint: picked })).badge).toBeNull();
    });

    it('none on another coin, none without a recommendation', () => {
      expect(coinCardView(coin(), opts({ recommendation: { status: 'auto', recommended: { txid: OTHER, vout: 0 } } })).badge).toBeNull();
      expect(coinCardView(coin(), opts({ recommendation: { status: 'auto', recommended: { txid: TXID, vout: 1 } } })).badge).toBeNull();
      expect(coinCardView(coin(), opts({ recommendation: { status: 'insufficient', recommended: null } })).badge).toBeNull();
      expect(coinCardView(coin(), opts({ recommendation: null })).badge).toBeNull();
    });
  });

  it('is not picked when another coin is', () => {
    expect(coinCardView(coin(), opts({ pickedOutpoint: `${OTHER}:0` })).picked).toBe(false);
    expect(coinCardView(coin(), opts({ pickedOutpoint: null })).picked).toBe(false);
  });

  describe('status notes', () => {
    it.each([
      ['an unconfirmed clean coin', coin({ status: { confirmed: false } }), ['Unconfirmed']],
      ['an unscanned coin', coin({ bucket: 'unscanned' }), ['Not scanned']],
      ['a coin being checked', coin({ bucket: 'scanning' }), ['Checking…']],
      ['an unconfirmed unscanned coin', coin({ bucket: 'unscanned', status: { confirmed: false } }), ['Unconfirmed', 'Not scanned']],
      ['a coin whose source says nothing about confirmation', coin({ status: undefined }), []],
    ])('%s', (_name, candidate, notes) => {
      expect(coinCardView(candidate, opts()).statusNotes).toEqual(notes);
    });

    it('an unscanned or scanning coin has no content line', () => {
      expect(coinCardView(coin({ bucket: 'unscanned' }), opts()).contentLines).toEqual([]);
      expect(coinCardView(coin({ bucket: 'scanning' }), opts()).contentLines).toEqual([]);
    });
  });

  describe('a coin of unknown or unnamed content stays pickable', () => {
    it('failed scan', () => {
      const view = coinCardView(coin({ bucket: 'failed' }), opts());
      expect({ contentLines: view.contentLines, disabledReason: view.disabledReason }).toEqual({
        contentLines: [{ text: 'What it carries could not be checked.', title: null, href: null }],
        disabledReason: null,
      });
    });

    it.each([
      ['no detail', undefined],
      ['a detail that names nothing', detail()],
    ])('assets with %s', (_name, assets) => {
      const view = coinCardView(coin({ bucket: 'assets', assets }), opts());
      expect({ contentLines: view.contentLines, disabledReason: view.disabledReason }).toEqual({
        contentLines: [{ text: 'It carries assets that could not be named.', title: null, href: null }],
        disabledReason: null,
      });
    });
  });

  it('names every rare sat on the coin, one line each, in coin order, each linked to its sat', () => {
    const lines = coinAssetLines(detail({
      rareSat: { sat: '10080000000000', block: 2016, rarity: 'rare' },
      rareSats: [
        { sat: '5000000000', offset: 4, block: 1, kind: 'uncommon' },
        { sat: '10080000000000', offset: 5, block: 2016, kind: 'rare' },
      ], moreRareSats: false,
    }));
    expect(lines.map(({ text, href }) => ({ text, href }))).toEqual([
      { text: 'Uncommon sat from block\u00a01', href: 'https://cat21.space/sat/5000000000' },
      { text: 'Rare sat from block\u00a02016', href: 'https://cat21.space/sat/10080000000000' },
    ]);
  });

  it('names every asset on the coin, one line each, in notice order', () => {
    const assets = detail({
      inscriptionIds: [INSCRIPTION],
      runeNames: ['UNCOMMON•GOODS'],
      catIds: [CAT_ID],
      cats: [{ catId: CAT_ID, number: 1385, sat: null }],
      catSat: 1_000_000,
      rareSat: { sat: '1234567', block: 73, rarity: 'uncommon' }, rareSats: [], moreRareSats: false, incomplete: false,
      runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: '⧉' } },
    });
    const view = coinCardView(coin({ bucket: 'assets', assets }), opts({
      runeEtchingTxid: (name) => (name === 'UNCOMMON•GOODS' ? OTHER : null),
    }));
    expect(view.contentLines).toEqual([
      {
        text: 'Inscription 6fb976ab…442799i0',
        title: INSCRIPTION,
        href: `https://ordpool.space/tx/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799?artifact=${INSCRIPTION}`,
        parts: { kind: 'inscription', label: 'Inscription', id: INSCRIPTION, short: '6fb976ab…442799i0' },
      },
      {
        text: 'Rune UNCOMMON•GOODS 1\u00a0⧉',
        title: 'Rune UNCOMMON•GOODS 1\u00a0⧉',
        href: `https://ordpool.space/tx/${OTHER}?artifact=UNCOMMON%E2%80%A2GOODS`,
        parts: { kind: 'rune', label: 'Rune UNCOMMON•GOODS 1\u00a0⧉', id: null, short: null },
      },
      {
        text: 'Cat\u00a0#1385', title: null, href: 'https://cat21.space/cat/1385',
        parts: { kind: 'cat', label: 'Cat\u00a0#1385', id: null, short: null },
      },
      {
        text: 'Uncommon sat from block\u00a073',
        title: 'Uncommon sat\u00a01234567\u00a0from block\u00a073',
        href: 'https://cat21.space/sat/1234567',
        parts: { kind: 'rare-sat', label: 'Uncommon sat from block\u00a073', id: null, short: null },
      },
    ]);
  });

  it.each([
    ['no balances reported', null],
    ['no entry for this rune', { 'OTHER•RUNE': { amount: '5', divisibility: 0, symbol: null } }],
  ])('a rune whose amount is not known (%s) says so, unlinked without an etching', (_name, runeBalances) => {
    expect(coinAssetLines(detail({ runeNames: ['DOG•GO•TO•THE•MOON'], runeBalances }))).toEqual([
      {
        text: 'Rune DOG•GO•TO•THE•MOON (amount unknown)', title: 'Rune DOG•GO•TO•THE•MOON (amount unknown)', href: null,
        parts: { kind: 'rune', label: 'Rune DOG•GO•TO•THE•MOON (amount unknown)', id: null, short: null },
      },
    ]);
  });

  it('a rune with divisibility shows its decimal amount and the fallback symbol', () => {
    const lines = coinAssetLines(detail({
      runeNames: ['TEST•RUNE'],
      runeBalances: { 'TEST•RUNE': { amount: '100000', divisibility: 2, symbol: null } },
    }));
    expect(lines[0].text).toBe('Rune TEST•RUNE 1000\u00a0¤');
  });

  it('a cat without a number: counted, linked to its sat when known, plain text otherwise; never by an id', () => {
    const unnumbered = { catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }] };
    expect(coinAssetLines(detail({ ...unnumbered, catSat: 42 }))).toEqual([
      { text: 'A cat, number unknown', title: 'A cat, number unknown, on sat\u00a042', href: 'https://cat21.space/sat/42', parts: ONE_UNNUMBERED_CAT_PARTS },
    ]);
    expect(coinAssetLines(detail({ ...unnumbered, catSat: null }))).toEqual([
      { text: 'A cat, number unknown', title: null, href: null, parts: ONE_UNNUMBERED_CAT_PARTS },
    ]);
  });

  it('two cats without a number are one line with their count', () => {
    const unnumbered = { catIds: [CAT_ID, D_CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }, { catId: D_CAT_ID, number: null, sat: null }] };
    expect(coinAssetLines(detail({ ...unnumbered, catSat: 42 }))).toEqual([
      {
        text: '2\u00a0cats, numbers unknown', title: '2\u00a0cats, numbers unknown, on sat\u00a042', href: 'https://cat21.space/sat/42',
        parts: { kind: 'cat', label: '2\u00a0cats, numbers unknown', id: null, short: null },
      },
    ]);
  });

  it('cat ids without the numbered list are read as unnumbered cats', () => {
    expect(coinAssetLines(detail({ catIds: [CAT_ID], cats: [], catSat: 7 }))).toEqual([
      { text: 'A cat, number unknown', title: 'A cat, number unknown, on sat\u00a07', href: 'https://cat21.space/sat/7', parts: ONE_UNNUMBERED_CAT_PARTS },
    ]);
  });

  // A cat has no inscription id (HQ FAMILY_UX): no cat line shows, links or
  // titles one, numbered or not, with or without its sat.
  it.each([
    ['numbered', { catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: 7, sat: null }], catSat: 42 }],
    ['unnumbered, sat known', { catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }], catSat: 42 }],
    ['unnumbered, sat unknown', { catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }], catSat: null }],
  ])('a %s cat line carries no inscription-style id anywhere', (_name, cats) => {
    const line = JSON.stringify(coinAssetLines(detail(cats)));
    expect(line).not.toMatch(/[0-9a-f]{6,}i\d/);
    expect(line).not.toContain(CAT_ID);
  });
});

// A surface tells an asset line from the others by `parts` alone, without
// knowing which buckets name assets (`namesAssets` is internal to the SDK).
describe('contentLines: parts mark exactly the asset lines', () => {
  it.each([
    ['a clean coin', coin({ bucket: 'clean' }), [['text', 'title', 'href']]],
    ['a failed scan', coin({ bucket: 'failed' }), [['text', 'title', 'href']]],
    ['assets that could not be named', coin({ bucket: 'assets', assets: detail() }), [['text', 'title', 'href']]],
    [
      'a coin with an inscription and a cat',
      coin({ bucket: 'assets', assets: detail({ inscriptionIds: [INSCRIPTION], catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: 7, sat: null }] }) }),
      [['text', 'title', 'href', 'parts'], ['text', 'title', 'href', 'parts']],
    ],
  ])('%s', (_name, candidate, keys) => {
    expect(coinCardView(candidate, opts()).contentLines.map((line) => Object.keys(line))).toEqual(keys);
  });
});

describe('coinAssetParts: each line with its identifier apart', () => {
  const allKinds = detail({
    inscriptionIds: [INSCRIPTION],
    runeNames: ['UNCOMMON•GOODS'],
    catIds: [CAT_ID, D_CAT_ID],
    cats: [{ catId: CAT_ID, number: 1385, sat: null }, { catId: D_CAT_ID, number: null, sat: null }],
    catSat: 42,
    rareSat: { sat: '1234567', block: 73, rarity: 'uncommon' }, rareSats: [], moreRareSats: false, incomplete: false,
  });

  it('splits an inscription into label, full id and short id; the other lines, cats included, carry none', () => {
    expect(coinAssetParts(allKinds).map(({ label, id, short }) => ({ label, id, short }))).toEqual([
      { label: 'Inscription', id: INSCRIPTION, short: '6fb976ab…442799i0' },
      { label: 'Rune UNCOMMON•GOODS (amount unknown)', id: null, short: null },
      { label: 'Cat\u00A0#1385', id: null, short: null },
      { label: 'A cat, number unknown', id: null, short: null },
      { label: 'Uncommon sat from block\u00A073', id: null, short: null },
    ]);
  });

  it('carries the same href and title as coinAssetLines, which joins label and short with a space', () => {
    const parts = coinAssetParts(allKinds);
    const lines = coinAssetLines(allKinds);
    expect(parts.map((p) => ({
      text: p.short === null ? p.label : `${p.label} ${p.short}`, title: p.title, href: p.href,
      parts: { kind: p.kind, label: p.label, id: p.id, short: p.short },
    }))).toEqual(lines);
    expect(lines.map((l) => l.text)).toEqual([
      'Inscription 6fb976ab…442799i0',
      'Rune UNCOMMON•GOODS (amount unknown)',
      'Cat\u00A0#1385',
      'A cat, number unknown',
      'Uncommon sat from block\u00A073',
    ]);
  });

  it('names each line\'s kind, so a cat\'s sat link and a rare sat\'s are told apart without reading the words', () => {
    const lines = coinAssetLines(allKinds);
    expect(lines.map((l) => [l.parts?.kind, l.href])).toEqual([
      ['inscription', `https://ordpool.space/tx/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799?artifact=${INSCRIPTION}`],
      ['rune', null],
      ['cat', 'https://cat21.space/cat/1385'],
      ['cat', 'https://cat21.space/sat/42'],
      ['rare-sat', 'https://cat21.space/sat/1234567'],
    ]);
  });

  it('reaches the wallet through /core and the sites through the main entry', () => {
    expect([core.coinAssetParts, main.coinAssetParts]).toEqual([coinAssetParts, coinAssetParts]);
  });
});

describe('linkFor', () => {
  const allKinds = detail({
    inscriptionIds: [INSCRIPTION],
    runeNames: ['UNCOMMON•GOODS'],
    catIds: [CAT_ID, D_CAT_ID],
    cats: [{ catId: CAT_ID, number: 1385, sat: null }, { catId: D_CAT_ID, number: null, sat: null }],
    catSat: 42,
    rareSat: { sat: '1234567', block: 73, rarity: 'uncommon' }, rareSats: [], moreRareSats: false, incomplete: false,
  });

  it('a custom linkFor is asked for every kind, with its ref, and its answer is the href', () => {
    const calls: string[] = [];
    const lines = coinAssetLines(allKinds, {
      linkFor: (kind, ref) => { calls.push(`${kind}:${ref}`); return `https://test.example/${kind}/${ref}`; },
    });
    expect({ calls, hrefs: lines.map((l) => l.href) }).toEqual({
      calls: [`inscription:${INSCRIPTION}`, 'rune:UNCOMMON•GOODS', 'cat:1385', 'sat:42', 'sat:1234567'],
      hrefs: [
        `https://test.example/inscription/${INSCRIPTION}`,
        'https://test.example/rune/UNCOMMON•GOODS',
        'https://test.example/cat/1385',
        'https://test.example/sat/42',
        'https://test.example/sat/1234567',
      ],
    });
  });

  it('null from linkFor means no link', () => {
    expect(coinAssetLines(allKinds, { linkFor: () => null }).map((l) => l.href)).toEqual([null, null, null, null, null]);
  });

  it('an unnumbered cat without a sat asks for no link at all', () => {
    const calls: string[] = [];
    const lines = coinAssetLines(detail({ catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: null, sat: null }] }), {
      linkFor: (kind, ref) => { calls.push(`${kind}:${ref}`); return `https://test.example/${kind}/${ref}`; },
    });
    expect({ calls, hrefs: lines.map((l) => l.href) }).toEqual({ calls: [], hrefs: [null] });
  });

  it('coinCardView passes it through', () => {
    const view = coinCardView(coin({ bucket: 'assets', assets: detail({ inscriptionIds: [INSCRIPTION] }) }), opts({ linkFor: () => 'https://x.example' }));
    expect(view.contentLines[0].href).toBe('https://x.example');
  });

  it('without linkFor the mainnet links stay as they are', () => {
    expect(coinAssetLines(allKinds, { runeEtchingTxid: () => OTHER }).map((l) => l.href)).toEqual([
      `https://ordpool.space/tx/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799?artifact=${INSCRIPTION}`,
      `https://ordpool.space/tx/${OTHER}?artifact=UNCOMMON%E2%80%A2GOODS`,
      'https://cat21.space/cat/1385',
      'https://cat21.space/sat/42',
      'https://cat21.space/sat/1234567',
    ]);
  });
});

describe('scanAction', () => {
  it.each([
    ['unscanned', { label: 'Check' }],
    ['failed', { label: 'Check again' }],
    ['scanning', null],
    ['clean', null],
    ['assets', null],
  ] as const)('%s: %p', (bucket, action) => {
    expect(coinCardView(coin({ bucket }), opts()).scanAction).toEqual(action);
  });

  it.each(['unscanned', 'failed'] as const)('%s but unavailable at the rate: no scan action, the reason stays', (bucket) => {
    const view = coinCardView(coin({ bucket }), opts({ fee: feeRow({ finalFeeSats: null, vsize: null, absorbedSubDustSats: null }) }));
    expect({ scanAction: view.scanAction, disabledReason: view.disabledReason })
      .toEqual({ scanAction: null, disabledReason: `Can\u2019t be picked: too small at${'\u00a0'}5${'\u00a0'}sat/vB.` });
  });
});

describe('expertRequiredListLine', () => {
  const named = { inscriptionIds: ['abc123i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};
  it.each([
    ['unnamed assets', { bucket: 'assets' as const }, 'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.'],
    ['a failed scan', { bucket: 'failed' as const }, 'What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.'],
    ['named assets', { bucket: 'assets' as const, assets: named }, 'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.'],
    ['many assets', { bucket: 'assets' as const, assets: { ...named, inscriptionIds: Array.from({ length: 11 }, (_, i) => `abc123i${i}`) } }, 'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.'],
  ])('expert-required on %s', (_name, recommended, line) => {
    expect(expertRequiredListLine({ status: 'expert-required', recommended, candidates: [recommended] })).toBe(line);
  });

  it.each(['auto', 'asset-notice', 'scanning', 'insufficient'] as const)('null on %s', (status) => {
    expect(expertRequiredListLine({ status, recommended: { bucket: 'failed' }, candidates: [] })).toBeNull();
  });

  describe('when the landing check refuses the coin pointed at outright', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ kind: 'inscription' as const, id: `abc123i${i}`, name: `Inscription abc123i${i}`, link: null }));
    const counts = [{ label: '12\u00a0inscriptions', kind: 'inscription' as const, items, complete: true }];
    const refused = (kind: 'hard' | 'confirm', code = 'funding-sat-unconfirmed') =>
      ({ bucket: 'assets' as const, assets: named, landingRefusal: { code, userMessage: 'This coin carries 12\u00a0inscriptions without a position.', userMessageCounts: counts, kind } });
    const plain = { bucket: 'clean' as const };

    it('and no other coin leads on: the reason with its list, never "Pick one"', () => {
      const rec = { status: 'expert-required' as const, recommended: refused('hard'), candidates: [refused('hard'), plain] };
      const text = 'This coin carries 12\u00a0inscriptions without a position. Send plain bitcoin to your payment address.';
      expect(expertRequiredListDetails(rec)).toEqual({ text, counts });
      expect(expertRequiredListLine(rec)).toBe(text);
    });

    it('and another coin only needs a checkbox: pick one', () => {
      expect(expertRequiredListLine({ status: 'expert-required', recommended: refused('hard'), candidates: [refused('hard'), refused('confirm')] }))
        .toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
    });

    it.each([
      ['its content is unknown', { ...refused('hard'), bucket: 'failed' as const, assets: undefined }],
      ['the check itself failed, whose message is technical', refused('hard', 'landing-check-failed')],
    ])('because %s: check again, never "pick one"', (_name, recommended) => {
      expect(expertRequiredListLine({ status: 'expert-required', recommended, candidates: [recommended] }))
        .toBe('What these coins carry could not be checked. Check again, or send plain bitcoin to your payment address.');
    });
  });

  describe('for a page without a checkbox for a coin whose assets it cannot list to the end', () => {
    const whole = { bucket: 'assets' as const, assets: named, landingRefusal: { code: 'funding-assets-leave', userMessage: 'Confirm it below to use this coin.', userMessageCounts: [], kind: 'confirm' as const } };
    const sentence = { text: 'The coin carries more than 1\u00a0000 rare sats.', counts: [] };
    const open = (s: typeof sentence | null) => ({ ...whole, landingRefusal: { ...whole.landingRefusal, openCount: { sentence: s } } });
    const line = (recommended: ReturnType<typeof open> | typeof whole, ...others: Array<ReturnType<typeof open> | typeof whole>) =>
      expertRequiredListLine({ status: 'expert-required', recommended, candidates: [recommended, ...others] }, { wholeListsOnly: true });
    const PICK = 'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.';

    it('such a coin is no way on, alone or beside another one like it', () => {
      const text = `${sentence.text} Send plain bitcoin to your payment address.`;
      expect([line(open(sentence)), line(open(sentence), open(null))]).toEqual([text, text]);
    });

    it('a coin the checkbox is offered for is one, recommended or not', () => {
      expect([line(whole), line(open(sentence), whole)]).toEqual([PICK, PICK]);
    });

    it('without a sentence for what the coin carries: it could not be checked, never the one that says to confirm', () => {
      expect(line(open(null))).toBe('What these coins carry could not be checked. Check again, or send plain bitcoin to your payment address.');
    });

    it('on a page that offers every checkbox the coin is a way on', () => {
      const rec = { status: 'expert-required' as const, recommended: open(sentence), candidates: [open(sentence)] };
      expect([expertRequiredListLine(rec), expertRequiredListLine(rec, {}), expertRequiredListLine(rec, { wholeListsOnly: false })]).toEqual([PICK, PICK, PICK]);
    });
  });

  it('null without a recommendation', () => {
    expect(expertRequiredListLine(null)).toBeNull();
    expect(expertRequiredListLine({ status: 'expert-required', recommended: null, candidates: [] })).toBeNull();
  });
});

describe('droppedPickLine', () => {
  it.each([
    ['gone', 'The coin you picked is no longer in the wallet, so it was replaced.'],
    ['below-requirement', 'The coin you picked no longer covers this action at this fee rate, so it was replaced.'],
    ['contents-changed', 'What the coin you picked carries has changed since you picked it, so your pick was set aside. Pick it again to pay with it as it is now.'],
    ['scan-failed', 'The coin you picked could not be checked just now, so your pick was set aside. Pick it again in a moment.'],
    ['not-scanned', 'What the coin you picked holds has not been checked yet, so it was replaced.'],
  ] as const)('%s', (reason, line) => {
    expect(droppedPickLine({ reason })).toBe(line);
  });

  it('null when the pick held', () => {
    expect(droppedPickLine(null)).toBeNull();
  });
});

describe('the coin list labels and the exports', () => {
  it('names the list', () => {
    expect({ title: COIN_LIST_TITLE, aria: COIN_LIST_ARIA_LABEL }).toEqual({ title: 'Pay from', aria: 'Funding coin' });
  });

  it('reaches the wallet through /core and the sites through the main entry', () => {
    for (const entry of [core, main]) {
      expect([entry.coinCardView, entry.droppedPickLine, entry.formatSatAmount, entry.coinAssetLines]).toEqual([
        coinCardView, droppedPickLine, formatSatAmount, coinAssetLines,
      ]);
    }
  });
});
