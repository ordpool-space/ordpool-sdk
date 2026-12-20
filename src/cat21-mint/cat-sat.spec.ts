/**
 * @test-kind unit
 * Real:   UtxoContentScanner.classify, classifyOutpoint, lookupCatRecord,
 *         catSatIn, sharedCatSat
 * Faked:  fetch, served from builtCoinAnswers (ord and cat21-ord answers in
 *         their captured shape, each cat's record with its satpoint and sat)
 * Proves: the sat a cat sits on comes from its own record, wherever on the
 *         coin it sits (offset 700, offset 14 454), not from the output's
 *         first sat; each cat carries its own; catSat is that sat only when
 *         every cat shares it, and null when a record names another output.
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { parseCatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat } from '../cat21-ord/cat21-ord-cat-key.js';
import { SCAN_WITHOUT_PALINDROMES as SCAN } from '../testing/content-scan.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { builtCoinAnswers, routesForCoinAnswers, type CapturedCoinAnswers } from './coin-answers.fixtures.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function serve(answers: CapturedCoinAnswers): void {
  const routes = routesForCoinAnswers(answers, urls);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (!(url in routes)) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not in the table' } as unknown as Response;
    const body = routes[url];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
  }) as typeof fetch;
}

const CAT_A = parseCatId('a'.repeat(64));
const CAT_B = parseCatId('b'.repeat(64));
const keyOf = cat21OrdKeyOfCat;
const coin = (value: number, cats: Array<{ id: typeof CAT_A; number: number; offset: number }>) => builtCoinAnswers({
  outpoint: `${'c'.repeat(64)}:0`, value, cats: cats.map((c) => ({ key: keyOf(c.id), number: c.number, offset: c.offset })),
});
/** The sat the served record gives a cat. */
const recordSat = (answers: CapturedCoinAnswers, id: typeof CAT_A) => (answers.cat21OrdInscriptions[keyOf(id)] as { sat: number }).sat;
const firstSatOf = (answers: CapturedCoinAnswers) => (answers.ord as { sat_ranges: number[][] }).sat_ranges[0][0];

async function viaScanner(answers: CapturedCoinAnswers) {
  serve(answers);
  const scanner = new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ...urls, contentScan: SCAN });
  const answer = await scanner.classify(answers.outpoint);
  if (typeof answer === 'string') throw new Error(`no assets: ${answer}`);
  return { cats: answer.assets?.cats.map((c) => c.sat), catSat: answer.assets?.catSat };
}
async function viaClassifyOutpoint(answers: CapturedCoinAnswers) {
  serve(answers);
  const c = await classifyOutpoint(answers.outpoint, { ...urls, contentScan: SCAN });
  return { cats: c.cats.map((x) => x.sat), catSat: c.catSat };
}

describe.each([['the scanner', viaScanner], ['classifyOutpoint', viaClassifyOutpoint]])('the sat a cat sits on, through %s', (_name, read) => {
  it.each([700, 14_454])('a cat at offset %i: its own sat, not the output\'s first', async (offset) => {
    const answers = coin(15_000, [{ id: CAT_A, number: 7, offset }]);
    const sat = recordSat(answers, CAT_A);
    expect({ result: await read(answers), notFirst: sat !== firstSatOf(answers) }).toEqual({ result: { cats: [sat], catSat: sat }, notFirst: true });
  });

  it('two cats on different sats: each carries its own, no shared sat', async () => {
    const answers = coin(15_000, [{ id: CAT_A, number: 7, offset: 700 }, { id: CAT_B, number: 8, offset: 14_454 }]);
    expect(await read(answers)).toEqual({ cats: [recordSat(answers, CAT_A), recordSat(answers, CAT_B)], catSat: null });
  });

  it('a record that places the cat on another output: no sat claimed', async () => {
    const answers = coin(15_000, [{ id: CAT_A, number: 7, offset: 700 }]);
    const record = answers.cat21OrdInscriptions[keyOf(CAT_A)] as { satpoint: string };
    record.satpoint = `${'d'.repeat(64)}:0:700`;
    expect(await read(answers)).toEqual({ cats: [null], catSat: null });
  });
});
