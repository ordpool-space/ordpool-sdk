/**
 * @test-kind unit
 * Real:   e2e/regtest/fees-electrs-stub.mjs, started as a consumer starts it (node, PORT set), reading
 *         ordpoolPricesFixture from dist-e2e; ordpoolPricesFixture through the compiled ordpool-sdk/e2e barrel
 * Faked:  electrs, by a local HTTP server that records the paths it is asked (the /api describe only)
 * Proves: /api/v1/prices answers the captured ordpool.space rates; /admin/prices merges a partial body over
 *         that default and /admin/prices/reset restores it; a body that is not a JSON object is refused; the
 *         barrel exports the fixture with its source and date, a fresh copy per call; esplora is reachable under
 *         /api only, as on api.ordpool.space: /api/<path> reaches electrs as /<path>, /<path> answers 404
 */
import { ChildProcess, spawn } from 'node:child_process';
import { createServer as createHttpServer, Server } from 'node:http';
import { createServer } from 'node:net';
import * as path from 'node:path';

import { ordpoolPricesFixture } from './ordpool-prices-fixture';

const capture = ordpoolPricesFixture();

const STUB = path.resolve(__dirname, 'fees-electrs-stub.mjs');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

let stub: ChildProcess;
let base = '';

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  stub = spawn(process.execPath, [STUB], { env: { ...process.env, PORT: String(port), ELECTRS_URL: 'http://127.0.0.1:9' }, stdio: 'ignore' });
  // Ready when /healthz answers; the stub listens within a few hundred ms.
  for (;;) {
    const ok = await fetch(`${base}/healthz`).then((r) => r.ok, () => false);
    if (ok) break;
    if (stub.exitCode !== null) throw new Error(`stub exited with ${stub.exitCode}`);
    await new Promise((r) => setTimeout(r, 50));
  }
});

afterAll(() => { stub.kill(); });

const prices = async () => (await fetch(`${base}/api/v1/prices`)).json();
/** POST a JSON body, or a string sent as it is. */
const post = (p: string, body?: unknown) =>
  fetch(`${base}${p}`, { method: 'POST', body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    .then((r) => r.status);

describe('fees-electrs-stub /api/v1/prices', () => {
  it('answers the captured rates, takes a partial override, and resets to the capture', async () => {
    const initial = await prices();
    const overrideStatus = await post('/admin/prices', { USD: 600_000 });
    const overridden = await prices();
    const resetStatus = await post('/admin/prices/reset');
    const reset = await prices();
    expect({ initial, overrideStatus, overridden, resetStatus, reset }).toEqual({
      initial: { time: 1795975204, USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
      overrideStatus: 204,
      overridden: { time: 1795975204, USD: 600_000, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
      resetStatus: 204,
      reset: { time: 1795975204, USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
    });
    expect({ source: capture.source, capturedAt: capture.capturedAt })
      .toEqual({ source: 'GET https://api.ordpool.space/api/v1/prices', capturedAt: '2026-11-29T18:14:03Z' });
  });

  it('rejects a body that is not a JSON object and keeps the rates', async () => {
    const statuses = [await post('/admin/prices', 'not json'), await post('/admin/prices', '"60000"'), await post('/admin/prices', '[1]')];
    expect({ statuses, rates: await prices() }).toEqual({ statuses: [400, 400, 400], rates: capture.body });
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

describe('fees-electrs-stub serves esplora under /api only, as api.ordpool.space does', () => {
  let strictStub: ChildProcess;
  let electrs: Server;
  let strictBase = '';
  const electrsPaths: string[] = [];

  beforeAll(async () => {
    electrs = createHttpServer((req, res) => {
      electrsPaths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"spent":false}');
    });
    const electrsPort = await freePort();
    await new Promise<void>((resolve) => electrs.listen(electrsPort, '127.0.0.1', resolve));
    const port = await freePort();
    strictBase = `http://127.0.0.1:${port}`;
    strictStub = spawn(process.execPath, [STUB], {
      env: { ...process.env, PORT: String(port), ELECTRS_URL: `http://127.0.0.1:${electrsPort}` },
      stdio: 'ignore',
    });
    for (;;) {
      const ok = await fetch(`${strictBase}/healthz`).then((r) => r.ok, () => false);
      if (ok) break;
      if (strictStub.exitCode !== null) throw new Error(`stub exited with ${strictStub.exitCode}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  afterAll(async () => {
    strictStub.kill();
    await new Promise((r) => electrs.close(r));
  });

  it('hands /api/<path> to electrs as /<path> and answers /<path> with 404', async () => {
    const txid = 'aa'.repeat(32);
    const underApi = await fetch(`${strictBase}/api/tx/${txid}/outspend/0`);
    const withoutApi = await fetch(`${strictBase}/tx/${txid}/outspend/0`);
    expect({
      underApi: { status: underApi.status, body: await underApi.json() },
      withoutApi: { status: withoutApi.status, body: await withoutApi.text() },
      electrsPaths,
    }).toEqual({
      underApi: { status: 200, body: { spent: false } },
      withoutApi: { status: 404, body: `Cannot GET /tx/${txid}/outspend/0` },
      electrsPaths: [`/tx/${txid}/outspend/0`],
    });
  });
});
