#!/usr/bin/env node
/**
 * Runs `build:main` in a copy of the package that lies below a `node_modules`
 * folder, the way pnpm runs the `prepare` script of a git dependency when its
 * store is inside one, and in a second copy that does not. Two things differ
 * below `node_modules`:
 *
 * - TypeScript cannot name an inferred type that comes from a dependency, so an
 *   exported constant without a type annotation ends the build (TS2742) and the
 *   consumer's install with it.
 * - tsc does not emit a source file that only an import reaches, and still
 *   exits with 0. So both copies must hold the same files, and every entry of
 *   the `exports` map must load from the nested one, imported and required.
 */
import { spawnSync } from 'node:child_process';
import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
// dist-e2e is committed and not built here; the `exports` map points into it.
const NEEDED = ['src', 'scripts', 'package.json', 'node_modules', 'dist-e2e', ...readdirSync(ROOT).filter((name) => /^tsconfig.*\.json$/.test(name))];

/** Runs a command in `cwd` and throws when it does not end with 0. */
function must(cwd, what, command, ...args) {
  const done = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(what);
}

/** Copies the package to `copy`, builds it there and returns the files it wrote. */
function built(copy, what) {
  mkdirSync(copy, { recursive: true });
  for (const name of NEEDED) {
    // The links in node_modules/.bin are relative and have to stay inside the copy.
    cpSync(join(ROOT, name), join(copy, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  }
  must(copy, what, 'npm', 'run', 'build:main');
  return ['dist', 'dist-cjs'].flatMap((dir) => readdirSync(join(copy, dir), { recursive: true }).map((name) => join(dir, name)));
}

const temp = mkdtempSync(join(tmpdir(), 'ordpool-sdk-nested-'));
let problem = null;
try {
  const nested = join(temp, 'node_modules', '.bin', 'store', 'ordpool-sdk');
  const below = built(nested, 'The package does not build below a node_modules folder, so a consumer cannot install it with pnpm.');
  const plain = built(join(temp, 'plain', 'ordpool-sdk'), 'The package does not build.');
  const differing = [
    ...plain.filter((name) => !below.includes(name)).map((name) => `missing below node_modules: ${name}`),
    ...below.filter((name) => !plain.includes(name)).map((name) => `only below node_modules: ${name}`),
  ];
  if (differing.length > 0) {
    throw new Error(`The build below a node_modules folder does not hold the same files. Name each one under "files" in tsconfig.lib.json and tsconfig.server-cjs.json.\n${differing.sort().join('\n')}`);
  }
  for (const entry of Object.keys(JSON.parse(readFileSync(join(nested, 'package.json'), 'utf8')).exports)) {
    // The package reaches itself by name, so its own `exports` conditions decide which file loads.
    const name = JSON.stringify(join('ordpool-sdk', entry));
    must(nested, `import(${name}) fails below a node_modules folder.`, process.execPath, '--input-type=module', '-e', `await import(${name})`);
    must(nested, `require(${name}) fails below a node_modules folder.`, process.execPath, '--input-type=commonjs', '-e', `require(${name})`);
  }
  process.stdout.write(`Built below a node_modules folder: ${below.length} files, the same as in a normal checkout, and every export loads.\n`);
} catch (error) {
  problem = error;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
if (problem) {
  process.stderr.write(`${problem.message}\n`);
  process.exit(1);
}
