/**
 * @test-kind unit
 * Real:   recommendMultiInputFunding
 * Faked:  nothing; `covers` is a plain sum against a target, the caller's own check
 * Proves: a multi-input selection takes clean coins first, waits while a coin
 *         is unscanned, adds named-asset coins only when clean ones do not
 *         cover (a notice on a separate-payment-address wallet, a block on a
 *         one-address wallet), blocks on unnamed or unknown coins on every
 *         topology, and names every non-clean input it selected
 */
import { describe, expect, it } from '@jest/globals';

import { UtxoAssetDetail } from '../cat21-core/ports.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { AnnotatedFundingUtxo } from './funding-safety.js';
import { recommendMultiInputFunding } from './multi-input-funding.js';

const NAMED: UtxoAssetDetail = { inscriptionIds: ['0'.repeat(64) + 'i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};

let n = 0;
const coin = (value: number, bucket: UtxoScanBucket, assets?: UtxoAssetDetail): AnnotatedFundingUtxo => ({
  txid: (n++).toString(16).padStart(64, '0'),
  vout: 0,
  value,
  bucket,
  ...(assets ? { assets } : {}),
});
/** The selection pays `target` when its values sum to at least that. */
const sumCovers = (target: number) => (selected: ReadonlyArray<AnnotatedFundingUtxo>) =>
  selected.reduce((s, c) => s + c.value, 0) >= target;
const values = (coins: ReadonlyArray<AnnotatedFundingUtxo>) => coins.map((c) => c.value);

describe('recommendMultiInputFunding', () => {
  it('auto: clean coins, largest first, stop at the first prefix that covers', () => {
    const r = recommendMultiInputFunding(
      [coin(1_000, 'clean'), coin(5_000, 'clean'), coin(3_000, 'clean'), coin(50_000, 'assets', NAMED)],
      sumCovers(7_000),
      'separate-payment-address',
    );
    expect(r.status).toBe('auto');
    expect(values(r.inputs)).toEqual([5_000, 3_000]);
    expect(r.assetInputs).toEqual([]);
    expect(r.cause).toBeNull();
  });

  it('asset-notice on a separate-payment-address wallet: all clean coins, then the named-asset coin, which is named', () => {
    const asset = coin(4_000, 'assets', NAMED);
    const r = recommendMultiInputFunding(
      [coin(2_000, 'clean'), asset, coin(1_000, 'clean')],
      sumCovers(6_000),
      'separate-payment-address',
    );
    expect(r.status).toBe('asset-notice');
    expect(values(r.inputs)).toEqual([2_000, 1_000, 4_000]);
    expect(r.assetInputs).toEqual([asset]);
    expect(r.assetInputs[0].assets).toBe(NAMED);
    expect(r.cause).toBe('named-assets');
  });

  it('the same coins block on a one-address wallet, and when no topology is passed', () => {
    const pool = [coin(2_000, 'clean'), coin(4_000, 'assets', NAMED)];
    for (const r of [
      recommendMultiInputFunding(pool, sumCovers(6_000), 'one-address-for-everything'),
      recommendMultiInputFunding(pool, sumCovers(6_000)),
    ]) {
      expect(r.status).toBe('expert-required');
      expect(r.cause).toBe('named-assets');
      expect(values(r.assetInputs)).toEqual([4_000]);
    }
  });

  it('adds only as many named-asset coins as needed, largest first', () => {
    const r = recommendMultiInputFunding(
      [coin(1_000, 'clean'), coin(3_000, 'assets', NAMED), coin(9_000, 'assets', NAMED), coin(2_000, 'assets', NAMED)],
      sumCovers(8_000),
      'separate-payment-address',
    );
    expect(values(r.inputs)).toEqual([1_000, 9_000]);
    expect(values(r.assetInputs)).toEqual([9_000]);
  });

  it('scanning while clean coins do not cover and a coin is not scanned yet, even if an asset coin would cover', () => {
    for (const pending of ['unscanned', 'scanning'] as const) {
      const r = recommendMultiInputFunding(
        [coin(1_000, 'clean'), coin(1_000, pending), coin(9_000, 'assets', NAMED)],
        sumCovers(5_000),
        'separate-payment-address',
      );
      expect(r.status).toBe('scanning');
      expect(r.inputs).toEqual([]);
    }
  });

  it('a pending coin is never selected, even when it would complete the clean cover', () => {
    const r = recommendMultiInputFunding([coin(3_000, 'clean'), coin(3_000, 'scanning')], sumCovers(5_000));
    expect(r.status).toBe('scanning');
    expect(r.inputs).toEqual([]);
  });

  it('a pending coin does not hold back an answer the clean coins already give', () => {
    const r = recommendMultiInputFunding([coin(9_000, 'clean'), coin(1_000, 'scanning')], sumCovers(5_000));
    expect(r.status).toBe('auto');
  });

  it('unnamed-asset coins block on a separate-payment-address wallet, cause unnamed-assets', () => {
    const r = recommendMultiInputFunding(
      [coin(2_000, 'clean'), coin(4_000, 'assets')],
      sumCovers(6_000),
      'separate-payment-address',
    );
    expect(r.status).toBe('expert-required');
    expect(r.cause).toBe('unnamed-assets');
    expect(values(r.assetInputs)).toEqual([4_000]);
  });

  it('a failed-scan coin in the selection makes the cause unknown-content; the small asset coins stay out', () => {
    const r = recommendMultiInputFunding(
      [coin(9_000, 'failed'), coin(1_000, 'assets', NAMED), coin(1_000, 'assets'), coin(1_000, 'clean')],
      sumCovers(5_000),
      'separate-payment-address',
    );
    expect(r.status).toBe('expert-required');
    expect(r.cause).toBe('unknown-content');
    expect(r.inputs.map((c) => c.bucket)).toEqual(['clean', 'failed']);
    expect(r.assetInputs.map((c) => c.bucket)).toEqual(['failed']);
  });

  it('when the non-clean coins needed are named and unnamed, the cause is unnamed-assets', () => {
    const r = recommendMultiInputFunding(
      [coin(1_000, 'clean'), coin(3_000, 'assets', NAMED), coin(2_000, 'assets'), coin(500, 'failed')],
      sumCovers(6_000),
      'separate-payment-address',
    );
    expect(r.inputs.map((c) => c.value)).toEqual([1_000, 3_000, 2_000]);
    expect(r.cause).toBe('unnamed-assets');
  });

  it('takes the fewest non-clean coins: clean plus the one big unnamed coin, not every named coin first', () => {
    // The reviewer's case: clean 1000, inscriptions A and B at 5000 each, an
    // unnamed-asset coin U at 100000, target 50000. clean + U covers.
    const clean = coin(1_000, 'clean');
    const a = coin(5_000, 'assets', NAMED);
    const b = coin(5_000, 'assets', NAMED);
    const u = coin(100_000, 'assets');
    const r = recommendMultiInputFunding([clean, a, b, u], sumCovers(50_000), 'separate-payment-address');
    expect(r.status).toBe('expert-required');
    expect(r.inputs).toEqual([clean, u]);
    expect(r.assetInputs).toEqual([u]);
    expect(r.cause).toBe('unnamed-assets');
  });

  it('an outpoint listed twice counts once', () => {
    const c = coin(3_000, 'clean');
    const r = recommendMultiInputFunding([c, { ...c }, coin(1_000, 'clean')], sumCovers(5_000));
    expect(r.status).toBe('insufficient');
  });

  it('an outpoint listed twice with different scan answers throws', () => {
    const c = coin(3_000, 'clean');
    expect(() => recommendMultiInputFunding([c, { ...c, bucket: 'assets', assets: NAMED }], sumCovers(1_000)))
      .toThrow(`recommendMultiInputFunding: ${c.txid}:0 is listed twice with different scan answers`);
  });

  it('insufficient when every coin together does not cover, and for an empty wallet', () => {
    expect(recommendMultiInputFunding([coin(1_000, 'clean'), coin(1_000, 'assets', NAMED)], sumCovers(5_000)).status).toBe('insufficient');
    const empty = recommendMultiInputFunding([], () => true);
    expect(empty.status).toBe('insufficient');
    expect(empty.inputs).toEqual([]);
  });

  it('passes `covers` the growing selection and returns the full candidate list', () => {
    const seen: number[][] = [];
    const pool = [coin(1_000, 'clean'), coin(3_000, 'clean')];
    const r = recommendMultiInputFunding(pool, (s) => {
      seen.push(values(s));
      return s.length === 2;
    });
    expect(seen).toEqual([[3_000], [3_000, 1_000]]);
    expect(r.candidates).toBe(pool);
  });
});
