/**
 * @test-kind unit
 * Real:   coinCardView, coinAssetLines, droppedPickLine, formatSatAmount,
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
import { UtxoAssetDetail } from '../cat21-core/ports.js';
import { formatSatAmount } from '../format/mempool-format.js';
import { CandidateFeeRow } from './candidate-fees.js';
import {
  COIN_LIST_ARIA_LABEL,
  COIN_LIST_TITLE,
  coinAssetLines,
  CoinCardCandidate,
  CoinCardOptions,
  coinCardView,
  droppedPickLine,
  formatFeeRateLabel,
  shortenIdentifier,
} from './coin-card.js';

const TXID = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const KEY = `${TXID}:0`;
const SHORT = 'aaaaaaaa…aaaaaaaa:0';
const INSCRIPTION = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';
const CAT_ID = `${'c'.repeat(64)}i0`;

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
  ...over,
});
const detail = (over: Partial<UtxoAssetDetail> = {}): UtxoAssetDetail => ({
  inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, ...over,
});

describe('number and identifier formatting', () => {
  it.each([
    [21_000, '21 000 sat'],
    [1_583, '1 583 sat'],
    [546, '546 sat'],
    [1_234_567n, '1 234 567 sat'],
  ])('formatSatAmount(%p) = %p', (sats, expected) => {
    expect(formatSatAmount(sats)).toBe(expected);
  });

  it('shortens to 8 + 8 around one ellipsis and leaves a short value whole', () => {
    expect(shortenIdentifier(INSCRIPTION)).toBe('6fb976ab…442799i0');
    expect(shortenIdentifier('a'.repeat(16))).toBe('a'.repeat(16));
    expect(shortenIdentifier('a'.repeat(17))).toBe('aaaaaaaa…aaaaaaaa');
  });

  it.each([[5, '5 sat/vB'], [0.1, '0.1 sat/vB'], [1.25, '1.25 sat/vB'], [2.5, '2.5 sat/vB']])(
    'formatFeeRateLabel(%p) = %p', (rate, expected) => {
      expect(formatFeeRateLabel(rate)).toBe(expected);
    });
});

describe('coinCardView', () => {
  it('a clean, recommended, picked, confirmed coin with a normal fee', () => {
    expect(coinCardView(coin(), opts())).toEqual({
      outpoint: KEY,
      amountLabel: '21 000 sat',
      badge: 'Recommended',
      metaLine: `Fee 954 sat · ${SHORT}`,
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
    expect(view.metaLine).toBe(`Fee 1 200 sat, including 246 sat of change too small to send back · ${SHORT}`);
  });

  it('claims nothing about over-pay when the fold is not reported', () => {
    const view = coinCardView(coin(), opts({ fee: feeRow({ absorbedSubDustSats: null }) }));
    expect(view.metaLine).toBe(`Fee 954 sat · ${SHORT}`);
  });

  it('shows the outpoint alone without a fee row', () => {
    expect(coinCardView(coin(), opts({ fee: null })).metaLine).toBe(SHORT);
    expect(coinCardView(coin(), opts({ fee: undefined })).metaLine).toBe(SHORT);
  });

  describe('a coin that cannot fund the action', () => {
    const unavailable = feeRow({ finalFeeSats: null, vsize: null, absorbedSubDustSats: null });

    it('names the rate', () => {
      const view = coinCardView(coin(), opts({ fee: unavailable }));
      expect({ metaLine: view.metaLine, disabledReason: view.disabledReason })
        .toEqual({ metaLine: SHORT, disabledReason: 'Can’t be picked: too small at 5 sat/vB.' });
    });

    it('names a fractional rate', () => {
      expect(coinCardView(coin(), opts({ fee: unavailable, feeRate: 0.5 })).disabledReason)
        .toBe('Can’t be picked: too small at 0.5 sat/vB.');
    });

    it('names the rate generically when it is not known', () => {
      expect(coinCardView(coin(), opts({ fee: unavailable, feeRate: null })).disabledReason)
        .toBe('Can’t be picked: too small at this fee rate.');
    });

    it('puts the builder reason after the prefix when the builder refused the coin', () => {
      const view = coinCardView(coin(), opts({ fee: { ...unavailable, unavailableReason: 'script type not supported' } }));
      expect(view.disabledReason).toBe('Can’t be picked: script type not supported');
    });
  });

  describe('badge', () => {
    it.each([
      ['auto', 'Recommended'],
      ['asset-notice', 'Recommended'],
      ['expert-required', 'Best fit, not picked'],
    ] as const)('%s on the recommended coin, nothing picked: %s', (status, badge) => {
      expect(coinCardView(coin(), opts({ pickedOutpoint: null, recommendation: { status, recommended: { txid: TXID, vout: 0 } } })).badge).toBe(badge);
    });

    it('"Recommended" stays on the recommended coin while another coin is picked', () => {
      expect(coinCardView(coin(), opts({ pickedOutpoint: `${OTHER}:0` })).badge).toBe('Recommended');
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

  it('names every asset on the coin, one line each, in notice order', () => {
    const assets = detail({
      inscriptionIds: [INSCRIPTION],
      runeNames: ['UNCOMMON•GOODS'],
      catIds: [CAT_ID],
      cats: [{ id: CAT_ID, number: 1385 }],
      catSat: 1_000_000,
      rareSat: { sat: '1234567', block: 73, rarity: 'uncommon' },
    });
    const view = coinCardView(coin({ bucket: 'assets', assets }), opts({
      runeBalances: { 'UNCOMMON•GOODS': { amount: 1, divisibility: 0, symbol: '⧉' } },
      runeEtchingTxid: (name) => (name === 'UNCOMMON•GOODS' ? OTHER : null),
    }));
    expect(view.contentLines).toEqual([
      {
        text: 'Inscription 6fb976ab…442799i0',
        title: INSCRIPTION,
        href: `https://ordpool.space/tx/6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799?artifact=${INSCRIPTION}`,
      },
      {
        text: 'Rune UNCOMMON•GOODS 1\u00a0⧉',
        title: 'Rune UNCOMMON•GOODS 1\u00a0⧉',
        href: `https://ordpool.space/tx/${OTHER}?artifact=UNCOMMON%E2%80%A2GOODS`,
      },
      { text: 'Cat #1385', title: CAT_ID, href: 'https://cat21.space/cat/1385' },
      {
        text: 'Rare sat · uncommon · block 73',
        title: 'uncommon · sat 1234567 · block 73',
        href: 'https://cat21.space/sat/1234567',
      },
    ]);
  });

  it('a rune without a known balance or etching is its bare name, unlinked', () => {
    expect(coinAssetLines(detail({ runeNames: ['DOG•GO•TO•THE•MOON'] }))).toEqual([
      { text: 'Rune DOG•GO•TO•THE•MOON', title: 'Rune DOG•GO•TO•THE•MOON', href: null },
    ]);
  });

  it('a balance that is not a pile leaves the bare name', () => {
    expect(coinAssetLines(detail({ runeNames: ['X'] }), { runeBalances: { X: { amount: 1.5, divisibility: 0 } } })[0].text)
      .toBe('Rune X');
  });

  it('a cat without a number: "Cat" and the short id, linked to its sat when known, else to its inscription', () => {
    const unnumbered = { catIds: [CAT_ID], cats: [{ id: CAT_ID, number: null }] };
    expect(coinAssetLines(detail({ ...unnumbered, catSat: 42 }))).toEqual([
      { text: 'Cat cccccccc…cccccci0', title: CAT_ID, href: 'https://cat21.space/sat/42' },
    ]);
    expect(coinAssetLines(detail({ ...unnumbered, catSat: null }))).toEqual([
      { text: 'Cat cccccccc…cccccci0', title: CAT_ID, href: `https://ordpool.space/tx/${'c'.repeat(64)}?artifact=${CAT_ID}` },
    ]);
  });

  it('cat ids without the numbered list are read as unnumbered cats', () => {
    expect(coinAssetLines(detail({ catIds: [CAT_ID], cats: [], catSat: 7 }))).toEqual([
      { text: 'Cat cccccccc…cccccci0', title: CAT_ID, href: 'https://cat21.space/sat/7' },
    ]);
  });
});

describe('linkFor', () => {
  const allKinds = detail({
    inscriptionIds: [INSCRIPTION],
    runeNames: ['UNCOMMON•GOODS'],
    catIds: [CAT_ID, `${'d'.repeat(64)}i0`],
    cats: [{ id: CAT_ID, number: 1385 }, { id: `${'d'.repeat(64)}i0`, number: null }],
    catSat: 42,
    rareSat: { sat: '1234567', block: 73, rarity: 'uncommon' },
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

  it('an unnumbered cat without a sat asks for its inscription', () => {
    const calls: string[] = [];
    coinAssetLines(detail({ catIds: [CAT_ID], cats: [{ id: CAT_ID, number: null }] }), {
      linkFor: (kind, ref) => { calls.push(`${kind}:${ref}`); return null; },
    });
    expect(calls).toEqual([`inscription:${CAT_ID}`]);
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
});

describe('droppedPickLine', () => {
  it.each([
    ['gone', 'The coin you picked is no longer in the wallet, so it was replaced.'],
    ['below-requirement', 'The coin you picked no longer covers this action at this fee rate, so it was replaced.'],
    ['contents-changed', 'The coin you picked now carries something it did not when you picked it, so it was replaced.'],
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
