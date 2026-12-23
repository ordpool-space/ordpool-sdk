import { describe, expect, it } from '@jest/globals';

import { ContentScanPort, UtxoClassification } from './ports.js';
import { describeFundingPick, pinContentHeld, resolveFundingPick, selectFunding } from './select-funding.js';
import type { UtxoAssetDetail } from './ports.js';
import { expertRequiredCause, expertRequiredMessage } from '../cat21-fee/funding-safety.js';
import { parseCatId } from './cat-id.js';

const CAT_DE = parseCatId('de'.repeat(32));

// A plain NODE unit test — no jsdom. That the framework-agnostic
// core selection is testable this way is the whole point of the migration.

const u = (id: string, value: number, vout = 0) => ({
  txid: id.repeat(64).slice(0, 64),
  vout,
  value,
});
const op = (x: { txid: string; vout: number }) => `${x.txid}:${x.vout}`;

/**
 * A `has-assets` verdict that NAMES what it found. Only such a coin may stand
 * behind a notice; a bare `'has-assets'` blocks on every topology.
 */
const named: UtxoClassification = {
  verdict: 'has-assets',
  assets: { inscriptionIds: ['abc123i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false},
};

/** Fake ContentScanPort: map outpoint -> verdict, or 'reject' to fail the scan. */
function fakeScan(verdicts: Record<string, UtxoClassification | 'reject'>): {
  port: ContentScanPort;
  scanned: string[];
} {
  const scanned: string[] = [];
  const port: ContentScanPort = {
    classify: async (outpoint) => {
      scanned.push(outpoint);
      const v = verdicts[outpoint] ?? 'clean';
      if (v === 'reject') throw new Error('scan failed');
      return v;
    },
  };
  return { port, scanned };
}

describe('selectFunding (framework-agnostic content-checked selection)', () => {
  it('AUTO: a clean covering coin is auto-selected (best-fit clean)', async () => {
    const utxos = [u('a', 50_000), u('b', 3_000)];
    const { port } = fakeScan({ [op(utxos[0])]: 'clean', [op(utxos[1])]: 'clean' });

    const rec = await selectFunding(utxos, 2_000, port);

    expect(rec.status).toBe('auto');
    expect(rec.recommended?.value).toBe(3_000); // smallest covering clean
  });

  it('force-scans every COVERING candidate regardless of size, skips non-covering', async () => {
    const utxos = [u('a', 5_000_000), u('b', 100)];
    const { port, scanned } = fakeScan({ [op(utxos[0])]: 'clean' });

    await selectFunding(utxos, 2_000, port);

    expect(scanned).toContain(op(utxos[0])); // the large covering coin WAS scanned
    expect(scanned).not.toContain(op(utxos[1])); // the non-covering coin was not
  });

  it('EXPERT-REQUIRED: only an asset coin covers -> recommend best-fit, flag it', async () => {
    const utxos = [u('a', 50_000)];
    const { port } = fakeScan({ [op(utxos[0])]: 'has-assets' });

    const rec = await selectFunding(utxos, 2_000, port);

    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.value).toBe(50_000);
    expect(rec.recommended?.bucket).toBe('assets');
  });

  it('never auto-spends the tighter ASSET coin when a clean coin also covers', async () => {
    const utxos = [u('a', 2_500), u('b', 40_000)]; // 2_500 is the tightest fit but carries assets
    const { port } = fakeScan({ [op(utxos[0])]: 'has-assets', [op(utxos[1])]: 'clean' });

    const rec = await selectFunding(utxos, 2_000, port);

    expect(rec.status).toBe('auto');
    expect(rec.recommended?.value).toBe(40_000);
    expect(rec.recommended?.bucket).toBe('clean');
  });

  it('a covering coin whose scan FAILS becomes `failed`, never auto-spent', async () => {
    const utxos = [u('a', 50_000)];
    const { port } = fakeScan({ [op(utxos[0])]: 'reject' });

    const rec = await selectFunding(utxos, 2_000, port);

    expect(rec.status).toBe('expert-required'); // failed-only covering => not auto
    expect(rec.recommended?.bucket).toBe('failed');
  });

  it('INSUFFICIENT when nothing covers; no scans triggered', async () => {
    const utxos = [u('a', 500), u('b', 1_000)];
    const { port, scanned } = fakeScan({});

    const rec = await selectFunding(utxos, 2_000, port);

    expect(rec.status).toBe('insufficient');
    expect(scanned.length).toBe(0);
  });

  it('a non-positive target -> insufficient, no scans', async () => {
    const utxos = [u('a', 50_000)];
    const { port, scanned } = fakeScan({});

    const rec = await selectFunding(utxos, 0, port);

    expect(rec.status).toBe('insufficient');
    expect(scanned.length).toBe(0);
  });
});

describe('the wallet topology decides whether a dirty-only wallet proceeds or blocks', () => {
  // The same pool, the same risk, two wallets. Only the obstruction differs.
  const dirtyOnly = [u('a', 200), u('b', 9_000)];
  const verdicts = { [op(u('b', 9_000))]: named };

  it('a separate-payment-address wallet PROCEEDS on the dirty coin, with a notice', async () => {
    const { port } = fakeScan(verdicts);
    const rec = await selectFunding(dirtyOnly, 2_000, port, undefined, 'separate-payment-address');
    expect(rec.status).toBe('asset-notice');
    // The half that makes it a notice and not a wall: a coin comes back.
    expect(resolveFundingPick(rec, 2_000)?.value).toBe(9_000);
  });

  it('a one-address wallet BLOCKS until the user overrides in expert mode', async () => {
    const { port } = fakeScan(verdicts);
    const rec = await selectFunding(dirtyOnly, 2_000, port, undefined, 'one-address-for-everything');
    expect(rec.status).toBe('expert-required');
    expect(resolveFundingPick(rec, 2_000)).toBeNull();
  });

  it('the one-address block is lifted by an EXPLICIT expert-mode pick', async () => {
    const { port } = fakeScan(verdicts);
    const rec = await selectFunding(dirtyOnly, 2_000, port, undefined, 'one-address-for-everything');
    // They were shown what sits on it and chose it anyway. Their call.
    const shown = rec.candidates.find((c) => c.txid === u('b', 9_000).txid)!;
    const chosen = resolveFundingPick(rec, 2_000, { txid: shown.txid, vout: 0, bucket: shown.bucket, assets: shown.assets });
    expect(chosen?.value).toBe(9_000);
    expect(chosen?.bucket).toBe('assets');
  });

  it('omitting the topology blocks, so an un-migrated caller over-blocks', async () => {
    const { port } = fakeScan(verdicts);
    const rec = await selectFunding(dirtyOnly, 2_000, port);
    expect(rec.status).toBe('expert-required');
    expect(resolveFundingPick(rec, 2_000)).toBeNull();
  });

  it('a clean coin still wins silently on either wallet', async () => {
    const pool = [u('c', 10_000), u('b', 9_000)];
    for (const topology of ['separate-payment-address', 'one-address-for-everything'] as const) {
      const { port } = fakeScan(verdicts);
      const rec = await selectFunding(pool, 2_000, port, undefined, topology);
      expect(rec.status).toBe('auto');
      expect(resolveFundingPick(rec, 2_000)?.value).toBe(10_000);
    }
  });

  it('never proceeds while a covering coin is still being scanned', async () => {
    const { port } = fakeScan({ [op(u('b', 9_000))]: named, [op(u('d', 20_000))]: 'reject' });
    const rec = await selectFunding(
      [u('b', 9_000), u('d', 20_000)], 2_000, port, undefined, 'separate-payment-address',
    );
    // A failed scan is unknown content, never clean: it may be recommended but
    // it is not silently auto-spent on a clean path.
    expect(rec.status).toBe('asset-notice');
    expect(rec.candidates.find((c) => c.value === 20_000)?.bucket).toBe('failed');
  });

  it('a separate-payment-address wallet BLOCKS when the only covering coin failed its scan', async () => {
    const failing = u('e', 20_000);
    const { port } = fakeScan({ [op(failing)]: 'reject' });
    const rec = await selectFunding(
      [u('a', 200), failing], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.value).toBe(20_000);
    expect(rec.recommended?.bucket).toBe('failed');
    // No coin is handed to a flow that may proceed: content unknown.
    expect(resolveFundingPick(rec, 2_000)).toBeNull();
    // An explicit expert-mode pick of that coin, shown as unchecked, is still the user's call.
    expect(resolveFundingPick(rec, 2_000, { txid: failing.txid, vout: 0, bucket: 'failed' })?.bucket).toBe('failed');
    // Pinned without having been shown as unchecked, it reads as shown clean and is dropped as unchecked.
    expect(describeFundingPick(rec, 2_000, { txid: failing.txid, vout: 0 }).droppedSelection?.reason).toBe('scan-failed');
  });

  it('a failed coin that fits tighter never displaces the named asset coin behind a notice', async () => {
    const failing = u('f', 3_000);
    const dirty = u('b', 9_000);
    const { port } = fakeScan({ [op(failing)]: 'reject', [op(dirty)]: named });
    const rec = await selectFunding(
      [failing, dirty], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('asset-notice');
    expect(resolveFundingPick(rec, 2_000)?.value).toBe(9_000);
    expect(resolveFundingPick(rec, 2_000)?.bucket).toBe('assets');
  });
});

describe('why a pinned coin whose content did not hold is not spent', () => {
  const X = 'a'.repeat(64) + 'i0';
  const Y = 'b'.repeat(64) + 'i0';
  const holding = (ids: string[], incomplete = false): UtxoAssetDetail => ({ inscriptionIds: ids, runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete });
  it.each([
    ['a failed check', {}, { bucket: 'failed' }, 'scan-failed'],
    ['a check still running', {}, { bucket: 'scanning' }, 'not-scanned'],
    ['a new asset', { bucket: 'assets', assets: holding([X]) }, { bucket: 'assets', assets: holding([X, Y]) }, 'contents-changed'],
    ['a partial answer that names only what was shown', { bucket: 'assets', assets: holding([X]) }, { bucket: 'assets', assets: holding([X], true) }, 'scan-failed'],
    ['a partial answer that names nothing, on a coin shown clean', {}, { bucket: 'assets', assets: holding([], true) }, 'scan-failed'],
    ['a partial answer that names something new', {}, { bucket: 'assets', assets: holding([Y], true) }, 'contents-changed'],
    ['assets the answer does not name', {}, { bucket: 'assets' }, 'contents-changed'],
  ] as const)('%s', (_name, pin, current, reason) => {
    const coin = { ...u('a', 9_000), ...current };
    expect(pinContentHeld(pin, coin)).toBe(false);
    expect(describeFundingPick({ status: 'expert-required', recommended: coin, candidates: [coin] }, 2_000, { txid: coin.txid, vout: 0, ...pin }).droppedSelection?.reason).toBe(reason);
  });
});

describe('the recommendation names what it found, so an API caller can decide like a person', () => {
  // A screen and an API are the same decision. Someone looking at a panel is
  // told WHICH inscription and WHICH cat sit on the coin; an agent choosing
  // over an API needs the same facts, or it is being asked to consent to a
  // loss it cannot see.
  const detail = {
    inscriptionIds: ['abc123i0'],
    runeNames: ['UNCOMMON•GOODS'], runeBalances: null,
    catIds: [CAT_DE],
    cats: [{ catId: CAT_DE, number: null, sat: null }],
    catSat: null,
    rareSat: { sat: '1857900000000000', block: 371, rarity: 'uncommon' }, rareSats: [], moreRareSats: false, incomplete: false,
  };

  const detailPort = (dirty: { txid: string; vout: number }) => ({
    classify: async (outpoint: string) =>
      outpoint === `${dirty.txid}:${dirty.vout}`
        ? ({ verdict: 'has-assets' as const, assets: detail })
        : ('clean' as const),
  });

  it('carries the asset detail onto the recommended coin', async () => {
    const dirty = u('b', 9_000);
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, detailPort(dirty), undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('asset-notice');
    expect(rec.recommended?.assets).toEqual(detail);
    // Named, not merely flagged: every class is individually reachable.
    expect(rec.recommended?.assets?.inscriptionIds).toEqual(['abc123i0']);
    expect(rec.recommended?.assets?.catIds).toEqual([CAT_DE]);
    expect(rec.recommended?.assets?.runeNames).toEqual(['UNCOMMON•GOODS']);
    expect(rec.recommended?.assets?.rareSat?.rarity).toBe('uncommon');
  });

  it('carries it on a BLOCKED recommendation too, which is what a picker renders', async () => {
    const dirty = u('b', 9_000);
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, detailPort(dirty), undefined, 'one-address-for-everything',
    );
    expect(rec.status).toBe('expert-required');
    // No coin is handed over, but the user (or agent) must still be told what
    // they would be spending before they can override.
    expect(rec.recommended?.assets).toEqual(detail);
  });

  it('a port that reports only a bare verdict BLOCKS, because nothing can be named', async () => {
    // A notice that does not say what is on the coin is not a notice, so a
    // bare `has-assets` cannot be what enables the spend.
    const dirty = u('b', 9_000);
    const { port } = fakeScan({ [op(dirty)]: 'has-assets' });
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.value).toBe(9_000);
    expect(rec.recommended?.bucket).toBe('assets');
    expect(rec.recommended?.assets).toBeUndefined();
    expect(expertRequiredCause(rec)).toBe('unnamed-assets');
    expect(resolveFundingPick(rec, 2_000)).toBeNull();
  });

  it('the object verdict without a detail blocks the same way as the bare string', async () => {
    const dirty = u('b', 9_000);
    const { port } = fakeScan({ [op(dirty)]: { verdict: 'has-assets' } });
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('expert-required');
    expect(expertRequiredCause(rec)).toBe('unnamed-assets');
    expect(resolveFundingPick(rec, 2_000)).toBeNull();
  });

  it('an EMPTY detail (arrays empty, no rare sat) counts as unnamed and blocks', async () => {
    const empty = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};
    const dirty = u('b', 9_000);
    const { port } = fakeScan({ [op(dirty)]: { verdict: 'has-assets', assets: empty } });
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('expert-required');
    // The detail travels as reported; it is the policy that reads it as unnamed.
    expect(rec.recommended?.assets).toEqual(empty);
    expect(expertRequiredCause(rec)).toBe('unnamed-assets');
    expect(expertRequiredMessage(rec)).toBe(
      'Select a funding UTXO (the covering coins carry assets the scan could not name)',
    );
  });

  it('a bare verdict also blocks on a one-address wallet, with the unnamed cause', async () => {
    const dirty = u('b', 9_000);
    const { port } = fakeScan({ [op(dirty)]: 'has-assets' });
    const rec = await selectFunding(
      [u('a', 200), dirty], 2_000, port, undefined, 'one-address-for-everything',
    );
    expect(rec.status).toBe('expert-required');
    expect(expertRequiredCause(rec)).toBe('unnamed-assets');
  });

  it('a NAMED coin wins over a tighter bare-verdict coin and stands behind the notice', async () => {
    // The bare 3_000 is the best fit by value; only the 9_000 can be named.
    const bare = u('n', 3_000);
    const namedCoin = u('b', 9_000);
    const { port } = fakeScan({ [op(bare)]: 'has-assets', [op(namedCoin)]: named });
    const rec = await selectFunding(
      [bare, namedCoin], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('asset-notice');
    expect(rec.recommended?.value).toBe(9_000);
    expect(rec.recommended?.assets?.inscriptionIds).toEqual(['abc123i0']);
    expect(resolveFundingPick(rec, 2_000)?.value).toBe(9_000);
    // The unnamed coin stays in the list for the expert picker.
    expect(rec.candidates.find((c) => c.value === 3_000)?.bucket).toBe('assets');
  });

  it('a bare-verdict coin is recommended over a tighter FAILED coin, still blocking', async () => {
    const failing = u('f', 3_000);
    const bare = u('n', 9_000);
    const { port } = fakeScan({ [op(failing)]: 'reject', [op(bare)]: 'has-assets' });
    const rec = await selectFunding(
      [failing, bare], 2_000, port, undefined, 'separate-payment-address',
    );
    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.value).toBe(9_000);
    expect(expertRequiredCause(rec)).toBe('unnamed-assets');
  });

  it('a clean coin carries no asset detail', async () => {
    const dirty = u('b', 9_000);
    const clean = u('c', 20_000);
    const rec = await selectFunding([clean, dirty], 2_000, detailPort(dirty), undefined, 'separate-payment-address');
    expect(rec.status).toBe('auto');
    expect(rec.recommended?.assets).toBeUndefined();
  });
});

