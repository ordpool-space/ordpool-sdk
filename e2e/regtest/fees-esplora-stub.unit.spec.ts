/**
 * @test-kind unit
 * Real:   e2e/regtest/fees-esplora-stub.mjs, started as a consumer starts it (node, PORT set), reading
 *         ordpoolPricesFixture from dist-e2e; ordpoolPricesFixture through the compiled ordpool-sdk/e2e barrel
 * Faked:  esplora, by a local HTTP server that records the paths it is asked (the /api describe only)
 * Proves: /api/v1/prices answers the captured ordpool.space rates with the time of the request, or with a
 *         posted one; /admin/prices merges a partial body over that default and /admin/prices/reset restores it;
 *         a body that is not a JSON object is refused; the
 *         barrel exports the fixture with its source and date, a fresh copy per call; esplora is reachable under
 *         /api only, as on api.ordpool.space: /api/<path> reaches esplora as /<path>, /<path> answers 404; an
 *         esplora route the ordpool backend does not open answers an empty 404 and never reaches esplora,
 *         and a query is treated as that backend treats it
 */
import { ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, Server } from 'node:http';
import * as path from 'node:path';

import { listenLocally, startFeesStub } from './fees-stub-process.fixtures';
import { ordpoolPricesFixture } from './ordpool-prices-fixture';

const capture = ordpoolPricesFixture();

let stub: ChildProcess;
let base = '';

beforeAll(async () => { ({ stub, base } = await startFeesStub()); });

afterAll(() => { stub.kill(); });

const prices = async () => (await fetch(`${base}/api/v1/prices`)).json();
/** POST a JSON body, or a string sent as it is. */
const post = (p: string, body?: unknown) =>
  fetch(`${base}${p}`, { method: 'POST', body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    .then((r) => r.status);

describe('fees-esplora-stub /api/v1/prices', () => {
  it('answers the captured rates with the time of the request, takes a partial override, and resets to the capture', async () => {
    const from = Math.floor(Date.now() / 1000);
    const initial = await prices();
    const overrideStatus = await post('/admin/prices', { USD: 600_000 });
    const overridden = await prices();
    const resetStatus = await post('/admin/prices/reset');
    const reset = await prices();
    const to = Math.floor(Date.now() / 1000);
    expect({ initial, overrideStatus, overridden, resetStatus, reset }).toEqual({
      initial: { time: expect.any(Number), USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
      overrideStatus: 204,
      overridden: { time: expect.any(Number), USD: 600_000, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
      resetStatus: 204,
      reset: { time: expect.any(Number), USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
    });
    for (const { time } of [initial, overridden, reset]) {
      expect(time).toBeGreaterThanOrEqual(from);
      expect(time).toBeLessThanOrEqual(to);
    }
    expect({ source: capture.source, capturedAt: capture.capturedAt })
      .toEqual({ source: 'GET https://api.ordpool.space/api/v1/prices', capturedAt: '2026-11-29T18:14:03Z' });
  });

  it('keeps a posted time as it is, so a test can serve an old rate, until the reset', async () => {
    const old = capture.body.time;
    await post('/admin/prices', { time: old });
    const posted = await prices();
    const from = Math.floor(Date.now() / 1000);
    await post('/admin/prices/reset');
    expect(posted).toEqual(capture.body);
    expect((await prices()).time).toBeGreaterThanOrEqual(from);
  });

  it('rejects a body that is not a JSON object and keeps the rates', async () => {
    const statuses = [await post('/admin/prices', 'not json'), await post('/admin/prices', '"60000"'), await post('/admin/prices', '[1]')];
    expect({ statuses, rates: await prices() }).toEqual({ statuses: [400, 400, 400], rates: { ...capture.body, time: expect.any(Number) } });
  });
});

describe('ordpoolPricesFixture through the ordpool-sdk/e2e barrel', () => {
  it('exports the captured answer with its source and date, a fresh copy per call', () => {
    // The compiled barrel is what a consumer imports, and what the stub reads.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const barrel = require(path.resolve(__dirname, '../../dist-e2e/index.js')) as { ordpoolPricesFixture: typeof ordpoolPricesFixture };
    const first = barrel.ordpoolPricesFixture();
    first.body.USD = 1;
    expect({ fresh: barrel.ordpoolPricesFixture(), sameAsSource: barrel.ordpoolPricesFixture() }).toEqual({
      fresh: {
        source: 'GET https://api.ordpool.space/api/v1/prices',
        capturedAt: '2026-11-29T18:14:03Z',
        body: { time: 1795975204, USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
      },
      sameAsSource: ordpoolPricesFixture(),
    });
  });
});

describe('fees-esplora-stub serves esplora under /api only, as api.ordpool.space does', () => {
  let strictStub: ChildProcess;
  let esplora: Server;
  let strictBase = '';
  const esploraPaths: string[] = [];

  beforeAll(async () => {
    esplora = createHttpServer((req, res) => {
      esploraPaths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"spent":false}');
    });
    ({ stub: strictStub, base: strictBase } = await startFeesStub({ ESPLORA_URL: await listenLocally(esplora) }));
  });

  afterAll(async () => {
    strictStub.kill();
    await new Promise((r) => esplora.close(r));
  });

  it('hands /api/<path> to esplora as /<path> and answers /<path> with 404', async () => {
    const txid = 'aa'.repeat(32);
    const underApi = await fetch(`${strictBase}/api/tx/${txid}/outspend/0`);
    const withoutApi = await fetch(`${strictBase}/tx/${txid}/outspend/0`);
    expect({
      underApi: { status: underApi.status, body: await underApi.json() },
      withoutApi: { status: withoutApi.status, body: await withoutApi.text() },
      esploraPaths,
    }).toEqual({
      underApi: { status: 200, body: { spent: false } },
      withoutApi: { status: 404, body: `Cannot GET /tx/${txid}/outspend/0` },
      esploraPaths: [`/tx/${txid}/outspend/0`],
    });
  });

  it('answers an esplora route the ordpool backend does not open with an empty 404, and esplora is not asked', async () => {
    esploraPaths.length = 0;
    const closed = [['GET', '/mempool'], ['GET', `/tx/${'aa'.repeat(32)}/raw`], ['POST', `/tx/${'aa'.repeat(32)}`], ['GET', '/tx/not-a-txid']];
    const answers = await Promise.all(closed.map(([method, p]) => fetch(`${strictBase}/api${p}`, { method }).then(async (r) => [r.status, await r.text()])));
    expect({ answers, esploraPaths }).toEqual({ answers: closed.map(() => [404, '']), esploraPaths: [] });
  });

  it('a query does not close an open route, and reaches esplora', async () => {
    esploraPaths.length = 0;
    const { status } = await fetch(`${strictBase}/api/txs/outspends?txids=${'aa'.repeat(32)}`);
    expect({ status, esploraPaths }).toEqual({ status: 200, esploraPaths: [`/txs/outspends?txids=${'aa'.repeat(32)}`] });
  });

  it('drops a parameter the ordpool backend drops, and refuses a paged history without asking esplora', async () => {
    esploraPaths.length = 0;
    const dropped = await fetch(`${strictBase}/api/address/bc1qx/txs?max_txs=500`);
    const paged = await fetch(`${strictBase}/api/address/bc1qx/txs?limit=25`);
    expect({ dropped: dropped.status, paged: [paged.status, paged.headers.get('access-control-allow-origin'), await paged.text()], esploraPaths }).toEqual({
      dropped: 200, paged: [501, '*', 'paging needs the rbitcoin upstream'], esploraPaths: ['/address/bc1qx/txs'],
    });
  });
});
