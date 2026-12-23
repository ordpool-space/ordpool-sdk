/**
 * @jest-environment node
 *
 * Covers:  `server-calls.mapping.ts` against the SDK's source
 * Faked:   nothing; reads the source and the specs from disk
 * Proves:  every request the code sends has an entry, every entry a request;
 *          a file that starts using a network primitive is found; every named
 *          regtest test exists; the ordpool backend opens every esplora route the SDK asks
 */
import { describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

import { isOrdpoolPublicRoute } from '../../e2e/regtest/ordpool-public-routes';
import { ASSET_FETCHES, SERVER_CALLS } from './server-calls.mapping.js';

const ROOT = path.resolve(__dirname, '..', '..');

/** What reaches the network: the platform's own, and the SDK's wrappers around `fetch`. */
const PRIMITIVES = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon']);
const WRAPPERS = new Set(['fetchJson', 'fetchJsonAsync', 'fetchText', 'postTxHex', 'cat21OrdFetchReader', 'resolveOrdFetchParams']);
/** Define wrappers and name no path of their own. */
const WRAPPER_FILES = new Set(['src/cat21-mint/http-fetch.helper.ts', 'src/inscribe/ord-fetch-params.ts']);

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return rel === 'src/testing' ? [] : sourceFiles(rel);
    return /\.ts$/.test(rel) && !/\.(spec|fixtures|d)\.ts$/.test(rel) ? [rel] : [];
  });
}

/** `/tx/<txid>/hex` of a template that is a path, or a base followed by one; null for any other text. */
function pathOf(node: ts.Node): string | null {
  let text: string;
  if (ts.isTemplateExpression(node)) text = node.head.text + node.templateSpans.map((s) => `*${s.literal.text}`).join('');
  else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
  else return null;
  const at = text.startsWith('*/') ? text.slice(1) : text;
  return /^\/[a-z]/.test(at) && !/\s/.test(at) ? at : null;
}

interface FileUse { sends: boolean; paths: string[] }

/** The network use of one source text. `builders` are the URL functions other files offer, by name. */
function networkUse(name: string, text: string, builders: ReadonlyMap<string, string>): FileUse {
  const use: FileUse = { sends: false, paths: [] };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (/^build\w+Url$/.test((ts.isFunctionDeclaration(node) && node.name?.text) || '')) return;
    // A base URL handed on, not a request.
    if (ts.isPropertyAssignment(node) && /Url$/.test(node.name.getText())) return;
    if (ts.isIdentifier(node) && (PRIMITIVES.has(node.text) || WRAPPERS.has(node.text)) && !ts.isTypeQueryNode(node.parent)) use.sends = true;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && builders.has(node.expression.text)) {
      use.paths.push(builders.get(node.expression.text) as string);
    }
    const found = pathOf(node);
    if (found) use.paths.push(found);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
  return use.sends ? use : { sends: false, paths: [] };
}

/** `export function buildXUrl(...) { return <template> }`, by name. */
function urlBuilders(files: Array<[string, string]>): Map<string, string> {
  const found = new Map<string, string>();
  for (const [name, text] of files) {
    ts.forEachChild(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true), (node) => {
      if (!ts.isFunctionDeclaration(node) || !node.name || !/^build\w+Url$/.test(node.name.text)) return;
      node.body?.statements.forEach((s) => {
        const p = ts.isReturnStatement(s) && s.expression ? pathOf(s.expression) : null;
        if (p) found.set(node.name!.text, p);
      });
    });
  }
  return found;
}

const files = sourceFiles('src').filter((f) => !WRAPPER_FILES.has(f)).map((f): [string, string] => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]);
const builders = urlBuilders(files);

describe('server-calls.mapping.ts', () => {
  it('names every request the code sends, and none it does not', () => {
    const inCode = files.flatMap(([name, text]) => networkUse(name, text, builders).paths.map((p) => `${name} ${p}`));
    const inTable = SERVER_CALLS.map((c) => `${c.file} ${c.path}`);
    expect([...new Set(inTable)].sort()).toEqual([...new Set(inCode)].sort());
    // One line of code can ask two servers, so the table may name a path more often than the code, never less.
    const times = (list: string[], key: string) => list.filter((k) => k === key).length;
    expect(inCode.filter((k) => times(inTable, k) < times(inCode, k))).toEqual([]);
  });

  it('knows every file that uses a network primitive, also one whose path it cannot read', () => {
    const known = new Set([...SERVER_CALLS, ...ASSET_FETCHES].map((c) => c.file));
    expect(files.filter(([name, text]) => networkUse(name, text, builders).sends && !known.has(name)).map(([name]) => name)).toEqual([]);
  });

  it.each([
    ['a plain fetch', 'const r = await fetch(`${base}/block/${h}`);', ['/block/*']],
    ['a path in a variable', 'const url = `${base}/block/${h}/txs`; fetchImpl(url); const f = opts.fetch ?? fetch;', ['/block/*/txs']],
    ['a wrapper', 'return fetchJson<X>(`${this.api}/api/v1/prices`);', ['/api/v1/prices']],
    ['a socket', 'new WebSocket(`${ws}/api/v1/ws`);', ['/api/v1/ws']],
    ['a URL builder', 'fetchJson(buildThingUrl(base))', ['/thing']],
  ])('finds %s', (_, text, paths) => {
    expect(networkUse('new.ts', text, new Map([['buildThingUrl', '/thing']]))).toEqual({ sends: true, paths });
  });

  it('asks esplora only for routes the ordpool backend opens', () => {
    const asked = SERVER_CALLS.filter((c) => c.server === 'electrs')
      // An output's number behind `outspend/`, a hash everywhere else; an address may be any text.
      .map((c) => [c.method, c.path.replace(/^\/api\//, '/').replace(/outspend\/\*/, 'outspend/0').replace(/\*/g, 'ab'.repeat(32))] as const);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter(([method, p]) => !isOrdpoolPublicRoute(method, p))).toEqual([]);
  });

  it('every named test exists', () => {
    const missing = SERVER_CALLS.flatMap((c) => c.answers.flatMap((a) => ([a.test, a.recorded, a.contradiction].filter((t) => !!t))))
      .filter((t) => !fs.existsSync(path.join(ROOT, t.file)) || !fs.readFileSync(path.join(ROOT, t.file), 'utf8').includes(t.title));
    expect(missing).toEqual([]);
  });

  it('every answer rests on a real one: a regtest test, a recorded answer, a contradiction, or the tests beside the server', () => {
    const backed = (a: (typeof SERVER_CALLS)[number]['answers'][number]) => [a.test, a.recorded, a.contradiction, a.askedIn].filter(Boolean).length;
    expect(SERVER_CALLS.flatMap((c) => c.answers.filter((a) => backed(a) !== 1).map((a) => `${c.by} ${c.path}: ${a.when}`))).toEqual([]);
    // Only the indexer's own answers are asked for elsewhere.
    expect(SERVER_CALLS.filter((c) => c.answers.some((a) => a.askedIn !== undefined) !== (c.server === 'cat21-indexer')).map((c) => c.by)).toEqual([]);
  });

  it('every request has three answers, or two and the reason it cannot be malformed', () => {
    expect(SERVER_CALLS.filter((c) => c.answers.length < (c.neverMalformed ? 2 : 3)).map((c) => `${c.by} ${c.path}`)).toEqual([]);
  });
});
