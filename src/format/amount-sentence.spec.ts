/**
 * @test-kind unit
 * Real:   amountSentence, partsOnOneLine, sentenceWithFiat, sentenceInSats, satsWithFiat, formatFiatAmount
 * Faked:  nothing
 * Proves: an amount in a sentence shows its value in the visitor's currency on the same line, a rate that is no
 *         price counts as none, no sentence of the SDK has an amount in brackets, and only the listed SDK files write
 *         an amount into a sentence without it; a large amount reads in bitcoin for a person and in sats for an agent
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';

import { amountSentence, partsOnOneLine, satsWithFiat, sentenceInSats, sentenceWithFiat } from './amount-sentence.js';
import { formatFiatAmount, keepNumbersOnOneLine } from './mempool-format.js';

const usd = { rate: 65_000, currency: 'USD' };
const parts = amountSentence`Send at least ${{ sats: 21_000 }} to ${'bc1qpay'}, or ${{ sats: 5 }}.`;

describe('sentenceWithFiat', () => {
  it('values every amount, without a space a line could break at inside one', () => {
    expect(sentenceWithFiat(parts, usd)).toBe('Send at least 21\u00a0000\u00a0sats\u00a0($13.65) to bc1qpay, or 5\u00a0sats\u00a0(<$0.01).');
  });

  it('is the plain sentence without a rate', () => {
    expect(sentenceWithFiat(parts, null)).toBe('Send at least 21\u00a0000\u00a0sats to bc1qpay, or 5\u00a0sats.');
  });

  it.each([0, -1, NaN, Infinity, -Infinity])('a rate of %d is no price', (rate) => {
    expect([sentenceWithFiat(parts, { rate, currency: 'USD' }), formatFiatAmount(21_000, rate, usd)]).toEqual([sentenceWithFiat(parts, null), null]);
  });

  it('an amount of 0 is worth a real zero', () => {
    expect(satsWithFiat(0, usd)).toBe('0\u00a0sats\u00a0($0.00)');
  });

  it('a large amount is told to a person in bitcoin and to an agent in sats', () => {
    const large = amountSentence`Holds ${{ sats: 999_999 }}, needs ${{ sats: 1_000_000 }}.`;
    expect([sentenceWithFiat(large, usd), sentenceWithFiat(large, null), sentenceInSats(large)]).toEqual([
      'Holds 999\u00a0999\u00a0sats\u00a0($650.00), needs 0.01000000\u00a0BTC\u00a0($650.00).',
      'Holds 999\u00a0999\u00a0sats, needs 0.01000000\u00a0BTC.',
      'Holds 999\u00a0999\u00a0sats, needs 1\u00a0000\u00a0000\u00a0sats.',
    ]);
  });

  it('partsOnOneLine keeps the numbers together exactly as keepNumbersOnOneLine does for the finished sentence', () => {
    const raw = amountSentence`Offset ${'100'} in it holds ${{ sats: 230 }}; and ${{ sats: 1_000 }} 3 times`;
    expect(sentenceWithFiat(partsOnOneLine(raw), null)).toBe(keepNumbersOnOneLine(sentenceWithFiat(raw, null)));
  });
});

/** Every source file of the SDK under `dir`, tests left out. */
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [join(dir, e.name)] : []);

it('no sentence puts an amount in brackets, because its value comes in brackets', () => {
  const sentences = files('src')
    .filter((f) => !f.startsWith(join('src', 'format')))
    .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/amountSentence`([^`]*)`/g)].map((m) => m[1].replace(/\$\{\{ sats: [^}]*\}\}/g, '<amount>').replace(/\$\{[^}]*\}/g, '<text>')));
  expect(sentences.length).toBeGreaterThan(0);
  expect(sentences.filter((sentence) => !sentence.includes('<amount>') || /\([^)]*<amount>/.test(sentence))).toEqual([]);
});

it('only amounts that are no money to picture are written without their value', () => {
  const written = files('src')
    .filter((f) => !f.startsWith(join('src', 'format')))
    .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/format(?:SatAmount|Sats|InSats)\(([^()]*)\)/g)].map((m) => `${f}: ${m[1]}`));
  // The least an output needs, the postage below it, and how many places a coin has for a sat.
  expect(written.sort()).toEqual([
    'src/inscribe/inscription-commit.helper.ts: paddingDust',
    'src/inscribe/inscription-commit.helper.ts: satInputValue',
    'src/inscribe/inscription-reveal.helper.ts: dust',
    'src/inscribe/inscription-reveal.helper.ts: output.value',
  ]);
});
