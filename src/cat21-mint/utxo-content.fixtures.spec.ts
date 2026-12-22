import { parseCatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat } from '../cat21-ord/cat21-ord-cat-key.js';
import { classifyUtxoContent } from './utxo-content.classify.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';
import {
  cat21LaggingOutputFixture,
  catOutputFixture,
  cleanOutputFixture,
  inscribedOutputFixture,
  notIndexedOutputFixture,
  rareSatOutputFixture,
  runeOutputFixture,
  uncommonSatOutputFixture,
} from './utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

/**
 * The fixtures exist so consumers' mocks cannot drift from the classifier.
 * That only holds if something checks they still classify as their names
 * claim, so this is that check. It is the reason a future contract change
 * fails in this package rather than in three consumers' suites.
 */
describe('canonical /output fixtures classify the way their names claim', () => {

  it('cleanOutputFixture is indexed AND clean', async () => {
    const { ord, cat21Ord } = cleanOutputFixture();
    const c = await classifyUtxoContent(ord, cat21Ord, SCAN_WITHOUT_PALINDROMES);

    // Both halves matter: "clean" without "indexed" is the fail-open that
    // spent a real coin, and a fixture missing sat_ranges is how a consumer's
    // funding coin silently became unclassifiable.
    expect(c.indexed).toBe(true);
    expect(c.clean).toBe(true);
  });

  it.each([
    ['inscribedOutputFixture', inscribedOutputFixture, (c: Awaited<ReturnType<typeof classifyUtxoContent>>) => c.inscriptionIds.length],
    ['catOutputFixture', catOutputFixture, (c: Awaited<ReturnType<typeof classifyUtxoContent>>) => c.catIds.length],
    ['runeOutputFixture', runeOutputFixture, (c: Awaited<ReturnType<typeof classifyUtxoContent>>) => (c.runes === null ? 0 : 1)],
    ['rareSatOutputFixture', rareSatOutputFixture, (c: Awaited<ReturnType<typeof classifyUtxoContent>>) => (c.rareSat === null ? 0 : 1)],
    ['uncommonSatOutputFixture', uncommonSatOutputFixture, (c: Awaited<ReturnType<typeof classifyUtxoContent>>) => (c.rareSat === null ? 0 : 1)],
  ])('%s is indexed, NOT clean, and carries its own asset', async (_name, build, count) => {
    const { ord, cat21Ord } = (build as () => ReturnType<typeof cleanOutputFixture>)();
    const c = await classifyUtxoContent(ord, cat21Ord, SCAN_WITHOUT_PALINDROMES);

    expect(c.indexed).toBe(true);
    expect(c.clean).toBe(false);
    // Names its OWN asset, so a guard spec's failure message points at the
    // right class instead of merely "not clean".
    expect(count(c)).toBeGreaterThan(0);
  });

  it('notIndexedOutputFixture is neither indexed nor clean, and names no asset', async () => {
    const { ord, cat21Ord } = notIndexedOutputFixture();
    const c = await classifyUtxoContent(ord, cat21Ord, SCAN_WITHOUT_PALINDROMES);

    expect(c.indexed).toBe(false);
    expect(c.clean).toBe(false);
    // The distinction a consumer must preserve: this is "no answer", not
    // "assets found". A port that maps it to has-assets is safe but wrong;
    // one that maps it to clean spends the coin.
    expect(c.inscriptionIds).toEqual([]);
    expect(c.catIds).toEqual([]);
    expect(c.runes).toBeNull();
    expect(c.rareSat).toBeNull();
  });

  it('cat21LaggingOutputFixture is NOT indexed and NOT clean, though the full ord is caught up', async () => {
    const { ord, cat21Ord } = cat21LaggingOutputFixture();
    const c = await classifyUtxoContent(ord, cat21Ord, SCAN_WITHOUT_PALINDROMES);

    // The full ord half is indexed (it has ranges and no explicit false), yet
    // the coin is unknown because cat21-ord lags. A classifier that derived
    // `indexed` from the full ord alone would call this clean, and the cat on
    // it would be spent for fees.
    expect(c.indexed).toBe(false);
    expect(c.clean).toBe(false);
    expect(c.catIds).toEqual([]);
  });
});

describe('catOutputFixture carries the /inscription answer for its own cat', () => {
  it('routed beside the /output answers, the scan names the cat by the fixture\'s number', async () => {
    const catId = parseCatId('c'.repeat(64));
    const fixture = catOutputFixture(catId, 1234);
    const original = globalThis.fetch;
    // A minimal response object, so the spec runs under jsdom too, which has no `Response`.
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === `https://cat21ord.test/inscription/${cat21OrdKeyOfCat(catId)}`) return ok(fixture.catInscription);
      if (url.startsWith('https://cat21ord.test/output/')) return ok(fixture.cat21Ord);
      return ok(fixture.ord);
    }) as unknown as typeof fetch;
    try {
      const scanner = new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: SCAN_WITHOUT_PALINDROMES });

      const classification = await scanner.classify(`${'d'.repeat(64)}:0`);

      expect(typeof classification === 'string' ? classification : classification.assets?.cats).toEqual([{ catId, number: 1234, sat: null }]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('keeps the captured /inscription shape and only sets id, number and satpoint', () => {
    const captured = catOutputFixture().catInscription;
    const { catInscription } = catOutputFixture(parseCatId('e'.repeat(64)), 7);

    expect(catInscription).toEqual({ ...captured, id: cat21OrdKeyOfCat(parseCatId('e'.repeat(64))), number: 7, satpoint: `${'e'.repeat(64)}:0:0` });
  });

  // The captured cat: cat #155 on its mint output, as cat21-ord answered it.
  it('defaults to the captured cat #155 with its own satpoint', () => {
    const { cat21Ord, catInscription } = catOutputFixture();
    expect(cat21Ord.cats).toEqual([catInscription.id]);
    expect({ number: catInscription.number, satpoint: catInscription.satpoint })
      .toEqual({ number: 155, satpoint: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9:0:0' });
  });
});

// The derived states differ from the captured clean coin in exactly the two
// fields ord sets from its UTXO entry (`indexed`, `sat_ranges`).
describe('derived states change only what ord changes for an unindexed output', () => {
  const unindexed = <T extends object>(answer: T) => ({ ...answer, indexed: false, sat_ranges: null });

  it('notIndexedOutputFixture is the clean capture, unindexed in both', () => {
    const clean = cleanOutputFixture();
    expect(notIndexedOutputFixture()).toEqual({ ord: unindexed(clean.ord), cat21Ord: unindexed(clean.cat21Ord) });
  });

  it('cat21LaggingOutputFixture keeps ord indexed and unindexes cat21-ord only', () => {
    const clean = cleanOutputFixture();
    expect(cat21LaggingOutputFixture()).toEqual({ ord: clean.ord, cat21Ord: unindexed(clean.cat21Ord) });
  });
});

// Each notable-sat fixture carries the rarity ord gave its first sat.
describe('notable-sat fixtures carry the rarity their name says', () => {
  it.each([
    ['rareSatOutputFixture', rareSatOutputFixture, { sat: '10080000000000', block: 2016, rarity: 'rare' }],
    ['uncommonSatOutputFixture', uncommonSatOutputFixture, { sat: '735000000000', block: 147, rarity: 'uncommon' }],
  ])('%s', async (_name, build, expected) => {
    const { ord, cat21Ord } = build();
    expect((await classifyUtxoContent(ord, cat21Ord, SCAN_WITHOUT_PALINDROMES)).rareSat).toEqual(expected);
  });
});
