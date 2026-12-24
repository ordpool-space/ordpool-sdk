/**
 * @test-kind unit
 * Real:   coinCardView, coinAssetLines, fundingNoticeView, droppedPickLine,
 *         formatSatAmount, formatFeeRateLabel, walletPickerView
 * Faked:  nothing
 * Proves: every string these display functions produce, across their states,
 *         keeps a number on one line with its unit or word (U+00A0, never an
 *         ordinary space next to a digit) and contains neither a middle dot
 *         (U+00B7) nor an em dash. A name or an identifier is not a number:
 *         an asset word and its shortened id or rune name, and a rune name
 *         and its amount, sit apart on an ordinary space so a narrow card can
 *         break there. Rune names, shortened ids and wallet product names are
 *         taken out of the digit check; the glyph check still reads the
 *         wallet names.
 */
import { describe, expect, it } from '@jest/globals';

import { UtxoAssetDetail } from '../cat21-core/ports.js';
import { formatSatAmount } from '../format/mempool-format.js';
import { WalletPlatform } from '../wallet/wallet-capabilities.js';
import { walletPickerView } from '../wallet/wallet-picker.js';
import { CandidateFeeRow } from './candidate-fees.js';
import { CoinCardCandidate, coinCardView, droppedPickLine, expertRequiredListLine, formatFeeRateLabel } from './coin-card.js';
import { fundingNoticeView } from './funding-notice-view.js';
import { FundingRecommendationStatus } from './funding-safety.js';
import { parseCatId } from '../cat21-core/cat-id.js';

const TXID = '1a2b3c4d'.repeat(8);
const RUNES = ['UNCOMMON•GOODS', 'DOG•GO•TO•THE•MOON'];
const ASSETS: UtxoAssetDetail = {
  inscriptionIds: [`${'6f'.repeat(32)}i0`, `${'9'.repeat(64)}i12`],
  runeNames: RUNES,
  runeBalances: { 'UNCOMMON•GOODS': { amount: '123456789', divisibility: 2, symbol: '⧉' } },
  catIds: [parseCatId('7'.repeat(64)), parseCatId('8'.repeat(64))],
  cats: [{ catId: parseCatId('7'.repeat(64)), number: 1385, sat: null }, { catId: parseCatId('8'.repeat(64)), number: null, sat: null }],
  catSat: 1_234_567_890,
  rareSat: { sat: '1234567890', block: 6, rarity: 'uncommon' }, rareSats: [], moreRareSats: false, incomplete: false,
};

const fees: (CandidateFeeRow | null)[] = [
  null,
  { txid: TXID, vout: 1, finalFeeSats: 1_234_567, vsize: 190, absorbedSubDustSats: 0 },
  { txid: TXID, vout: 1, finalFeeSats: 1_200, vsize: 190, absorbedSubDustSats: 246 },
  { txid: TXID, vout: 1, finalFeeSats: 954, vsize: 190, absorbedSubDustSats: null },
  { txid: TXID, vout: 1, finalFeeSats: null, vsize: null, absorbedSubDustSats: null },
];
const candidates: CoinCardCandidate[] = (['clean', 'assets', 'failed', 'unscanned', 'scanning'] as const).flatMap((bucket) =>
  [true, false].map((confirmed) => ({
    txid: TXID, vout: 1, value: 198_689, bucket, status: { confirmed },
    ...(bucket === 'assets' ? { assets: ASSETS } : {}),
  })));
const statuses: FundingRecommendationStatus[] = ['auto', 'asset-notice', 'expert-required', 'scanning', 'insufficient'];

