/**
 * @test-kind unit
 * Real:   the captured answers (rune, rune coin, cat at offset 700), runeAnswerFixture, builtCoinAnswers,
 *         inspectCatUtxoViaOrd, classifyOutpoint, sameJsonShape
 * Faked:  fetch, answering only from routesForCoinAnswers
 * Proves: the captured cat coin reads back with its cat at offset 700 and nothing else, and a coin built
 *         with a cat at 700 has the captured shape; runeAnswerFixture sets the name and nothing else; the
 *         captured rune coin is read as carrying its rune.
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { SCAN_WITHOUT_PALINDROMES as SCAN } from '../testing/content-scan.js';
import { sameJsonShape } from '../testing/json-shape.js';
import { builtCoinAnswers, catAtOffset700CoinAnswers, routesForCoinAnswers, type CapturedCoinAnswers } from './coin-answers.fixtures.js';
import { runeAnswerFixture, runeCoinAnswers } from './rune-answers.fixtures.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function serve(answers: CapturedCoinAnswers): void {
  const routes = routesForCoinAnswers(answers, urls);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const body = routes[String(input)];
    return body === undefined
      ? ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not in the table' } as unknown as Response)
      : ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response);
  }) as typeof fetch;
}

describe('the captured cat coin with its cat at offset 700', () => {
  it('reads back with the cat at 700 and nothing else on the coin', async () => {
    const coin = catAtOffset700CoinAnswers();
    serve(coin);
    const content = await inspectCatUtxoViaOrd(coin.outpoint, { ...urls, contentScan: SCAN });
    expect({ indexed: content.indexed, places: content.assets.map((a) => `${a.kind}@${a.satpoint?.split(':')[2]}`), runes: content.runeNames })
      .toEqual({ indexed: true, places: ['cat@700'], runes: [] });
  });

  it('a coin built with a cat at 700 has the captured shape', () => {
    const captured = catAtOffset700CoinAnswers();
    const [key, cat] = Object.entries(captured.cat21OrdInscriptions)[0];
    const built = builtCoinAnswers({ outpoint: captured.outpoint, value: captured.ord.value as number, cats: [{ key, number: cat.number as number, offset: 700 }] });
    expect({
      ord: sameJsonShape(built.ord, captured.ord),
      cat21Ord: sameJsonShape(built.cat21Ord, captured.cat21Ord),
      cat: sameJsonShape(built.cat21OrdInscriptions[key], cat),
      satpoint: built.cat21OrdInscriptions[key].satpoint,
    }).toEqual({ ord: [], cat21Ord: [], cat: [], satpoint: cat.satpoint });
  });
});

describe('the captured rune answers', () => {
  it('runeAnswerFixture sets the name and nothing else', () => {
    const built = runeAnswerFixture('ORDPOOL•PSNYYLKJ') as { entry: Record<string, unknown> };
    const captured = runeAnswerFixture('ORDPOOL•PVGOZXBY') as { entry: Record<string, unknown> };
    expect({
      name: built.entry.spaced_rune,
      shape: sameJsonShape(built, captured),
      rest: JSON.stringify({ ...built, entry: { ...built.entry, spaced_rune: null } }) === JSON.stringify({ ...captured, entry: { ...captured.entry, spaced_rune: null } }),
    }).toEqual({ name: 'ORDPOOL•PSNYYLKJ', shape: [], rest: true });
  });

  it('the rune coin is read as carrying its rune', async () => {
    const coin = runeCoinAnswers();
    serve(coin);
    const c = await classifyOutpoint(coin.outpoint, { ...urls, contentScan: SCAN, catNumbers: false });
    expect({ clean: c.clean, runes: Object.keys(c.runes ?? {}) }).toEqual({ clean: false, runes: ['ORDPOOL•PVGOZXBY'] });
  });
});
