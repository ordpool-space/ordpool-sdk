/**
 * @test-kind unit
 * Real:   Cat21Service.getUtxos, getTransactionHex, postTransaction; UtxoContentScanner.inspectCatUtxo
 *         (inspectCatUtxoViaOrd, readOutspend)
 * Faked:  fetch, answering like api.ordpool.space: the routes the readers need, 404 HTML for any other
 *         path; the coin's ord, cat21-ord and outspend answers are the captured ones (routesForCoinAnswers)
 * Proves: every reader built from mempoolApiUrl requests base + /api/..., the form api.ordpool.space serves,
 *         also when the base ends in a slash
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Cat21Service } from './cat21.service.js';
import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';
import { catWithInscriptionAt1000CoinAnswers, routesForCoinAnswers } from './coin-answers.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { historyTx } from '../history/history-tx.fixtures.js';
import { Network } from '../network.js';

/**
 * Every reader built from `Cat21SdkConfig.mempoolApiUrl` reaches the backend in
 * the form production serves: the consumer passes the base without /api
 * (`https://api.ordpool.space`), the reader appends `/api/...`. A reader that
 * builds against another form gets a 404 from api.ordpool.space and fails only
 * there, so each one is pinned here by the exact URL it requests.
 */
const MEMPOOL_API_URL = 'https://api.ordpool.space';
const ORD_API_URL = 'https://ord.test';
const CAT21_ORD_API_URL = 'https://cat21-ord.test';
const ADDRESS = 'bc1qtestaddress';
const TXID = 'aa'.repeat(32);

const config: Cat21SdkConfig = {
  mempoolApiUrl: MEMPOOL_API_URL,
  cat21ApiUrl: '',
  ordApiUrl: ORD_API_URL,
  cat21OrdApiUrl: CAT21_ORD_API_URL,
  contentScan: SCAN_WITHOUT_PALINDROMES,
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/**
 * Answers each request from `routes` (JSON) or `text` (plain body) and records
 * every URL. A URL in neither answers 404, as api.ordpool.space does, so a
 * reader on the wrong form fails its call as well as the URL assertion.
 */
function serve(routes: Record<string, unknown>, text: Record<string, string> = {}): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requested.push(url);
    if (url in text) return new Response(text[url], { status: 200, headers: { 'content-type': 'text/plain' } });
    if (url in routes) return new Response(JSON.stringify(routes[url]), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(`Cannot GET ${new URL(url).pathname}`, { status: 404, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  return requested;
}

describe('readers of mempoolApiUrl request the production form (base + /api/...)', () => {
  it('Cat21Service.getUtxos reads /api/address/<a>/utxo', async () => {
    const url = `${MEMPOOL_API_URL}/api/address/${ADDRESS}/utxo`;
    const requested = serve({ [url]: [] });
    await expect(firstValueFrom(new Cat21Service(config, Network.Regtest).getUtxos(ADDRESS))).resolves.toEqual([]);
    expect(requested).toEqual([url]);
  });

  it('Cat21Service.getTransactionHex reads /api/tx/<txid>/hex', async () => {
    const url = `${MEMPOOL_API_URL}/api/tx/${TXID}/hex`;
    const requested = serve({}, { [url]: '0200' });
    await expect(firstValueFrom(new Cat21Service(config, Network.Regtest).getTransactionHex(TXID))).resolves.toBe('0200');
    expect(requested).toEqual([url]);
  });

  it('Cat21Service.postTransaction posts to /api/tx', async () => {
    const url = `${MEMPOOL_API_URL}/api/tx`;
    const requested = serve({}, { [url]: historyTx(1).txid });
    await expect(firstValueFrom(new Cat21Service(config, Network.Regtest).postTransaction(historyTx(1).hex))).resolves.toBe(historyTx(1).txid);
    expect(requested).toEqual([url]);
  });

  it('UtxoContentScanner.inspectCatUtxo reads the outspend at /api/tx/<txid>/outspend/<vout>', async () => {
    const answers = catWithInscriptionAt1000CoinAnswers();
    const [txid, vout] = answers.outpoint.split(':');
    const outspendUrl = `${MEMPOOL_API_URL}/api/tx/${txid}/outspend/${vout}`;
    const routes = routesForCoinAnswers(answers, { ordApiUrl: ORD_API_URL, cat21OrdApiUrl: CAT21_ORD_API_URL, esploraApiUrl: `${MEMPOOL_API_URL}/api` });
    const requested = serve(routes);
    const content = await new UtxoContentScanner(config).inspectCatUtxo(answers.outpoint);
    expect(content.spent).toBe(false);
    expect(requested).toContain(outspendUrl);
  });

  it('a trailing slash on the base does not double it', async () => {
    const answers = catWithInscriptionAt1000CoinAnswers();
    const [txid, vout] = answers.outpoint.split(':');
    const routes = routesForCoinAnswers(answers, { ordApiUrl: ORD_API_URL, cat21OrdApiUrl: CAT21_ORD_API_URL, esploraApiUrl: `${MEMPOOL_API_URL}/api` });
    const requested = serve(routes);
    await new UtxoContentScanner({ ...config, mempoolApiUrl: `${MEMPOOL_API_URL}/` }).inspectCatUtxo(answers.outpoint);
    expect(requested).toContain(`${MEMPOOL_API_URL}/api/tx/${txid}/outspend/${vout}`);
  });
});
