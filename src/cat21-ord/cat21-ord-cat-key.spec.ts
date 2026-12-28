/**
 * @jest-environment node
 *
 * @test-kind unit
 * Real:   cat21OrdKeyOfCat, catIdOfCat21OrdKey, and the source of src/ and e2e/
 * Faked:  nothing
 * Proves: a cat id and cat21-ord's key for that cat convert into each other in
 *         this one module; a key other than `<64 hex>i0` is refused; and no
 *         other shipped or harness file forms or strips `<txid>i<n>` except
 *         the listed places, each of which forms a real ord inscription id
 */
import { describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { parseCatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat, catIdOfCat21OrdKey } from './cat21-ord-cat-key.js';

const TXID = '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37';

describe('cat21OrdKeyOfCat and catIdOfCat21OrdKey', () => {
  it('turn a cat id into cat21-ord\'s key and back', () => {
    const catId = parseCatId(TXID);
    expect(cat21OrdKeyOfCat(catId)).toBe(`${TXID}i0`);
    expect(catIdOfCat21OrdKey(cat21OrdKeyOfCat(catId))).toBe(catId);
  });

  it.each([
    ['an index other than 0 (one transaction mints one cat)', `${TXID}i1`],
    ['the bare txid', TXID],
    ['upper-case hex (cat21-ord answers in lower case)', `${TXID.toUpperCase()}i0`],
    ['a leading zero on the index', `${TXID}i00`],
    ['a number', 2],
    ['null', null],
  ])('refuses %s', (_name, key) => {
    expect(() => catIdOfCat21OrdKey(key)).toThrow(`cat21-ord answered ${JSON.stringify(key)}, not a cat key`);
  });
});

/**
 * Every place outside this module that forms or strips an id of the shape
 * `<txid>i<n>`, by file and line text. Each forms a real ord inscription id,
 * never a cat's key. A new place fails this test until it is listed here with
 * what it forms, so a second conversion between a cat id and cat21-ord's key
 * cannot slip in beside `cat21-ord-cat-key.ts`.
 */
const INSCRIPTION_ID_SITES: Array<{ file: string; line: string; forms: string }> = [
  { file: 'src/cat21-core/cat-utxo-content.fixtures.ts', line: 'export const OFF_FIRST_SAT_ID = `${\'e\'.repeat(64)}i0`;', forms: 'the inscription a test port places' },
  { file: 'src/cat21-core/inscription-id.ts', line: 'return `${m[1].toLowerCase()}i${index}` as InscriptionId;', forms: 'an ord inscription id in ord\'s spelling' },
  { file: 'src/inscribe/inscribe-child-orchestrator.ts', line: 'map((result) => ({ ...result, childInscriptionId: `${result.revealTxId}i0` })),', forms: 'the child inscription the reveal creates' },
  { file: 'src/inscribe/inscribe-package-broadcast.ts', line: 'const ids = Array.from({ length: pair.inscriptionCount }, (_, i) => `${pair.revealTxId}i${i}`);', forms: 'the inscriptions a reveal creates, for its history entry' },
  { file: 'src/inscribe/keep-before-export.ts', line: 'const ids = Array.from({ length: whose.inscriptionCount }, (_, i) => `${built.revealTxid}i${i}`);', forms: 'the inscriptions an exported reveal creates, for its history entry' },
  { file: 'src/inscribe/keep-pair.ts', line: 'const ids = Array.from({ length: inscriptionCount }, (_, i) => `${reveal.txid}i${i}`);', forms: 'the inscriptions of a pair made again or stored later, for its history entry' },
  { file: 'e2e/pages/fresh-reads.page.ts', line: 'const INSCRIPTION_ID = `${TXID}i0`;', forms: 'the inscription a test page asks for' },
  { file: 'e2e/pages/history-tabs.page.ts', line: 'const recordOf = (commit: Tx, reveal: Tx, createdAt: number) => inscribeHistoryRecord({ commit, reveal }, [`${reveal.txid}i0`], createdAt);', forms: 'the inscription of a stored test record' },
  { file: 'e2e/playwright/fixtures/sdk-harness.ts', line: 'childInscriptionId: `${built.revealTxid}i0`,', forms: 'the child inscription the reveal creates' },
  { file: 'e2e/regtest/regtest-helpers.ts', line: 'return `${txid}i${index}`;', forms: 'a stock-ord inscription id' },
  { file: 'e2e/regtest/regtest-helpers.ts', line: 'const inscriptionId = `${reveal}i0`;', forms: 'the stock-ord inscription a reveal creates' },
];

/**
 * A line of code that forms `<…>i<n>` (a template, or a concatenation with a
 * quoted 'i' or 'i0', the codebase's quote style for code) or strips an
 * `i<n>` suffix with `replace`. Prose in a double-quoted message is not code.
 */
const FORMS_OR_STRIPS = /\}i0`|\}i\$\{|'i0'|\+\s*'i'|replace\([^)]*i(?:0|\\d)/;

const ROOT = path.resolve(__dirname, '../..');
const KEY_MODULE = 'src/cat21-ord/cat21-ord-cat-key.ts';

/** Shipped and harness sources: every .ts, .js and .mjs file under src/ and e2e/, without specs and build output. */
function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(rel);
    return /\.(ts|js|mjs)$/.test(entry.name) && !/\.spec\.ts$/.test(entry.name) ? [rel] : [];
  });
}

describe('one place converts between a cat id and cat21-ord\'s key', () => {
  it('no source forms or strips `<txid>i<n>` outside the key module, except the listed inscription ids', () => {
    const found = [...sources('src'), ...sources('e2e')]
      .filter((file) => file !== KEY_MODULE)
      .flatMap((file) => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
        .map((text) => text.trim())
        .filter((text) => FORMS_OR_STRIPS.test(text) && !text.startsWith('*') && !text.startsWith('//'))
        .map((line) => ({ file, line })));
    const byPlace = (a: { file: string; line: string }, b: { file: string; line: string }) => `${a.file}\n${a.line}`.localeCompare(`${b.file}\n${b.line}`);
    expect(found.sort(byPlace)).toEqual(INSCRIPTION_ID_SITES.map(({ file, line }) => ({ file, line })).sort(byPlace));
  });

  it('the scan sees the key module\'s own conversion, so an empty result is not a blind scan', () => {
    const own = fs.readFileSync(path.join(ROOT, KEY_MODULE), 'utf8').split('\n').filter((text) => FORMS_OR_STRIPS.test(text.trim()));
    expect(own.map((text) => text.trim())).toEqual(['return `${catId}i0`;']);
  });
});