/** Every display string the functions produce over these states, and the wallet names among them. */
function allStrings(): { strings: string[]; walletNames: string[] } {
  const out: string[] = [];
  const walletNames: string[] = [];
  for (const sats of [0, 7, 546, 1_583, 21_000, 198_689, 1_234_567_890]) out.push(formatSatAmount(sats));
  for (const rate of [0.1, 1, 5, 12.5, 1_000]) out.push(formatFeeRateLabel(rate));
  for (const candidate of candidates) {
    for (const fee of fees) {
      for (const status of statuses) {
        for (const feeRate of [null, 5, 0.5, 1_000]) {
          const v = coinCardView(candidate, {
            feeRate, fee, pickedOutpoint: null, fiat: { rate: 65_000, currency: 'USD' },
            recommendation: { status, recommended: { txid: TXID, vout: 1 } },
          });
          out.push(v.amountLabel, v.outpointLine, ...v.statusNotes);
          if (v.badge) out.push(v.badge);
          if (v.feeLine) out.push(v.feeLine);
          if (v.disabledReason) out.push(v.disabledReason);
          if (v.scanAction) out.push(v.scanAction.label);
          for (const l of v.contentLines) out.push(l.text, ...(l.title ? [l.title] : []));
        }
      }
    }
    for (const topology of [undefined, 'separate-payment-address', 'one-address-for-everything'] as const) {
      for (const status of ['asset-notice', 'expert-required'] as const) {
        const n = fundingNoticeView(candidate, { status, topology });
        if (n) out.push(n.heading, n.sentence, ...(n.layoutLine ? [n.layoutLine] : []), ...n.assetLines.flatMap((l) => [l.text, l.title ?? '']));
      }
    }
  }
  for (const reason of ['gone', 'below-requirement', 'contents-changed', 'scan-failed', 'not-scanned'] as const) out.push(droppedPickLine({ reason }) ?? '');
  for (const candidate of candidates) out.push(expertRequiredListLine({ status: 'expert-required', recommended: candidate, candidates }) ?? '');
  for (const platform of [WalletPlatform.Desktop, WalletPlatform.Mobile]) {
    const v = walletPickerView({ platform, currentUrl: 'https://cat21.space/cat/42' });
    out.push(...(v.noWalletLine ? [v.noWalletLine] : []), ...(v.otherPlatform ? [v.otherPlatform.heading] : []));
    for (const r of [...v.here, ...(v.otherPlatform?.rows ?? [])]) { walletNames.push(r.label); out.push(r.actionLabel); }
  }
  // Rune names are data; their own spacer is not ours to judge. A shortened
  // id is one unbreakable piece of hex that may start with a digit.
  const strings = out.filter((s) => s !== '')
    .map((s) => RUNES.reduce((acc, name) => acc.split(name).join('RUNE'), s))
    .map((s) => s.replace(/[0-9a-z]{8}\u2026[0-9a-z]{8}/g, 'ID'));
  return { strings, walletNames };
}

describe('SDK display strings', () => {
  const { strings, walletNames } = allStrings();

  it('cover many states', () => {
    expect(strings.length).toBeGreaterThan(1_000);
  });

  it('never put an ordinary space next to a digit, except a rune amount after its name', () => {
    expect(strings.filter((s) => /\d |(?<!RUNE) \d/.test(s))).toEqual([]);
  });

  it('set an asset line in one of its shapes: a number on U+00A0, a name or an id on an ordinary space, a cat never by an id', () => {
    const assetLines = strings.filter((x) => /^(Inscription|Rune|Cat|A cat|\d+\u00a0cats)\b/.test(x));
    const shapes = [
      /^Inscription ID$/,
      /^A cat, number unknown$/,
      /^A cat, number unknown, on sat\u00a0\d+$/,
      /^Cat\u00a0#\d+$/,
      /^Rune RUNE \(amount unknown\)$/,
      /^Rune RUNE [\d.\u00a0]+\u00a0\S+$/,
    ];
    expect(shapes.map((shape) => assetLines.some((x) => shape.test(x)))).toEqual(shapes.map(() => true));
    expect(assetLines.filter((x) => !shapes.some((shape) => shape.test(x)))).toEqual([]);
  });

  it('never use a middle dot or an em dash', () => {
    expect([...strings, ...walletNames].filter((s) => /[\u00b7\u2014]/.test(s))).toEqual([]);
  });

  it('write the thousands groups and the unit gap of a sat amount as U+00A0', () => {
    expect(formatSatAmount(198_689)).toBe('198\u00a0689\u00a0sats');
  });
});
