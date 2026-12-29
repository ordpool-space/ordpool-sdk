#!/usr/bin/env node
/**
 * Runs `build:main` in a copy of the package that lies below a `node_modules`
 * folder, the way pnpm runs the `prepare` script of a git dependency when its
 * store is inside one. There TypeScript cannot name an inferred type that comes
 * from a dependency, so an exported constant without a type annotation ends the
 * build (TS2742) and the consumer's install with it, while the same sources
 * build in a normal checkout.
 */
import { spawnSync } from 'node:child_process';
import { constants, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const NEEDED = ['src', 'scripts', 'package.json', 'node_modules', ...readdirSync(ROOT).filter((name) => /^tsconfig.*\.json$/.test(name))];

const temp = mkdtempSync(join(tmpdir(), 'ordpool-sdk-nested-'));
let status = 1;
try {
  const copy = join(temp, 'node_modules', '.bin', 'store', 'ordpool-sdk');
  mkdirSync(copy, { recursive: true });
  for (const name of NEEDED) {
    // The links in node_modules/.bin are relative and have to stay inside the copy.
    cpSync(join(ROOT, name), join(copy, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  }
  const build = spawnSync('npm', ['run', 'build:main'], { cwd: copy, stdio: 'inherit' });
  if (build.error) throw build.error;
  status = build.status ?? 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
if (status !== 0) process.stderr.write('The package does not build below a node_modules folder, so a consumer cannot install it with pnpm.\n');
process.exit(status);
