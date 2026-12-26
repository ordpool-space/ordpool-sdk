import {
  classifyUtxoContent,
  detectRareSat,
  firstSat,
  scanOutcome,
  type UtxoContentClassification,
} from './utxo-content.classify.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
  RARE_SAT_MAX_LISTED,
} from './utxo-content.types.js';
import { cleanOutputFixture } from './utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

// Pins the content-safety classification the funding force-scan depends on:
// a UTXO is `clean` (auto-spendable as fee funding) ONLY when it carries no
// inscription, no rune, no cat, and no rare sat. If any of these is misread as
// clean, the safe-auto would spend a valuable coin as fee-money. The e2e
// harnesses stub `/output` to a clean body, so this is the only place the real
// classification logic runs against realistic inputs.

// Sat values are DERIVED, not guessed, from the documented epoch-0 subsidy
// (`SUBSIDY_EPOCH_0 = 50 BTC = 5_000_000_000 sat`, sat-rarity.helper.ts):
//   first sat of block N = N * 5_000_000_000 (within epoch 0).
const EPOCH0_SUBSIDY = 5_000_000_000;
const BLOCK1_FIRST_SAT = 1 * EPOCH0_SUBSIDY;        // 5_000_000_000 — uncommon
const BLOCK2016_FIRST_SAT = 2016 * EPOCH0_SUBSIDY;  // 10_080_000_000_000 — rare (difficulty adjustment)
const BLOCK210000_FIRST_SAT = 210_000 * EPOCH0_SUBSIDY; // 1_050_000_000_000_000 — epic (halving)

// The captured clean answers (utxo-content.fixtures.ts) with the sat range a
// case derives its rarity from: common mid-block sats 2..6 of block 1 unless a
// case overrides it.
const ord = (over: Partial<OrdOutputResponse> = {}): OrdOutputResponse => ({
  ...cleanOutputFixture().ord,
  sat_ranges: [[BLOCK1_FIRST_SAT + 1, BLOCK1_FIRST_SAT + 6]], // common (mid-block sats 2..6 of block 1)
  ...over,
});
const cat21 = (over: Partial<Cat21OrdOutputResponse> = {}): Cat21OrdOutputResponse => ({
  ...cleanOutputFixture().cat21Ord,
  sat_ranges: [[BLOCK1_FIRST_SAT + 1, BLOCK1_FIRST_SAT + 6]],
  ...over,
});

