/**
 * @test-kind unit
 * Real:   e2e/regtest/fees-electrs-stub.mjs, started as a consumer starts it (node, PORT set), and its
 *         captured prices fixture
 * Faked:  nothing; electrs is not reached, the paths under test never proxy
 * Proves: /api/v1/prices answers the captured ordpool.space rates; /admin/prices merges a partial body over
 *         that default and /admin/prices/reset restores it; a body that is not a JSON object is refused
 */
import { ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import * as fs from 'node:fs';
import * as path from 'node:path';

const capture = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/ordpool-prices.json'), 'utf8')) as { source: string; capturedAt: string; body: unknown };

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
