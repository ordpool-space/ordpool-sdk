/**
 * @test-kind unit
 * Real:   e2e/regtest/fees-electrs-stub.mjs, started as a consumer starts it (node, PORT set, WS_ENABLED=1);
 *         the captures of our own backend (ordpool-backend-captures) and sameJsonShape
 * Faked:  the ordpool backend, as a local HTTP and WebSocket server answering the captured block list and
 *         the captured WebSocket blocks
 * Proves: the stub serves the start page's block list and the WebSocket's blocks from a LOCAL backend only
 *         (any other ORDPOOL_BACKEND_URL stops it at start), answers 404 without one, an empty statistics
 *         list, and an empty projected block for a tracked mempool block; every answer has the shape of the
 *         captured backend answer.
 */
import { ChildProcess, spawn } from 'node:child_process';
import { createServer as createHttpServer, Server } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import * as path from 'node:path';

import { ordpoolBlocksCapture, ordpoolWsCapture, sameJsonShape } from './ordpool-backend-captures';

const STUB = path.resolve(__dirname, 'fees-electrs-stub.mjs');
const WS_DIR = path.resolve(__dirname, '..', '..', 'node_modules', 'ws');
/** The `ws` server the stub itself loads (a transitive dependency, no type package): the part this spec uses. */
interface WsSocket { on(event: 'message', listener: (raw: Buffer) => void): void; send(data: string): void }
const { WebSocketServer } = createRequire(__filename)(WS_DIR) as {
  WebSocketServer: new (options: { server: Server; path: string }) => { on(event: 'connection', listener: (socket: WsSocket) => void): void };
};
const blocksCapture = ordpoolBlocksCapture();
const wsCapture = ordpoolWsCapture();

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