describe('classifyUtxoContent — the content-safety gate', () => {

  // ord answers 200 with empty fields BOTH for an output it has not finished
  // indexing and for one that genuinely carries nothing. The two are
  // byte-identical, so a classifier that only reads content calls the first
  // one safe to spend. Observed on a real chain: a freshly-confirmed
  // asset-bearing coin classified clean and was spent for fees.
  describe('an output ord has NOT indexed is never clean', () => {

    it.each([
      ['no sat_ranges field at all', undefined],
      ['an empty sat_ranges array', [] as ReadonlyArray<readonly [number, number]>],
    ])('%s means unknown, not empty', async (_label, ranges) => {
      const c = await classifyUtxoContent(
        ord({ sat_ranges: ranges, inscriptions: [], runes: null }),
        cat21({ cats: [], sat_ranges: ranges }), SCAN_WITHOUT_PALINDROMES,
      );

      expect(c.indexed).toBe(false);
      // The load-bearing one. Without it this is the shape that spends a coin.
      expect(c.clean).toBe(false);
    });

    it('an indexed output with nothing on it IS clean, so the guard is not just always-false', async () => {
      // The counterpart that keeps the rule honest: if absence of ranges made
      // everything unclean, the test above would pass for a classifier that
      // never returns clean at all.
      const c = await classifyUtxoContent(ord(), cat21(), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(true);
      expect(c.clean).toBe(true);
    });
  });

  // ord's `/output` carries `inscriptions` and `runes` as `Option`s
  // (cat21-ord `src/api.rs` `Output`): null when that index is off. A coin
  // read from an ord without a rune index would otherwise pass as rune-free.
  describe('a full ord that cannot answer for inscriptions or runes is never clean', () => {
    it.each([
      ['inscriptions missing', { inscriptions: undefined }],
      ['inscriptions null', { inscriptions: null as unknown as string[] }],
      ['runes missing', { runes: undefined }],
      ['runes null (ord without --index-runes)', { runes: null }],
    ])('%s => NOT indexed, NOT clean', async (_label, over) => {
      const c = await classifyUtxoContent(ord(over), cat21(), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });

    it('an empty runes map from an ord WITH a rune index is an answer: clean', async () => {
      const c = await classifyUtxoContent(ord({ inscriptions: [], runes: {} }), cat21(), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(true);
      expect(c.clean).toBe(true);
    });
  });

  it.each([
    ['both name the same value', 546, 546, 546],
    ['they name different values', 546, 547, null],
    ['the full ord names none', undefined, 546, null],
    ['cat21-ord names none', 546, undefined, null],
    ['neither names one', undefined, undefined, null],
    ['both answer text', '546' as unknown as number, '546' as unknown as number, null],
    ['both answer less than nothing', -1, -1, null],
  ])('the output\'s value: %s', async (_label, full, cats, valueSats) => {
    expect((await classifyUtxoContent(ord({ value: full }), cat21({ value: cats }), SCAN_WITHOUT_PALINDROMES)).valueSats).toBe(valueSats);
  });

  // The two indexes lag INDEPENDENTLY. The full ord can be caught up while
  // cat21-ord is still behind after a restart or reindex, and vice versa. A
  // classifier that derived `indexed` from the full ord alone would call a coin
  // carrying a just-landed cat clean, because cat21-ord has not reported the
  // cat yet. Both halves must be caught up for the coin to be spendable.
  describe('a lagging cat21-ord is never clean, even when the full ord is caught up', () => {

    it('full ord indexed + empty, cat21-ord indexed:false => NOT clean (the A10 cat-burn shape)', async () => {
      // The load-bearing case. A cat just landed on this output; cat21-ord has
      // not caught up, so its `cats` is empty and its index flag is false. The
      // full ord (no cat index) sees nothing either way. Reading this as clean
      // spends the cat for fees.
      const c = await classifyUtxoContent(ord(), cat21({ indexed: false, cats: [], sat_ranges: [] }), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });

    // cat21-ord always sends `cats` (the serde-renamed `inscriptions`) once its
    // inscription index is on; an answer without the key says nothing about cats.
    it('cat21-ord answer without a cats list => NOT indexed, NOT clean', async () => {
      const { cats: _cats, ...withoutCats } = cat21();
      const c = await classifyUtxoContent(ord(), withoutCats as Cat21OrdOutputResponse, SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });

    it('cat21-ord indexed + empty, full ord indexed:false => NOT clean (symmetry)', async () => {
      const c = await classifyUtxoContent(ord({ indexed: false, sat_ranges: [] }), cat21(), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });

    it.each([
      ['an empty sat_ranges array', [] as ReadonlyArray<readonly [number, number]>],
      ['no sat_ranges field at all', undefined],
    ])('cat21-ord with %s and no indexed flag => NOT clean, even with the full ord caught up', async (_label, ranges) => {
      // cat21-ord lagging without saying so: no `indexed` field, no ranges.
      // The missing ranges alone must fail the coin, since the flag is absent.
      const c = await classifyUtxoContent(ord(), cat21({ cats: [], sat_ranges: ranges }), SCAN_WITHOUT_PALINDROMES);

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });

    it.each([
      ['cat21-ord', () => classifyUtxoContent(ord(), cat21({ indexed: false }), SCAN_WITHOUT_PALINDROMES)],
      ['the full ord', () => classifyUtxoContent(ord({ indexed: false }), cat21(), SCAN_WITHOUT_PALINDROMES)],
    ])('an explicit indexed:false from %s vetoes even with sat_ranges present', async (_who, run) => {
      // The flag alone can fail the coin: an instance that returns ranges but
      // still says indexed:false is not caught up, and the ranges do not
      // override that.
      const c = await run();

      expect(c.indexed).toBe(false);
      expect(c.clean).toBe(false);
    });
  });
  it('CLEAN: no inscription, rune, cat, or rare sat → clean, everything empty', async () => {
    const r = await classifyUtxoContent(ord(), cat21(), SCAN_WITHOUT_PALINDROMES);
    expect(r.clean).toBe(true);
    expect(r.inscriptionIds).toEqual([]);
    expect(r.runes).toBeNull();
    expect(r.catIds).toEqual([]);
    expect(r.rareSat).toBeNull();
  });

  it('INSCRIPTION present → NOT clean', async () => {
    const id = 'a'.repeat(64) + 'i0';
    const r = await classifyUtxoContent(ord({ inscriptions: [id] }), cat21(), SCAN_WITHOUT_PALINDROMES);
    expect(r.clean).toBe(false);
    expect(r.inscriptionIds).toEqual([id]);
  });

  it('RUNE present → NOT clean (empty runes object stays clean)', async () => {
    const withRune = await classifyUtxoContent(ord({ runes: { 'UNCOMMON•GOODS': { amount: '1' } } }), cat21(), SCAN_WITHOUT_PALINDROMES);
    expect(withRune.clean).toBe(false);
    expect(withRune.runes).toEqual({ 'UNCOMMON•GOODS': { amount: '1' } });

    // `{}` (upstream returned a runes field but no balances) is NOT an asset.
    const emptyRunes = await classifyUtxoContent(ord({ runes: {} }), cat21(), SCAN_WITHOUT_PALINDROMES);
    expect(emptyRunes.clean).toBe(true);
    expect(emptyRunes.runes).toBeNull();
  });

  // ord's own test vectors (`crates/ordinals/src/rune.rs`): 0 is the shortest name, u128::MAX the longest.
  const LONGEST = 'BCGDENLQRQWDSLRUGSNLBTMFIJAV';
  it.each([
    ['the shortest', 'A'],
    ['two letters', 'AZ'],
    ['two letters with a spacer', 'A•Z'],
    ['the one of rune 1:0', 'UNCOMMON•GOODS'],
    ['several spacers', 'THE•RUNE•WITH•MANY•PARTS'],
    ['the longest', LONGEST],
    ['the longest with every spacer', [...LONGEST].join('•')],
  ])('a rune name ord writes is named, never unknown: %s', async (_label, name) => {
    const c = await classifyUtxoContent(ord({ runes: { [name]: { amount: 1, divisibility: 0, symbol: null } } }), cat21(), SCAN_WITHOUT_PALINDROMES);
    expect([Object.keys(c.runes ?? {}), c.clean, scanOutcome(c, 'x:0')]).toEqual([[name], false, { kind: 'assets', incomplete: false }]);
  });

  it.each([
    ['an inscription id', { inscriptions: ['some text'] }],
    ['a rune name', { runes: { 'some text': { amount: 1, divisibility: 0, symbol: null } } }],
    ['a rune name with a leading spacer', { runes: { '•UNCOMMON': { amount: 1, divisibility: 0, symbol: null } } }],
    ['a rune name with a trailing spacer', { runes: { 'UNCOMMON•': { amount: 1, divisibility: 0, symbol: null } } }],
    ['a rune name longer than ord has', { runes: { ['A'.repeat(29)]: { amount: 1, divisibility: 0, symbol: null } } }],
    ['a rune name with an empty part', { runes: { 'UNCOMMON••GOODS': { amount: 1, divisibility: 0, symbol: null } } }],
  ])('an answer that does not hold %s rejects, so it never reads as another asset', async (_label, over) => {
    await expect(classifyUtxoContent(ord(over), cat21(), SCAN_WITHOUT_PALINDROMES)).rejects.toBeInstanceOf(TypeError);
  });

  it('CAT present → NOT clean (where it sits comes from its own record, `catSatIn`)', async () => {
    const catKey = 'b'.repeat(64) + 'i0';
    const catId = 'b'.repeat(64);
    const r = await classifyUtxoContent(
      ord(),
      cat21({ cats: [catKey], sat_ranges: [[BLOCK1_FIRST_SAT + 1, BLOCK1_FIRST_SAT + 2]] }), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.clean).toBe(false);
    expect(r.catIds).toEqual([catId]);
  });

  it('RARE SAT (block-first-sat → uncommon) → NOT clean — the regtest-shaped case', async () => {
    // A range that OPENS on a block-first-sat carries an uncommon sat.
    const r = await classifyUtxoContent(
      ord({ sat_ranges: [[BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + 5]] }),
      cat21(), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.clean).toBe(false);
    expect(r.rareSat).toEqual({ sat: String(BLOCK1_FIRST_SAT), block: 1, rarity: 'uncommon' });
  });

  it('multiple assets at once: a cat riding a rare sat is still NOT clean, both surfaced', async () => {
    const catKey = 'c'.repeat(64) + 'i0';
    const catId = 'c'.repeat(64);
    const r = await classifyUtxoContent(
      ord({ sat_ranges: [[BLOCK2016_FIRST_SAT, BLOCK2016_FIRST_SAT + 3]] }),
      cat21({ cats: [catKey], sat_ranges: [[BLOCK2016_FIRST_SAT, BLOCK2016_FIRST_SAT + 3]] }), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.clean).toBe(false);
    expect(r.catIds).toEqual([catId]);
    expect(r.rareSat).toEqual({ sat: String(BLOCK2016_FIRST_SAT), block: 2016, rarity: 'rare' });
  });
});

describe('every rare sat on an output is listed, with its offset', () => {
  it('two block starts in two ranges: both listed in coin order, the headline is the rarer one', async () => {
    const r = await classifyUtxoContent(
      ord({ sat_ranges: [[BLOCK1_FIRST_SAT - 4, BLOCK1_FIRST_SAT + 1], [BLOCK2016_FIRST_SAT, BLOCK2016_FIRST_SAT + 3]] }),
      cat21(), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.clean).toBe(false);
    expect(r.rareSats).toEqual([
      { sat: String(BLOCK1_FIRST_SAT), offset: 4, block: 1, kind: 'uncommon' },
      { sat: String(BLOCK2016_FIRST_SAT), offset: 5, block: 2016, kind: 'rare' },
    ]);
    expect(r.rareSat).toEqual({ sat: String(BLOCK2016_FIRST_SAT), block: 2016, rarity: 'rare' });
  });

  it('more rare sats than RARE_SAT_MAX_LISTED: checked, the first ones listed, told that there are more, never clean', async () => {
    // One range spanning RARE_SAT_MAX_LISTED + 1 epoch-0 block starts.
    const r = await classifyUtxoContent(
      ord({ sat_ranges: [[BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + (RARE_SAT_MAX_LISTED + 1) * EPOCH0_SUBSIDY]] }),
      cat21(), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.rarityChecked).toBe(true);
    expect(r.moreRareSats).toBe(true);
    expect(r.clean).toBe(false);
    expect(r.rareSats.map((x) => x.sat)).toEqual(Array.from({ length: RARE_SAT_MAX_LISTED }, (_, i) => String(BLOCK1_FIRST_SAT + i * EPOCH0_SUBSIDY)));
  });

  it('exactly RARE_SAT_MAX_LISTED rare sats are all listed, and there are no more', async () => {
    const r = await classifyUtxoContent(
      ord({ sat_ranges: [[BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + RARE_SAT_MAX_LISTED * EPOCH0_SUBSIDY]] }),
      cat21(), SCAN_WITHOUT_PALINDROMES,
    );
    expect(r.rarityChecked).toBe(true);
    expect(r.moreRareSats).toBe(false);
    expect(r.rareSats).toHaveLength(RARE_SAT_MAX_LISTED);
  });
});

// The search reads every range, however many there are: a coin with many
// ranges is checked like any other.
describe('an output with many sat ranges is checked to the end', () => {
  const commonRanges = (n: number): Array<readonly [number, number]> =>
    Array.from({ length: n }, (_, i) => [BLOCK1_FIRST_SAT + 1 + i * 2, BLOCK1_FIRST_SAT + 2 + i * 2] as const);

  it('10,001 ranges with an uncommon sat in the last one => found, NOT clean', async () => {
    const ranges = [...commonRanges(10_000), [BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + 1] as const];
    const c = await classifyUtxoContent(ord({ sat_ranges: ranges }), cat21(), SCAN_WITHOUT_PALINDROMES);

    expect(c.rarityChecked).toBe(true);
    expect(c.rareSats).toEqual([{ sat: String(BLOCK1_FIRST_SAT), offset: 10_000, block: 1, kind: 'uncommon' }]);
    expect(c.clean).toBe(false);
  });

  it('10,000 ranges of common sats => checked and clean', async () => {
    const c = await classifyUtxoContent(ord({ sat_ranges: commonRanges(10_000) }), cat21(), SCAN_WITHOUT_PALINDROMES);

    expect(c.rarityChecked).toBe(true);
    expect(c.clean).toBe(true);
  });

  it('no sat ranges => NOT clean, rarity unchecked', async () => {
    const c = await classifyUtxoContent(ord({ sat_ranges: undefined }), cat21(), SCAN_WITHOUT_PALINDROMES);

    expect(c.rarityChecked).toBe(false);
    expect(c.clean).toBe(false);
  });
});

describe('detectRareSat — rarity ladder over sat_ranges', () => {
  it('common range (mid-block) → null', () => {
    expect(detectRareSat([[BLOCK1_FIRST_SAT + 1, BLOCK1_FIRST_SAT + 6]])).toBeNull();
  });

  it('uncommon: opens on block 1 first sat', () => {
    expect(detectRareSat([[BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + 5]]))
      .toEqual({ sat: String(BLOCK1_FIRST_SAT), block: 1, rarity: 'uncommon' });
  });

  it('rare: block 2016 (difficulty adjustment) first sat', () => {
    expect(detectRareSat([[BLOCK2016_FIRST_SAT, BLOCK2016_FIRST_SAT + 5]]))
      .toEqual({ sat: String(BLOCK2016_FIRST_SAT), block: 2016, rarity: 'rare' });
  });

  it('epic: block 210000 (halving) first sat', () => {
    expect(detectRareSat([[BLOCK210000_FIRST_SAT, BLOCK210000_FIRST_SAT + 5]]))
      .toEqual({ sat: String(BLOCK210000_FIRST_SAT), block: 210_000, rarity: 'epic' });
  });

  it('mythic: the genesis sat (block 0)', () => {
    expect(detectRareSat([[0, 5]])).toEqual({ sat: '0', block: 0, rarity: 'mythic' });
  });

  it('empty / undefined ranges → null', () => {
    expect(detectRareSat([])).toBeNull();
    expect(detectRareSat(undefined)).toBeNull();
  });

  it('many ranges: the rare one is found wherever it is', () => {
    const many: Array<readonly [number, number]> = Array.from({ length: 10_000 }, (_, i) => [BLOCK1_FIRST_SAT + 1 + i * 2, BLOCK1_FIRST_SAT + 2 + i * 2] as const);
    expect(detectRareSat(many)).toBeNull();
    expect(detectRareSat([...many, [BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + 1]])?.block).toBe(1);
  });
});

describe('firstSat: the sat at offset 0 of the first range', () => {
  it('returns the opening sat of the first range', () => {
    expect(firstSat([[100, 200]])).toBe(100);
    expect(firstSat([[BLOCK1_FIRST_SAT, BLOCK1_FIRST_SAT + 1], [999, 1000]])).toBe(BLOCK1_FIRST_SAT);
  });

  it('null when ord supplied no ranges', () => {
    expect(firstSat(undefined)).toBeNull();
    expect(firstSat([])).toBeNull();
  });
});

describe('scanOutcome does not trust `clean` alone', () => {
  const said = (over: Partial<UtxoContentClassification>): UtxoContentClassification => ({
    clean: true, indexed: true, rarityChecked: true, networkChecked: true, spent: false,
    inscriptionIds: [], runes: null, catIds: [], rareSat: null, rareSats: [], moreRareSats: false,
    ...over,
  });

  it('clean with every check: clean', () => {
    expect(scanOutcome(said({}), 'x:0')).toEqual({ kind: 'clean' });
  });

  it.each([
    ['an index that has not caught up', { indexed: false }, 'ord has not indexed x:0 yet, so its content is unknown'],
    ['no network check', { networkChecked: false }, 'the indexes gave no address for x:0, so its network cannot be checked and its content is unknown'],
    ['no rare-sat check', { rarityChecked: false }, 'ord gave no sat ranges for x:0, so its rare sats are unknown'],
  ] as const)('a classification that says clean but has %s is unknown', (_name, over, message) => {
    expect(scanOutcome(said(over), 'x:0')).toEqual({ kind: 'unknown', message });
  });
});
