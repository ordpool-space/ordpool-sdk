/**
 * @test-kind unit
 * Real:   the main entry, `/core` and `/testing` as compiled from source, every `*.fixtures.ts` under src, and the
 *         file lists tsc makes from the two build configurations
 * Faked:  nothing
 * Proves: no test fixture is reachable from the main entry or `/core`, by name or as the same object; every
 *         fixture a consumer uses is exported by `ordpool-sdk/testing`, all of its exports; a fixture file that
 *         is in neither list fails here until it is placed. The package is built with the test data `/testing`
 *         exports and with no other.
 */
import { describe, expect, it } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as main from '../index.js';
import * as core from '../core.js';
import * as testing from '../testing.js';
import * as catUtxoContentFixtures from '../cat21-core/cat-utxo-content.fixtures.js';
import * as coinAnswers from '../cat21-mint/coin-answers.fixtures.js';
import * as electrsUtxo from '../cat21-mint/electrs-utxo.fixtures.js';
import * as preciseFees from '../cat21-mint/precise-fees.fixtures.js';
import * as recommendedFees from '../cat21-mint/recommended-fees.fixtures.js';
import * as runeAnswers from '../cat21-mint/rune-answers.fixtures.js';
import * as utxoContent from '../cat21-mint/utxo-content.fixtures.js';
import * as catsAtOutput from '../cat21-ord/cats-at-output.fixtures.js';
import * as previousTransaction from '../cat21-script/previous-transaction.fixtures.js';
import * as historyTxs from '../history/history-tx.fixtures.js';
import * as setAside from '../inscribe/set-aside.fixtures.js';

const SRC = path.resolve(__dirname, '..');

/** Every fixture file, and where it is exported: `testing` for consumers, `internal` for the SDK's own specs. */
const FIXTURES: Record<string, { where: 'testing' | 'internal'; module: Record<string, unknown> }> = {
  'cat21-core/cat-utxo-content.fixtures.ts': { where: 'internal', module: catUtxoContentFixtures },
  'cat21-mint/coin-answers.fixtures.ts': { where: 'testing', module: coinAnswers },
  'cat21-mint/electrs-utxo.fixtures.ts': { where: 'testing', module: electrsUtxo },
  'cat21-mint/precise-fees.fixtures.ts': { where: 'testing', module: preciseFees },
  'cat21-mint/recommended-fees.fixtures.ts': { where: 'testing', module: recommendedFees },
  'cat21-mint/rune-answers.fixtures.ts': { where: 'testing', module: runeAnswers },
  'cat21-mint/utxo-content.fixtures.ts': { where: 'testing', module: utxoContent },
  'cat21-ord/cats-at-output.fixtures.ts': { where: 'testing', module: catsAtOutput },
  'cat21-script/previous-transaction.fixtures.ts': { where: 'internal', module: previousTransaction },
  'history/history-tx.fixtures.ts': { where: 'internal', module: historyTxs },
  'inscribe/set-aside.fixtures.ts': { where: 'internal', module: setAside },
};

/** The helpers beside the fixtures that `ordpool-sdk/testing` exports; every other file in `src/testing` is for the SDK's own specs. */
const EXPORTED_HELPERS = ['testing/bid-psbt.ts', 'testing/bip322-signer.ts', 'testing/json-shape.ts'];

/** The test data among the files a build configuration compiles. */
function builtTestData(config: string): string[] {
  const root = path.resolve(SRC, '..');
  const files = execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', config, '--listFilesOnly'], { cwd: root, encoding: 'utf8' });
  return files.split('\n').filter((file) => file !== '').map((file) => path.relative(SRC, path.resolve(root, file)))
    .filter((file) => file.endsWith('.fixtures.ts') || file.startsWith(`testing${path.sep}`)).sort();
}

function fixtureFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return fixtureFiles(full);
    return e.name.endsWith('.fixtures.ts') ? [path.relative(SRC, full)] : [];
  });
}

const reachable = (entry: Record<string, unknown>, name: string, value: unknown) =>
  name in entry || Object.values(entry).some((v) => v === value && typeof v === 'object' && v !== null);

describe('test fixtures are exported only by ordpool-sdk/testing', () => {
  it('every fixture file under src is placed', () => {
    expect(fixtureFiles(SRC).sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it.each(Object.entries(FIXTURES))('%s: nothing of it from the main entry or /core', (_file, { module }) => {
    const leaks = Object.entries(module).flatMap(([name, value]) => [
      ...(reachable(main as Record<string, unknown>, name, value) ? [`main:${name}`] : []),
      ...(reachable(core as Record<string, unknown>, name, value) ? [`core:${name}`] : []),
    ]);
    expect(leaks).toEqual([]);
  });

  it.each(Object.entries(FIXTURES).filter(([, f]) => f.where === 'testing'))('%s: all of it from /testing', (_file, { module }) => {
    const missing = Object.keys(module).filter((name) => (testing as Record<string, unknown>)[name] !== module[name]);
    expect(missing).toEqual([]);
  });

  it.each(['tsconfig.lib.json', 'tsconfig.server-cjs.json'])('%s builds the test data /testing exports, and no other', (config) => {
    const exported = Object.entries(FIXTURES).flatMap(([file, { where }]) => (where === 'testing' ? [file] : []));
    expect(builtTestData(config)).toEqual([...exported, ...EXPORTED_HELPERS].sort());
  });
});
