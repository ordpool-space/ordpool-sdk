/**
 * @test-kind unit
 * Real:   every source file of the SDK, read from disk
 * Faked:  nothing
 * Proves: a sat amount in a text for a person comes from `formatSatAmount`: a unit written by hand behind a value
 *         stands only in a developer's error text, and a new place for one is red until it is judged here
 */
import { describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

const ROOT = path.resolve(__dirname, '..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'testing' ? [] : sources(file);
    if (e.name === 'mempool-format.ts') return []; // the formatter itself
    return /\.ts$/.test(e.name) && !/\.(spec|fixtures|d)\.ts$/.test(e.name) ? [file] : [];
  });
}

/** "a common sat", not an amount: the value in front of the word is the rarity. */
const RARITY = new Set(['kind', 'block.kind']);
/** Which argument of a call is the developer's text; the one after it is for the person. */
const DEVELOPER_ARGUMENT: Record<string, number> = { InscribeInputError: 1, failInscribe: 1, fail: 1 };

/** The nearest call or `new` around `node`, and which argument `node` is in. */
function developerText(node: ts.Node): boolean {
  for (let child = node, up = node.parent; up; child = up, up = up.parent) {
    if (!ts.isCallExpression(up) && !ts.isNewExpression(up)) continue;
    const name = up.expression.getText();
    const at = (up.arguments ?? ([] as unknown as ts.NodeArray<ts.Expression>)).indexOf(child as ts.Expression);
    return at === (DEVELOPER_ARGUMENT[name] ?? (ts.isNewExpression(up) && /Error$/.test(name) ? 0 : NaN));
  }
  return false;
}

/** The amounts of one source text whose unit is written by hand in a text for a person. */
function byHand(name: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateSpan(node) && /^[-\s]?sats?\b(?!\/)/.test(node.literal.text)
      && !RARITY.has(node.expression.getText()) && !developerText(node.parent)) {
      found.push(`${name}: \${${node.expression.getText()}}${node.literal.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
  return found;
}

describe('sat amounts in texts for a person', () => {
  it('none has its unit written by hand', () => {
    expect(sources(ROOT).flatMap((f) => byHand(path.relative(ROOT, f), fs.readFileSync(f, 'utf8')))).toEqual([]);
  });

  it.each([
    ['a plain text', 'const s = `Send ${n} sats now`;', 1],
    ['the text for the person', 'failInscribe("x", `dev ${n} sats`, `This coin (${n} sats) is small`);', 1],
    ['a minimum with a hyphen', 'throw new InscribeInputError("x", "dev", `below the ${n}-sat minimum`);', 1],
    ['a joined text', 'failInscribe("x", "dev", `a ` + `holds ${n} sats`);', 1],
    ['a no-break space', 'const s = `${n}\\u00a0sat`;', 1],
    ['a developer text', 'throw new Error(`Internal error: ${n} sats`);', 0],
    ['a fee rate', 'const s = `${n} sat/vB`;', 0],
    ['the formatter', 'const s = `Send ${formatSatAmount(n)} now`;', 0],
  ])('%s', (_name, text, count) => {
    expect(byHand('x.ts', text)).toHaveLength(count);
  });
});
