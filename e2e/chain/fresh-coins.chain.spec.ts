/**
 * @test-kind chain
 * Real:   bitcoind 30, the chosen Esplora server (rbitcoin or ordpool-electrs) with its own cache headers, Chromium with
 *         its HTTP cache, Cat21Service.getUtxos over the page's fetch
 * Faked:  nothing; a server of the test hands the page out and passes /api on unchanged
 * Proves: a page that has read an address as empty sees the coin that arrives next as soon as the server lists it, so no
 *         answer the server allows to be kept stands in for the server
 */
import { afterAll, beforeAll, expect, it } from '@jest/globals';
import type { Browser } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

import { launchOfflineBrowser } from '../playwright/launch-wallet-context';
import { esploraUrl, mineBlocks, rpc, waitForEsploraSync, waitForUtxoMatching } from '../regtest/regtest-helpers';
import type { coinsAt } from './fresh-coins.page';

type CoinsWindow = Window & { coinsAt: typeof coinsAt; read: ReturnType<typeof coinsAt> };
const COIN_SATS = 21_000;

let browser: Browser;
let server: Server;
let origin = '';
const asked: string[] = [];

beforeAll(async () => {
  const bundled = await build({
    entryPoints: [path.join(__dirname, 'fresh-coins.page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    resolveExtensions: ['.ts', '.mjs', '.js'],
  });
  const script = bundled.outputFiles[0].text;
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/') return void res.setHeader('Content-Type', 'text/html').end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><script src="/page.js"></script>');
    if (url === '/page.js') return void res.setHeader('Content-Type', 'text/javascript; charset=utf-8').end(script);
    asked.push(url);
    request(`${esploraUrl()}${url.replace(/^\/api/, '')}`, { method: req.method }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    }).on('error', (err) => res.writeHead(502).end(err.message)).end();
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchOfflineBrowser({ name: 'fresh-coins' });
});

afterAll(async () => {
  await browser.close();
  await new Promise((resolve) => { server.close(resolve); });
  // The funding wallet's change confirms, so the next spec has a coin to spend.
  await waitForEsploraSync(mineBlocks(1));
});

it('an address read as empty shows its first coin on the next read', async () => {
  const address = rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();
  const page = await (await browser.newContext()).newPage();
  await page.goto(origin);
  await page.evaluate((from) => { const w = window as unknown as CoinsWindow; w.read = w.coinsAt(from); }, origin);
  const read = () => page.evaluate((of) => (window as unknown as CoinsWindow).read(of), address);
  expect(await read()).toEqual([]);

  const txid = rpc('-rpcwallet=ordpool-e2e', '-named', 'sendtoaddress', `address=${address}`, `amount=${(COIN_SATS / 1e8).toFixed(8)}`, 'fee_rate=2').trim();
  await waitForUtxoMatching(address, (u) => u.txid === txid, `coin ${txid}`);
  expect(await read()).toEqual([{ txid, value: COIN_SATS }]);
  expect(asked).toEqual([`/api/address/${address}/utxo`, `/api/address/${address}/utxo`]);
});
