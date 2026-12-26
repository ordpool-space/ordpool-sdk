/**
 * @test-kind contract
 * Real:   UtxoContentScanner.classify, classifyOutpoint, contentScanVerdictOf,
 *         scanOutcome
 * Faked:  fetch: both ords' `/output` answers in the captured shapes, and a
 *         404 for every cat-number lookup
 * Proves: for every combination of a full ord that has or has not indexed the
 *         output, sat ranges given or missing (no rare-sat check), and nothing, an
 *         inscription, a rune or a cat found, the wallet's port
 *         (`contentScanVerdictOf(classifyOutpoint(...))`) answers exactly as
 *         the scanner's port does: the same verdict and detail, or both
 *         reject. The rule cannot drift between them. An answer with a rune
 *         name ord never writes is a rejection of both, and a coin with it
 *         is never picked to pay.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { UtxoContentScanner } from '../../cat21-mint/utxo-content-scanner.service.js';
import { SCAN_WITHOUT_PALINDROMES } from '../../testing/content-scan.js';
import { selectFunding } from '../../cat21-core/select-funding.js';
import { classifyOutpoint, contentScanVerdictOf } from './classify-outpoint.js';

const ORD = 'https://ord.test';
const CAT21ORD = 'https://cat21ord.test';
const OUTPOINT = `${'a'.repeat(64)}:0`;
const CAT_KEY = `${'c'.repeat(64)}i0`;
const COMMON: Array<[number, number]> = [[5_000_000_001, 5_000_010_001]];

afterEach(() => { jest.restoreAllMocks(); });

type Found = 'nothing' | 'inscription' | 'rune' | 'cat';
const CASES: Array<{ indexed: boolean; rarityChecked: boolean; found: Found }> = [];
for (const indexed of [true, false]) {
  for (const rarityChecked of [true, false]) {
    for (const found of ['nothing', 'inscription', 'rune', 'cat'] as const) CASES.push({ indexed, rarityChecked, found });
  }
}

function answer({ indexed, rarityChecked, found }: (typeof CASES)[number]) {
  const ranges = rarityChecked ? COMMON : undefined;
  const ord = {
    value: 10_000,
    inscriptions: found === 'inscription' ? [`${'b'.repeat(64)}i0`] : [],
    // ord sends `runes: null` without a rune index: not indexed.
    runes: !indexed ? null : found === 'rune' ? { 'UNCOMMON•GOODS': { amount: 1, divisibility: 0, symbol: '⧉' } } : {},
    sat_ranges: ranges,
    address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la',
  };
  const cat21 = { value: 10_000, cats: found === 'cat' ? [CAT_KEY] : [], runes: null, sat_ranges: COMMON, address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la' };
  globalThis.fetch = jest.fn((input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/inscription/')) return Promise.resolve(new Response('not found', { status: 404 }));
    const body = url.startsWith(CAT21ORD) ? cat21 : ord;
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }) as unknown as typeof fetch;
}

async function settle<T>(p: Promise<T>): Promise<{ ok: T } | { rejected: true }> {
  try {
    return { ok: await p };
  } catch {
    return { rejected: true };
  }
}

describe('the wallet port and the scanner port answer the same', () => {
  it.each(CASES)('indexed $indexed, rarity checked $rarityChecked, found $found', async (c) => {
    answer(c);
    const scanner = new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });
    const viaScanner = await settle(scanner.classify(OUTPOINT));
    answer(c);
    const viaWallet = await settle(classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES })
      .then(contentScanVerdictOf));
    expect(viaWallet).toEqual(viaScanner);
  });

  it('the cases are not all one answer, so agreement is not trivial', async () => {
    const kinds = new Set<string>();
    for (const c of CASES) {
      answer(c);
      const r = await settle(classifyOutpoint(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES }).then(contentScanVerdictOf));
      kinds.add('rejected' in r ? 'rejected' : typeof r.ok === 'string' ? r.ok : `${r.ok.verdict}${r.ok.assets?.incomplete ? '+incomplete' : ''}`);
    }
    expect([...kinds].sort()).toEqual(['clean', 'has-assets', 'has-assets+incomplete', 'rejected']);
  });

  it('a rune name ord never writes: both reject, and the coin stays blocked instead of paying as an empty one', async () => {
    const [name, coin] = ['not a rune name', { txid: 'a'.repeat(64), vout: 0, value: 10_000 }];
    const body = { value: 10_000, inscriptions: [], cats: [], runes: { [name]: { amount: 1, divisibility: 0, symbol: null } }, sat_ranges: COMMON, address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la' };
    globalThis.fetch = jest.fn(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const scanner = new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES });
    const viaWallet = { classify: (o: string) => classifyOutpoint(o, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES }).then(contentScanVerdictOf) };
    for (const port of [scanner, viaWallet]) {
      expect(await settle(port.classify(OUTPOINT))).toEqual({ rejected: true });
      const rec = await selectFunding([coin], 1_000, port, 1_000, 'separate-payment-address');
      expect([rec.status, rec.candidates.map((c) => c.bucket)]).toEqual(['expert-required', ['failed']]);
    }
  });
});