describe('pinContentHeld: a pin holds only while its coin carries nothing beyond what was shown', () => {
  const detail = (inscriptionIds: string[]): UtxoAssetDetail => ({ inscriptionIds, runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false});
  const coinNow = (bucket: 'clean' | 'assets' | 'failed', assets?: UtxoAssetDetail) =>
    ({ txid: 'a'.repeat(64), vout: 0, value: 10_000, bucket, ...(assets ? { assets } : {}) });

  it.each([
    ['now clean, shown as anything', {}, coinNow('clean'), true],
    ['shown with X, now X', { bucket: 'assets' as const, assets: detail(['x']) }, coinNow('assets', detail(['x'])), true],
    ['shown with X and Y, now X', { bucket: 'assets' as const, assets: detail(['x', 'y']) }, coinNow('assets', detail(['x'])), true],
    ['shown with X, now X and Y', { bucket: 'assets' as const, assets: detail(['x']) }, coinNow('assets', detail(['x', 'y'])), false],
    ['shown nothing (bare pin), now X', {}, coinNow('assets', detail(['x'])), false],
    ['shown unnamed assets, now unnamed', { bucket: 'assets' as const }, coinNow('assets'), true],
    ['shown with X, now unnamed', { bucket: 'assets' as const, assets: detail(['x']) }, coinNow('assets'), false],
    ['shown unchecked, now unchecked', { bucket: 'failed' as const }, coinNow('failed'), true],
    ['shown nothing, now unchecked', {}, coinNow('failed'), false],
  ])('%s => %s', (_label, pin, current, held) => {
    expect(pinContentHeld(pin, current)).toBe(held);
  });

  it('a pin shown with the rarest sat only does not hold once the scan names a second rare sat', () => {
    const first = { sat: '5000000000', offset: 0, block: 1, kind: 'uncommon' as const };
    const second = { sat: '10000000000', offset: 5_000_000_000, block: 2, kind: 'uncommon' as const };
    const shown = { ...detail([]), rareSat: { sat: first.sat, block: 1, rarity: 'uncommon' }, rareSats: [first], moreRareSats: false };
    const now = { ...shown, rareSats: [first, second], moreRareSats: false };
    expect(pinContentHeld({ bucket: 'assets', assets: shown }, coinNow('assets', now))).toBe(false);
    expect(pinContentHeld({ bucket: 'assets', assets: now }, coinNow('assets', now))).toBe(true);
  });
});
