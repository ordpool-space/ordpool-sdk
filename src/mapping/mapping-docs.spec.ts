/**
 * @jest-environment node
 *
 * Covers:  every `docs/<area>-mapping.md` against its code table in
 *          `src/mapping/<area>.mapping.ts`
 * Faked:   nothing; reads the docs and the specs from disk
 * Proves:  the doc and the code table hold the same rows (ids, status, test
 *          references); every referenced test exists in its spec file; a
 *          `match` or `deliberate` row names at least one test; a
 *          `deliberate` or `open` row says why
 */
import { describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { MappingRow, MappingStatus } from './mapping-row.js';
import { CORE_POLICY_MAPPING } from './core-policy.mapping.js';
import { ORD_ENVELOPE_MAPPING } from './ord-envelope.mapping.js';
import { ORD_WALLET_PARITY_MAPPING } from './ord-wallet-parity.mapping.js';
import { WALLET_PROVIDERS_MAPPING } from './wallet-providers.mapping.js';

const ROOT = path.resolve(__dirname, '..', '..');

const AREAS: ReadonlyArray<[area: string, table: readonly MappingRow[]]> = [
  ['core-policy', CORE_POLICY_MAPPING],
  ['ord-wallet-parity', ORD_WALLET_PARITY_MAPPING],
  ['wallet-providers', WALLET_PROVIDERS_MAPPING],
  ['ord-envelope', ORD_ENVELOPE_MAPPING],
];

const STATUSES: readonly MappingStatus[] = ['match', 'deliberate', 'open'];
const HEADER = '| ID | Source | Our code | Variants | Status | Note | Tests |';

interface DocRow {
  id: string;
  status: string;
  note: string;
  tests: Array<{ file: string; title: string }>;
}

/** Splits a markdown table line into cells, honouring `\|` inside a cell. */
function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** The rows of the main table: every line after the header row that starts with `|` until the table ends. */
function parseMappingDoc(markdown: string): DocRow[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.trim() === HEADER);
  if (start < 0) throw new Error(`mapping doc has no main table header: ${HEADER}`);
  const rows: DocRow[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith('|')) break;
    const c = cells(line);
    if (c.length !== 7) throw new Error(`mapping row has ${c.length} cells, not 7: ${line.slice(0, 80)}`);
    const tests = [...c[6].matchAll(/`([^`]+\.spec\.ts)` "([^"]+)"/g)].map((m) => ({ file: m[1], title: m[2] }));
    rows.push({ id: c[0], status: c[4], note: c[5], tests });
  }
  return rows;
}

const specText = new Map<string, string>();
function spec(file: string): string | null {
  if (!specText.has(file)) {
    const abs = path.join(ROOT, file);
    specText.set(file, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '');
  }
  return specText.get(file) || null;
}

describe.each(AREAS)('docs/%s-mapping.md and its code table', (area, table) => {
  const doc = parseMappingDoc(fs.readFileSync(path.join(ROOT, 'docs', `${area}-mapping.md`), 'utf8'));
  const byId = new Map(table.map((r) => [r.id, r]));

  it('holds exactly the ids of the code table, in the same order', () => {
    expect(doc.map((r) => r.id)).toEqual(table.map((r) => r.id));
  });

  it('has no duplicate id', () => {
    expect(new Set(table.map((r) => r.id)).size).toBe(table.length);
  });

  it('agrees with the code table on every status and test reference', () => {
    const mismatches = doc.flatMap((d) => {
      const row = byId.get(d.id);
      if (!row) return [`${d.id}: not in the code table`];
      const out: string[] = [];
      if (d.status !== row.status) out.push(`${d.id}: status doc=${d.status} code=${row.status}`);
      const docTests = d.tests.map((t) => `${t.file} :: ${t.title}`).sort();
      const codeTests = row.tests.map((t) => `${t.file} :: ${t.title}`).sort();
      if (JSON.stringify(docTests) !== JSON.stringify(codeTests)) out.push(`${d.id}: tests differ`);
      return out;
    });
    expect(mismatches).toEqual([]);
  });

  it('uses only the three statuses, gives every deviation a reason and every non-open row a test', () => {
    const problems = table.flatMap((r) => {
      const out: string[] = [];
      if (!STATUSES.includes(r.status)) out.push(`${r.id}: status ${r.status}`);
      if (r.status !== 'match' && !r.note?.trim()) out.push(`${r.id}: ${r.status} without a note`);
      if (r.status !== 'open' && r.tests.length === 0) out.push(`${r.id}: ${r.status} without a test`);
      return out;
    });
    expect(problems).toEqual([]);
  });

  it('references only tests that exist: the spec file, and the title inside an it/test call', () => {
    const missing = table.flatMap((r) => r.tests.flatMap((t) => {
      const text = spec(t.file);
      if (text === null) return [`${r.id}: no file ${t.file}`];
      return text.includes(t.title) ? [] : [`${r.id}: "${t.title}" not in ${t.file}`];
    }));
    expect(missing).toEqual([]);
  });
});

describe('parseMappingDoc', () => {
  const doc = [
    '# x', '', HEADER, '|---|---|---|---|---|---|---|',
    '| R-01 | a \\| b | c | d | match |  | `src/a.spec.ts` "first"<br>`src/b.spec.ts` "second" |',
    '| R-02 | a | c | d | open | why |  |',
    '', '| not | the | table |',
  ].join('\n');

  it('reads ids, statuses, notes and test references, and stops at the end of the table', () => {
    expect(parseMappingDoc(doc)).toEqual([
      { id: 'R-01', status: 'match', note: '', tests: [{ file: 'src/a.spec.ts', title: 'first' }, { file: 'src/b.spec.ts', title: 'second' }] },
      { id: 'R-02', status: 'open', note: 'why', tests: [] },
    ]);
  });

  it('refuses a doc without the main table header', () => {
    expect(() => parseMappingDoc('# nothing')).toThrow('no main table header');
  });
});
