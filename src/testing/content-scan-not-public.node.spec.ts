/**
 * @test-kind unit
 * Real:   every public entry point in package.json `exports`, loaded from the
 *         source its dist file is compiled from (and dist-e2e as checked in)
 * Faked:  nothing
 * Proves: SCAN_WITHOUT_PALINDROMES, the regtest setting with the rare
 *         palindrome check off, is reachable from no public entry point, by
 *         name or as the same object; and `exports` has no wildcard through
 *         which a deep import could reach it. A consumer that wants the check
 *         off on a test network writes the setting itself.
 */
import { describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SCAN_WITHOUT_PALINDROMES } from './content-scan.js';

const ROOT = path.resolve(__dirname, '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  exports: Record<string, { default: string }>;
};

/** The source an exported dist file is compiled from; dist-e2e is checked in and loaded as built. */
function sourceOf(target: string): string {
  if (target.startsWith('./dist-e2e/')) return path.join(ROOT, target);
  const rel = target.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts');
  return path.join(ROOT, rel);
}

describe('SCAN_WITHOUT_PALINDROMES is not public', () => {
  const entries = Object.entries(pkg.exports);

  it('package.json exports has no wildcard path', () => {
    expect(entries.map(([key]) => key).filter((key) => key.includes('*'))).toEqual([]);
  });

  it('every entry point is checked, so an empty result is not a blind check', () => {
    expect(entries.map(([key]) => key)).toEqual(expect.arrayContaining(['.', './core', './family', './testing', './network']));
    for (const [, target] of entries) expect(fs.existsSync(sourceOf(target.default))).toBe(true);
  });

  it.each(Object.entries(pkg.exports))('%s does not export it', async (_key, target) => {
    const mod = await import(sourceOf(target.default)) as Record<string, unknown>;
    expect(Object.keys(mod)).not.toContain('SCAN_WITHOUT_PALINDROMES');
    expect(Object.values(mod).filter((value) => value === SCAN_WITHOUT_PALINDROMES)).toEqual([]);
  });
});
