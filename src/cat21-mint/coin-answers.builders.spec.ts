/**
 * @test-kind unit
 * Real:   the builders (inscriptionAnswerFixture, cat21OrdCatAnswerFixture, builtCoinAnswers,
 *         catInscriptionFixture), inspectCatUtxoViaOrd, sameJsonShape, the captured answers
 * Faked:  fetch, answering only from routesForCoinAnswers
 * Proves: a built answer has exactly the keys and JSON types of its captured answer (stock ord against
 *         stock ord, cat21-ord against cat21-ord, never mixed), only values set; a built coin reads back
 *         through the SDK's coin read with every asset at the offset asked for, and all its answers name
 *         one value, address and script; an offset outside the
 *         coin and a malformed satpoint are refused.
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat } from '../cat21-ord/cat21-ord-cat-key.js';
import { SCAN_WITHOUT_PALINDROMES as SCAN } from '../testing/content-scan.js';
import { sameJsonShape } from '../testing/json-shape.js';
import {
  builtCoinAnswers, cat21OrdCatAnswerFixture, catWithInscriptionAt1000CoinAnswers, inscribedAt0CoinAnswers, inscriptionAnswerFixture,
  routesForCoinAnswers, BUILT_COIN_FIRST_SAT,
} from './coin-answers.fixtures.js';
import { catInscriptionFixture } from './utxo-content.fixtures.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const capturedStockInscription = Object.values(inscribedAt0CoinAnswers().ordInscriptions)[0];
const capturedCat = Object.values(catWithInscriptionAt1000CoinAnswers().cat21OrdInscriptions)[0];
const OUTPOINT = `${'4'.repeat(64)}:1`;
const INSC = `${'5'.repeat(64)}i0`;
const CAT = parseCatId('6'.repeat(64));

describe('the builders set values, never fields', () => {
  it('each built answer has the keys and types of its own server\'s capture', () => {
    const coin = builtCoinAnswers({ outpoint: OUTPOINT, value: 300_000, inscriptions: [{ id: INSC, offset: 0 }], cats: [{ key: cat21OrdKeyOfCat(CAT), number: 7, offset: 1_000 }] });
    expect({
      stockOutput: sameJsonShape(coin.ord, inscribedAt0CoinAnswers().ord),
      cat21Output: sameJsonShape(coin.cat21Ord, catWithInscriptionAt1000CoinAnswers().cat21Ord),
      stockInscription: sameJsonShape(inscriptionAnswerFixture(INSC, `${OUTPOINT}:0`), capturedStockInscription),
      cat21Cat: sameJsonShape(cat21OrdCatAnswerFixture('k', 1, `${OUTPOINT}:0`), capturedCat),
      catFixtureWithSatpoint: catInscriptionFixture(CAT, 9, `${OUTPOINT}:5`).satpoint,
    }).toEqual({ stockOutput: [], cat21Output: [], stockInscription: [], cat21Cat: [], catFixtureWithSatpoint: `${OUTPOINT}:5` });
  });
});

describe('a built coin reads back through the SDK\'s coin read', () => {
  it('300 000 sats, three inscriptions and a cat, each at the offset asked for, on common sats', async () => {
    const coin = builtCoinAnswers({
      outpoint: OUTPOINT, value: 300_000,
      inscriptions: [{ id: INSC, offset: 0 }, { id: `${'7'.repeat(64)}i0`, offset: 40_000 }, { id: `${'8'.repeat(64)}i3`, offset: 299_999 }],
      cats: [{ key: cat21OrdKeyOfCat(CAT), number: 7, offset: 1_000 }],
    });
    const routes = routesForCoinAnswers(coin, urls);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const body = routes[String(input)];
      return body === undefined
        ? ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not in the table' } as unknown as Response)
        : ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response);
    }) as typeof fetch;
    const content = await inspectCatUtxoViaOrd(OUTPOINT, { ...urls, contentScan: SCAN });
    expect({
      indexed: content.indexed,
      places: content.assets.map((a) => `${a.kind}@${a.satpoint?.split(':')[2]}:${a.sat}`).sort(),
    }).toEqual({
      indexed: true,
      places: [`cat@1000:${BUILT_COIN_FIRST_SAT + 1_000}`, `inscription@0:${BUILT_COIN_FIRST_SAT}`, `inscription@299999:${BUILT_COIN_FIRST_SAT + 299_999}`, `inscription@40000:${BUILT_COIN_FIRST_SAT + 40_000}`],
    });
  });

  it('every answer about a built coin names the same value, address and script', () => {
    const coin = builtCoinAnswers({ outpoint: OUTPOINT, value: 10_000, inscriptions: [{ id: INSC, offset: 0 }], cats: [{ key: cat21OrdKeyOfCat(CAT), number: 7, offset: 1_000 }] });
    const outputs = [coin.ord, coin.cat21Ord] as Array<Record<string, unknown>>;
    const assets = [...Object.values(coin.ordInscriptions), ...Object.values(coin.cat21OrdInscriptions)] as Array<Record<string, unknown>>;
    expect(assets).toHaveLength(2);
    const { address, script_pubkey } = inscribedAt0CoinAnswers().ord as Record<string, unknown>;
    expect(outputs.map((o) => [o.value, o.address, o.script_pubkey])).toEqual(outputs.map(() => [10_000, address, script_pubkey]));
    expect(assets.map((a) => [a.value, a.address])).toEqual(assets.map(() => [10_000, address]));
  });

  it('refuses an offset outside the coin and a malformed satpoint', () => {
    expect(() => builtCoinAnswers({ outpoint: OUTPOINT, value: 546, inscriptions: [{ id: INSC, offset: 546 }] })).toThrow('offset 546 is outside the 546-sat coin');
    expect(() => inscriptionAnswerFixture(INSC, 'abc:0')).toThrow('not a satpoint');
  });
});