async function startStub(env: Record<string, string>): Promise<{ stub: ChildProcess; base: string }> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const stub = spawn(process.execPath, [STUB], {
    env: { ...process.env, PORT: String(port), ELECTRS_URL: 'http://127.0.0.1:9', WS_ENABLED: '1', WS_PACKAGE_DIR: WS_DIR, ...env },
    stdio: 'ignore',
  });
  for (;;) {
    const ok = await fetch(`${base}/healthz`).then((r) => r.ok, () => false);
    if (ok) return { stub, base };
    if (stub.exitCode !== null) throw new Error(`stub exited with ${stub.exitCode}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A local stand-in for the ordpool backend: the captured block list on /api/v1/blocks[/<h>]. */
let backend: Server;
let backendUrl = '';
const stubs: ChildProcess[] = [];

beforeAll(async () => {
  const port = await freePort();
  backend = createHttpServer((req, res) => {
    if (/^\/api\/v1\/blocks(\/\d+)?$/.test(req.url ?? '')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(blocksCapture.body));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  // Its WebSocket answers `want blocks` with the captured frame, as the backend does.
  const wss = new WebSocketServer({ server: backend, path: '/api/v1/ws' });
  wss.on('connection', (socket: WsSocket) => {
    socket.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as { action?: string };
      if (msg.action === 'want') socket.send(JSON.stringify({ blocks: wsCapture.frames.blocks }));
    });
  });
  await new Promise<void>((r) => backend.listen(port, '127.0.0.1', () => r()));
  backendUrl = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  for (const s of stubs) s.kill();
  backend.close();
});

describe('fees-electrs-stub and the ordpool backend', () => {
  it('stops at start when ORDPOOL_BACKEND_URL is not a local address', async () => {
    const stub = spawn(process.execPath, [STUB], {
      env: { ...process.env, PORT: String(await freePort()), ELECTRS_URL: 'http://127.0.0.1:9', ORDPOOL_BACKEND_URL: 'https://api.ordpool.space' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    stub.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
    // A stub that keeps running is the failure; it is killed so it cannot hold the run open.
    const code = await Promise.race([
      new Promise<number | null>((r) => stub.on('exit', r)),
      new Promise<string>((r) => setTimeout(() => r('still running'), 5_000)),
    ]);
    stub.kill();
    expect({ code, stderr: stderr.trim() }).toEqual({
      code: 1, stderr: 'ORDPOOL_BACKEND_URL must be a local address (localhost or the compose service), not api.ordpool.space',
    });
  });

  it('serves /api/v1/blocks/<h> from the local backend, in the captured shape; 404 without a backend', async () => {
    const withBackend = await startStub({ ORDPOOL_BACKEND_URL: backendUrl });
    stubs.push(withBackend.stub);
    const without = await startStub({});
    stubs.push(without.stub);
    const res = await fetch(`${withBackend.base}/api/v1/blocks/10`);
    const body = await res.json();
    expect({ status: res.status, shape: sameJsonShape(body, blocksCapture.body), blocks: (body as unknown[]).length, without: (await fetch(`${without.base}/api/v1/blocks/10`)).status })
      .toEqual({ status: 200, shape: [], blocks: 15, without: 404 });
  });

  it('a configured backend that does not answer fails loudly: 502 with the reason, and the WebSocket closes with an error', async () => {
    const { stub, base } = await startStub({ ORDPOOL_BACKEND_URL: `http://127.0.0.1:${await freePort()}` });
    stubs.push(stub);
    const res = await fetch(`${base}/api/v1/blocks/10`);
    const text = await res.text();
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/ws`);
    // A frame instead of the close is the failure, and ends the wait at once.
    const closed = await new Promise<{ code: number; reason: string } | string>((resolve) => {
      ws.onclose = (e) => resolve({ code: e.code, reason: e.reason });
      ws.onmessage = () => { resolve('a frame arrived'); ws.close(); };
    });
    expect({ status: res.status, unreachable: text.startsWith('ordpool backend unreachable: '), closed }).toEqual({
      status: 502, unreachable: true, closed: { code: 1011, reason: 'ordpool backend unreachable' },
    });
  });

  it('answers the statistics with an empty list', async () => {
    const { stub, base } = await startStub({});
    stubs.push(stub);
    const res = await fetch(`${base}/api/v1/statistics/2h`);
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 200, body: [] });
  });

  it('the WebSocket frame carries the backend\'s latest blocks, and a tracked mempool block an empty projection, both in the captured shape', async () => {
    const { stub, base } = await startStub({ ORDPOOL_BACKEND_URL: backendUrl });
    stubs.push(stub);
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/ws`);
    const frames: Record<string, unknown>[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.onerror = () => reject(new Error('ws error'));
      ws.onmessage = (e) => {
        frames.push(JSON.parse(String(e.data)) as Record<string, unknown>);
        if (frames.length === 1) ws.send(JSON.stringify({ 'track-mempool-block': 0 }));
        if (frames.some((f) => 'projected-block-transactions' in f)) resolve();
      };
    });
    ws.close();
    const blocks = frames[0].blocks as unknown[];
    const projected = frames.find((f) => 'projected-block-transactions' in f)?.['projected-block-transactions'];
    expect({
      sameAsBackend: JSON.stringify(blocks) === JSON.stringify(wsCapture.frames.blocks), blocksShape: sameJsonShape(blocks, wsCapture.frames.blocks),
      projectedShape: sameJsonShape(projected, wsCapture.frames['projected-block-transactions']), projected,
    }).toEqual({
      sameAsBackend: true, blocksShape: [], projectedShape: [], projected: { index: 0, sequence: 0, blockTransactions: [] },
    });
  });
});

describe('sameJsonShape', () => {
  it('names a missing key, an extra key and a changed type; null and empty arrays match anything', () => {
    expect(sameJsonShape({ a: 1, c: 'x', n: null, l: [] }, { a: 2, b: true, c: 3, n: 'y', l: [{ deep: 1 }] })).toEqual([
      '$.b: missing',
      '$.c: string, captured number',
    ]);
    expect(sameJsonShape({ a: 1, extra: 2 }, { a: 1 })).toEqual(['$.extra: not in the capture']);
  });
});
