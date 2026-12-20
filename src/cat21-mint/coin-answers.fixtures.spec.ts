/**
 * @test-kind unit
 * Real:   inspectCatUtxoViaOrd, readFundingLanding, the captured answers
 * Faked:  fetch, answering only from routesForCoinAnswers
 * Proves: each captured coin, served from its route table alone, reads back
 *         through the SDK's own coin read with every asset at the satpoint
 *         the capture holds (the inscription at offset 0, at 1000, on the
 *         cat's sat), so a consumer that stubs these routes exercises the
 *         same reads the SDK makes, and the table holds every URL that read
 *         requests.
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { readFundingLanding } from '../inscribe/inscribe-asset-consent.js';
import { SCAN_WITHOUT_PALINDROMES as SCAN } from '../testing/content-scan.js';
import {
  catWithInscriptionAt1000CoinAnswers, catWithInscriptionOnCatSatCoinAnswers, inscribedAt0CoinAnswers, routesForCoinAnswers, type CapturedCoinAnswers,
} from './coin-answers.fixtures.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function serve(answers: CapturedCoinAnswers): string[] {
  const routes = routesForCoinAnswers(answers, urls);
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    if (!(url in routes)) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not in the table' } as unknown as Response;
    const body = routes[url];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
  }) as typeof fetch;
  return asked;
}
const read = (a: CapturedCoinAnswers) => inspectCatUtxoViaOrd(a.outpoint, { ...urls, contentScan: SCAN });
const places = (content: Awaited<ReturnType<typeof read>>) => content.assets.map((x) => `${x.kind}@${x.satpoint?.split(':')[2]}`).sort();

describe('captured coin answers read back through the SDK\'s coin read', () => {
  it.each([
    ['an inscription on the first sat', inscribedAt0CoinAnswers, ['inscription@0']],
    ['a cat on the first sat, an inscription at 1000', catWithInscriptionAt1000CoinAnswers, ['cat@0', 'inscription@1000']],
    ['a cat and an inscription on the first sat', catWithInscriptionOnCatSatCoinAnswers, ['cat@0', 'inscription@0']],
  ] as const)('%s: indexed, every asset placed where captured, every requested URL in the table', async (_name, coin, expected) => {
    const answers = coin();
    const asked = serve(answers);
    const content = await read(answers);
    const routes = Object.keys(routesForCoinAnswers(answers, urls));
    expect({ indexed: content.indexed, places: places(content), unknownUrls: asked.filter((u) => !routes.includes(u)) })
      .toEqual({ indexed: true, places: expected, unknownUrls: [] });
  });

  it('the funding landing reads the same: offset 0 carries the inscription, offset 1000 on the cat coin too', async () => {
    const atZero = inscribedAt0CoinAnswers();
    serve(atZero);
    const [txid, vout] = atZero.outpoint.split(':');
    const zero = await readFundingLanding({ txid, vout: Number(vout), bucket: 'assets' }, 0, 'inscribe', { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ...urls, contentScan: SCAN }) });
    const catCoin = catWithInscriptionAt1000CoinAnswers();
    serve(catCoin);
    const [ctxid, cvout] = catCoin.outpoint.split(':');
    const at1000 = await readFundingLanding({ txid: ctxid, vout: Number(cvout), bucket: 'assets' }, 1_000, 'inscribe', { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ...urls, contentScan: SCAN }) });
    // What sits on the landing sat; the read also names what sits elsewhere (the cat at 0 for offset 1000).
    const onLanding = (l: typeof zero) => l?.placed.filter((p) => p.onChosenSat).map((p) => p.kind);
    expect([onLanding(zero), zero?.unchecked, onLanding(at1000), at1000?.unchecked, at1000?.placed.filter((p) => !p.onChosenSat).map((p) => p.kind)])
      .toEqual([['inscription'], false, ['inscription'], false, ['cat']]);
  });

  it('a copy per call: changing one answer leaves the next untouched', () => {
    const first = inscribedAt0CoinAnswers();
    first.ord.value = 1;
    expect(inscribedAt0CoinAnswers().ord.value).toBe(10_000);
  });
});
