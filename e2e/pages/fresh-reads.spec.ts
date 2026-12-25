/**
 * @test-kind e2e
 * Real:   Chromium with its HTTP cache, the SDK's reads over the page's own fetch, a server on another origin
 * Faked:  the answers, each of them allowed to be kept
 * Proves: a read the table does not call cacheable reaches the server every time, a cacheable one is answered from the
 *         browser's cache, and no read makes the browser ask for permission first; a coin whose previous transaction
 *         came back wrong can pay as soon as the server gives the right one
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

import { SERVER_CALLS, type ServerCall } from '../../src/mapping/server-calls.mapping';
import { offlineBrowserArgs } from '../playwright/launch-wallet-context';
import type { coinList, reads } from './fresh-reads.page';

test.use({ launchOptions: { args: offlineBrowserArgs() } });

const TXID = 'ab'.repeat(32);
const COIN = `${TXID}:0`;
/** One coin with one cat and one inscription: enough for every read to get as far as its last request. */
const ANSWERS: Array<[RegExp, unknown]> = [
  [/\/utxo$|\/txs\/mempool$/, []],
  [/\/hex$/, '00'],
  [/\/tip\/height$/, '100'],
  [/\/outspend\/0$/, { spent: false }],
  [/\/fees\/precise$/, { fastestFee: 1, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 }],
  [/\/tx\/\w+$/, { status: { confirmed: true, block_height: 1 } }],
  [/^\/cat21-ord\/output\//, { cats: [`${TXID}i0`], indexed: true, sat_ranges: [[1, 547]], spent: false, inscriptions: [], runes: {}, value: 546 }],
  [/^\/ord\/output\//, { indexed: true, sat_ranges: [[1, 547]], spent: false, inscriptions: [`${TXID}i0`], runes: {}, value: 546 }],
  [/\/inscription\//, { id: `${TXID}i0`, number: 1, satpoint: `${COIN}:0`, address: 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080', value: 546, sat: 1 }],
  [/^\/cat21-ord\/address\//, { cat_numbers: [1] }],
  [/\/rune\//, { entry: { etching: TXID } }],
];

let seen: string[] = [];
/** What the server says to a URL before `ANSWERS`, one answer for each request. */
let next: Record<string, string[]> = {};
let server: Server;
let site = '';
let api = '';
test.beforeAll(async () => {
  const bundled = await build({
    entryPoints: [path.join(__dirname, 'fresh-reads.page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    resolveExtensions: ['.ts', '.mjs', '.js'],
  });
  const script = bundled.outputFiles[0].text;
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/') return void res.setHeader('Content-Type', 'text/html').end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><script src="/page.js"></script>');
    if (url === '/page.js') return void res.setHeader('Content-Type', 'text/javascript; charset=utf-8').end(script);
    seen.push(`${req.method} ${url}`);
    const answer = next[url]?.shift() ?? ANSWERS.find(([asked]) => asked.test(url))?.[1] ?? {};
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Cache-Control': 'public, max-age=600', 'Content-Type': 'application/json' });
    res.end(typeof answer === 'string' ? answer : JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  // Two names of one machine are two origins, as a page and its API are.
  [site, api] = [`http://localhost:${port}/`, `http://127.0.0.1:${port}`];
});
test.afterAll(() => { server.close(); });

/** An image is loaded by the page's own element, not by the SDK. */
const READS = SERVER_CALLS.filter((c) => c.method === 'GET' && !/image\.\w+$/.test(c.path));
const pattern = (c: ServerCall) => new RegExp(`^GET /${c.server}${c.path.split('*').map((s) => s.replace(/[.\\$?+()[\]{}|^]/g, '\\$&')).join('[^/]+')}$`);
type ReadsWindow = Window & { reads: typeof reads; coinList: typeof coinList; list: ReturnType<typeof coinList> };

test('the page has a way to ask every read of the table, and no other', async ({ page }) => {
  await page.goto(site);
  const known = await page.evaluate((base) => Object.keys((window as unknown as ReadsWindow).reads(base)), api);
  expect(known.sort()).toEqual([...new Set(READS.map((c) => c.by))].sort());
});

for (const call of READS) {
  test(`${call.by}, ${call.server} ${call.path}: ${call.cacheable ? 'kept by the browser' : 'read from the server every time'}`, async ({ page }) => {
    await page.goto(site);
    const read = async (): Promise<string[]> => {
      seen = [];
      // Whether the answer satisfies the caller is not the question here, only whether it was asked for.
      await page.evaluate(([base, by]) => (window as unknown as ReadsWindow).reads(base)[by]().then(() => undefined, () => undefined), [api, call.by]);
      return seen;
    };
    const first = await read();
    const second = await read();
    const asked = (list: string[]) => list.filter((r) => pattern(call).test(r)).length;
    expect(asked(first)).toBeGreaterThan(0);
    expect(asked(second)).toBe(call.cacheable ? 0 : asked(first));
    expect([...first, ...second].filter((r) => !r.startsWith('GET '))).toEqual([]);
  });
}

test('a legacy coin whose previous transaction came back wrong can pay once the server gives the right one', async ({ page }) => {
  const net = { ...btc.TEST_NETWORK, bech32: 'bcrt' };
  const { script, address } = btc.p2pkh(hex.decode(`02${'79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'}`), net);
  const paying = (amount: bigint) => {
    const tx = new btc.Transaction({ allowUnknownInputs: true });
    tx.addInput({ txid: TXID, index: 0 });
    tx.addOutput({ script, amount });
    tx.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
    return tx;
  };
  const right = paying(10_000n);
  next = {
    [`/electrs/api/address/${address}/utxo`]: [1, 2].map(() => JSON.stringify([{ txid: right.id, vout: 0, value: 10_000, status: { confirmed: true } }])),
    [`/electrs/api/tx/${right.id}/hex`]: [paying(9_000n).hex, right.hex],
  };
  await page.goto(site);
  await page.evaluate(([base, of]) => { const w = window as unknown as ReadsWindow; w.list = w.coinList(base, of); }, [api, address!]);
  const list = () => page.evaluate(() => (window as unknown as ReadsWindow).list());
  expect([await list(), await list()]).toEqual([['coin-details-differ'], [null]]);
});
