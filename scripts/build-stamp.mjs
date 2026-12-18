#!/usr/bin/env node
/**
 * The source hash a CJS build was made from, so a spec that loads the build
 * can tell a stale one from a fresh one.
 *
 *   node scripts/build-stamp.mjs hash        prints the hash of the current sources
 *   node scripts/build-stamp.mjs write <dir> writes <dir>/build-stamp.json
 *
 * The hash covers every non-spec .ts file under src/ (path and content,
 * sorted) and tsconfig.server-cjs.json.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

function sources(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) return sources(rel);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [rel] : [];
  });
}

export function sourceHash() {
  const hash = createHash('sha256');
  for (const file of [...sources('src'), 'tsconfig.server-cjs.json'].sort()) {
    hash.update(relative(ROOT, join(ROOT, file)));
    hash.update('\0');
    hash.update(readFileSync(join(ROOT, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const [command, dir] = process.argv.slice(2);
if (command === 'hash') {
  process.stdout.write(sourceHash());
} else if (command === 'write' && dir) {
  writeFileSync(join(ROOT, dir, 'build-stamp.json'), JSON.stringify({ sourceHash: sourceHash() }, null, 2));
} else {
  process.stderr.write('usage: build-stamp.mjs hash | write <dir>\n');
  process.exit(2);
}
