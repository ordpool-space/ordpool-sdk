#!/usr/bin/env node
/**
 * Shared regtest HTTP shim — SDK-owned, consumed by ordpool + cat21-indexer
 * e2e and the local wallet-runner. Consumers run it straight from node_modules
 * (`node node_modules/ordpool-sdk/e2e/regtest/fees-esplora-stub.mjs`); it's
 * plain .mjs, so there's no build or transpile step.
 *
 * Lets a frontend talk to a bare regtest stack (bitcoind + esplora) without
 * spinning up the full ordpool-backend / cat21-indexer just for a handful of
 * endpoints.
 *
 * Three responsibilities:
 *
 *   1. /api/v1/fees/precise and /api/v1/fees/recommended → static low-fee body.
 *      /api/v1/prices            → BTC exchange rates, the captured answer
 *                                  of our own endpoint (ordpoolPricesFixture)
 *                                  with the time of the request,
 *                                  so a fiat column renders on regtest.
 *
 *   2. /api/status               → cat21-indexer-shape status (totalCats=0,
 *      /api/cats/numbers/:ipp/:p    lastSyncTime=null, empty cats lists).
 *      /api/cats/:ipp/:p           ordpool's wallet asset scanner hits
 *                                  these on every connect to identify cat
 *                                  sats among the wallet's UTXOs. On
 *                                  regtest there are no cats, so empty
 *                                  responses are correct AND let the
 *                                  scanner finish (vs. hanging on ECONNREFUSED).
 *
 *   3. /api/*                    → reverse-proxy to the Esplora server path-for-path,
 *      for the routes the ordpool backend opens (ordpool-public-routes.ts):
 *      /api/address/<addr>/utxo, /api/tx/<txid>, /api/tx (broadcast), ...
 *      Every other esplora route answers an empty 404, as it does there.
 *      Any other path it does not serve itself answers 404, as
 *      api.ordpool.space does: esplora is reachable under /api only.
 *
 * Every response carries `cache-control: no-store` so a "no UTXOs yet"
 * empty body from before funding doesn't get replayed from the browser
 * cache after the wallet is funded + page reloaded.
 *
 * Zero npm deps; uses node:http only. Run as:
 *
 *   node fees-esplora-stub.mjs
 *
 * inside the stack's slot environment: it listens on E2E_FEES_STUB_PORT and
 * proxies to the Esplora server on E2E_ESPLORA_HOST_PORT (e2e/stack-ports.ts). PORT and
 * ESPLORA_URL override either; with neither it does not start.
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { URL } from 'node:url';

const { chainStack, stackPort } = createRequire(import.meta.url)('../../dist-e2e/stack-ports.js');

const PORT = Number(process.env.PORT ?? stackPort('feesStub'));
const ESPLORA_URL = process.env.ESPLORA_URL ?? chainStack().urls.esplora;
// Optional. Set in the ordpool workflow because that frontend's
// StateService.recommendedFees$ is fed by mempool's WebSocket
// pipeline, not by the SDK's REST poll. The cat21-indexer workflow
// leaves WS_ENABLED unset — its fee picker reads
// SDK.recommendedFees$ which polls /api/v1/fees/precise directly,
// so it doesn't need a fake WS at all.
const WS_ENABLED = process.env.WS_ENABLED === '1';

const DEFAULT_FEES = {
  fastestFee: 5,
  halfHourFee: 3,
  hourFee: 1,
  economyFee: 1,
  minimumFee: 1,
};

// The rates /api/v1/prices answers with by default: ordpool.space's own
// endpoint, captured once (`ordpoolPricesFixture`, the same function the
// ordpool-sdk/e2e barrel exports). A lane that needs a different rate sets it
// with POST /admin/prices; the default stays the captured answer. Its `time` is
// that of each request, as from a backend that just read the rates: a page that
// ignores an old rate shows its fiat column. A posted `time` stays as posted.
const { ordpoolPricesFixture } = createRequire(import.meta.url)('../../dist-e2e/regtest/ordpool-prices-fixture.js');
const { isOrdpoolPublicRoute, ordpoolPublicQuery } = createRequire(import.meta.url)('../../dist-e2e/regtest/ordpool-public-routes.js');
const { time: _capturedTime, ...DEFAULT_PRICES } = ordpoolPricesFixture().body;
let currentPrices = { ...DEFAULT_PRICES };

// Live state — mutable so a test can POST /admin/fees with a "hot
// mempool" preset before opening the page. Both the REST poll AND
// the next WS broadcast read off this object.
let currentFees = { ...DEFAULT_FEES };

// Live ord /output overrides, keyed by "<txid>:<vout>". A regtest spec that
// just minted a cat at a known outpoint POSTs the REAL cat number here via
// /admin/output, so the backend's getCatsAtOutput is checked against the
// actual minted cat instead of a constant (breaks the stub-vs-stub
// circularity the orderbook assertion otherwise has).
const outputOverrides = new Map();

const EMPTY_STATUS_BODY = JSON.stringify({
  totalCats: 0,
  lastSyncTime: null,
});

function emptyCatsBody(itemsPerPage, currentPage) {
  return JSON.stringify({
    currentPage: Number(currentPage) || 1,
    itemsPerPage: Number(itemsPerPage) || 12,
    totalCount: 0,
    totalPages: 0,
    data: [],
  });
}

const CORS_BASE = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': '*',
  'cache-control': 'no-store, no-cache, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
};

const esplora = new URL(ESPLORA_URL);

// Optional: the real ordpool backend of the regtest compose (profile
// `ordpool-backend`). When set, the start page's block list (/api/v1/blocks)
// and the WebSocket's `blocks` come from it, built by the backend's own code
// from the regtest chain. Only a local address is accepted, so a lane can
// never read from a production backend: anything else stops the stub here.
const LOCAL_BACKEND_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|::1|ordpool-backend|[a-z0-9][a-z0-9-]*-ordpool-backend)$/;
let backend = null;
if (process.env.ORDPOOL_BACKEND_URL) {
  const candidate = new URL(process.env.ORDPOOL_BACKEND_URL);
  if (!LOCAL_BACKEND_HOST.test(candidate.hostname)) {
    console.error(`ORDPOOL_BACKEND_URL must be a local address (localhost or the compose service), not ${candidate.hostname}`);
    process.exit(1);
  }
  backend = candidate;
}

/**
 * GET `path` on the local backend, parsed. Rejects when the backend does not
 * answer it, so a dead backend fails the lane instead of reading as empty.
 */
async function backendJson(path) {
  const res = await fetch(new URL(path, backend), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`ordpool backend answered ${res.status} for ${path}`);
  return res.json();
}

function jsonResponse(res, body) {
  res.writeHead(200, {
    'content-type': 'application/json',
    ...CORS_BASE,
  });
  res.end(body);
}

function proxyToEsplora(req, res, upstreamPath) {
  // Strip browser-side hop-by-hop / cache / origin headers, esplora
  // doesn't need them and the stub's own `host:` is misleading once the
  // request is forwarded.
  const upstreamHeaders = { ...req.headers };
  for (const h of ['host', 'origin', 'referer', 'cookie', 'if-none-match',
    'if-modified-since', 'cache-control', 'connection']) {
    delete upstreamHeaders[h];
  }
  const upstream = http.request({
    hostname: esplora.hostname,
    port: esplora.port || 80,
    method: req.method,
    path: upstreamPath,
    headers: upstreamHeaders,
  }, (upRes) => {
    const headers = {
      ...upRes.headers,
      ...CORS_BASE, // overrides cache-control etc. coming from esplora
    };
    // Log non-trivial responses so a "stub returned [] when it shouldn't"
    // failure has something to grep for in fees-stub.log.
    if (/\/address\/.*\/utxo/.test(upstreamPath)) {
      // We buffer the whole body to log it, then re-emit it as a fresh
      // discrete `res.end(buffer)`. The upstream framing headers describe
      // the UPSTREAM wire body, not these re-emitted bytes, so drop
      // content-length / transfer-encoding / content-encoding and let Node
      // recompute content-length for the new buffer. A forwarded stale
      // framing header truncates or hangs the UTXO JSON in the browser.
      const bufferedHeaders = { ...headers };
      delete bufferedHeaders['content-length'];
      delete bufferedHeaders['transfer-encoding'];
      delete bufferedHeaders['content-encoding'];
      const chunks = [];
      upRes.on('data', (c) => chunks.push(c));
      upRes.on('end', () => {
        const body = Buffer.concat(chunks);
        console.log(
          `[utxo] ${req.method} ${upstreamPath} → ${upRes.statusCode} ${body.length}B ${body.length < 200 ? body.toString() : '…'}`,
        );
        res.writeHead(upRes.statusCode ?? 502, bufferedHeaders);
        res.end(body);
      });
      upRes.on('error', (err) => {
        // A late upstream error can fire after we've already answered;
        // guard writeHead to avoid ERR_HTTP_HEADERS_SENT.
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(502, { 'content-type': 'text/plain', ...CORS_BASE });
        res.end(`upstream read error: ${err.message}`);
      });
      return;
    }
    // Streaming branch: writeHead fires before the pipe below, so a
    // mid-stream upstream error arrives after headers are sent — tear the
    // socket down instead of a second (throwing) writeHead.
    upRes.on('error', (err) => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'content-type': 'text/plain', ...CORS_BASE });
      res.end(`upstream read error: ${err.message}`);
    });
    res.writeHead(upRes.statusCode ?? 502, headers);
    upRes.pipe(res);
  });
  upstream.on('error', (err) => {
    // If a streamed response already put headers on the wire, we can't
    // send a 502 status — just destroy the socket.
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(502, { 'content-type': 'text/plain', ...CORS_BASE });
    res.end(`upstream esplora error: ${err.message}`);
  });
  req.pipe(upstream);
}

const CATS_NUMBERS_RE = /^\/api\/cats\/numbers\/(\d+)\/(\d+)\/?$/;
const CATS_PAGE_RE = /^\/api\/cats\/(\d+)\/(\d+)\/?$/;

const server = http.createServer((req, res) => {
  // Match local routes against the path only — a trailing `?foo` must not
  // push /api/status or /output/... into the esplora proxy. The proxy
  // branch keeps forwarding the full `req.url` so the query reaches esplora.
  const pathname = req.url.split('?')[0];
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'access-control-allow-headers': '*',
      ...CORS_BASE,
    });
    res.end();
    return;
  }
  if (pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain', ...CORS_BASE });
    res.end('ok');
    return;
  }
  // Both fee routes the mempool backend has: `/precise` is what the SDK's
  // recommendedFees$ polls, `/recommended` is what third-party callers use.
  if (req.method === 'GET' && (pathname === '/api/v1/fees/precise' || pathname === '/api/v1/fees/recommended')) {
    jsonResponse(res, JSON.stringify(currentFees));
    return;
  }
  // Admin: swap the active fee preset + re-broadcast to every WS
  // client so the picker reflects the change without a reload.
  //   POST /admin/fees      body: a (partial) RecommendedFees JSON
  //   POST /admin/fees/reset    no body — restores DEFAULT_FEES
  if (req.method === 'POST' && pathname === '/admin/fees') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const incoming = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        currentFees = { ...DEFAULT_FEES, ...incoming };
        broadcastSnapshot();
        console.log(`[admin] fees → ${JSON.stringify(currentFees)}`);
        res.writeHead(204, CORS_BASE);
        res.end();
      } catch (err) {
        res.writeHead(400, { 'content-type': 'text/plain', ...CORS_BASE });
        res.end(`bad json: ${err.message}`);
      }
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/admin/fees/reset') {
    currentFees = { ...DEFAULT_FEES };
    broadcastSnapshot();
    console.log(`[admin] fees → reset to default`);
    res.writeHead(204, CORS_BASE);
    res.end();
    return;
  }
  // The start page's block list: from the real backend when one is set, a
  // 404 otherwise (as the esplora proxy would answer it).
  if (req.method === 'GET' && /^\/api\/v1\/blocks(\/\d+)?\/?$/.test(pathname)) {
    if (!backend) {
      res.writeHead(404, { 'content-type': 'text/plain', ...CORS_BASE });
      res.end('no ordpool backend for /api/v1/blocks');
      return;
    }
    backendJson(pathname).then(
      (blocks) => jsonResponse(res, JSON.stringify(blocks)),
      (err) => {
        res.writeHead(502, { 'content-type': 'text/plain', ...CORS_BASE });
        res.end(`ordpool backend unreachable: ${err.message}`);
      },
    );
    return;
  }
  // Mempool statistics: the regtest backend runs without them
  // (STATISTICS_ENABLED=false), so the chart has no rows.
  if (req.method === 'GET' && /^\/api\/v1\/statistics\/[0-9a-z]+\/?$/.test(pathname)) {
    jsonResponse(res, '[]');
    return;
  }
  if (req.method === 'GET' && pathname === '/api/v1/prices') {
    jsonResponse(res, JSON.stringify({ time: Math.floor(Date.now() / 1000), ...currentPrices }));
    return;
  }
  // Admin: set the rates, so a lane can render a wide fiat amount.
  //   POST /admin/prices        body: a (partial) prices JSON, merged over the captured default;
  //                             `time` (seconds) makes the rates as old as a test needs
  //   POST /admin/prices/reset  no body: restores the captured default
  if (req.method === 'POST' && pathname === '/admin/prices') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const incoming = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        // Only an object merges over the rates; a string or an array would
        // spread its characters or indexes into them.
        if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) {
          throw new Error('expected a JSON object of rates');
        }
        currentPrices = { ...DEFAULT_PRICES, ...incoming };
        console.log(`[admin] prices → ${JSON.stringify(currentPrices)}`);
        res.writeHead(204, CORS_BASE);
        res.end();
      } catch (err) {
        res.writeHead(400, { 'content-type': 'text/plain', ...CORS_BASE });
        res.end(`bad json: ${err.message}`);
      }
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/admin/prices/reset') {
    currentPrices = { ...DEFAULT_PRICES };
    console.log(`[admin] prices → reset to default`);
    res.writeHead(204, CORS_BASE);
    res.end();
    return;
  }
  // Register the REAL cat(s) at a freshly-minted outpoint so /output answers
  // with them instead of the fixed fallback.
  //   POST /admin/output       body: { outpoint: "<txid>:<vout>", cats: number[], value?: number }
  //   POST /admin/output/reset no body — clears all overrides
  if (req.method === 'POST' && pathname === '/admin/output/reset') {
    outputOverrides.clear();
    res.writeHead(204, CORS_BASE);
    res.end();
    return;
  }
  if (req.method === 'POST' && pathname === '/admin/output') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const { outpoint, cats, value } = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        if (typeof outpoint !== 'string' || !Array.isArray(cats)) {
          throw new Error('outpoint (string) + cats (array) required');
        }
        outputOverrides.set(outpoint, {
          cats,
          inscriptions: [],
          runes: {},
          sat_ranges: [],
          value: typeof value === 'number' ? value : 546,
          script_pubkey: '',
        });
        console.log(`[admin] output ${outpoint} → cats ${JSON.stringify(cats)}`);
        res.writeHead(204, CORS_BASE);
        res.end();
      } catch (err) {
        res.writeHead(400, { 'content-type': 'text/plain', ...CORS_BASE });
        res.end(`bad json: ${err.message}`);
      }
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/status') {
    jsonResponse(res, EMPTY_STATUS_BODY);
    return;
  }
  // Stub ord's `/output/<txid>:<vout>` endpoint. Both the orderbook test
  // (Node fetch) and the cat21-indexer backend (ordClient.getCatsAtOutput)
  // query this to read the cats bundle on a UTXO. A spec that just minted a
  // cat registers the REAL number for its outpoint via /admin/output, so the
  // assertion + the backend validator check the actual cat (not a constant);
  // any other outpoint answers a fixed body. That body is not a clean coin to
  // the SDK's classifier: `cats:[0]` reports cat #0 on the outpoint, and empty
  // `sat_ranges` reads as not indexed. A funding scan wired here never
  // auto-picks the coin; wire it to the real ords instead (e2e/README.md).
  const outputMatch = req.method === 'GET' && /^\/output\/([0-9a-f]{64}):(\d+)/i.exec(pathname);
  if (outputMatch) {
    const outpoint = `${outputMatch[1]}:${outputMatch[2]}`;
    jsonResponse(res, JSON.stringify(outputOverrides.get(outpoint) ?? {
      cats: [0],
      inscriptions: [],
      runes: {},
      sat_ranges: [],
      value: 546,
      script_pubkey: '',
    }));
    return;
  }
  const numbersMatch = req.method === 'GET' && CATS_NUMBERS_RE.exec(pathname);
  if (numbersMatch) {
    jsonResponse(res, emptyCatsBody(numbersMatch[1], numbersMatch[2]));
    return;
  }
  const pageMatch = req.method === 'GET' && CATS_PAGE_RE.exec(pathname);
  if (pageMatch) {
    jsonResponse(res, emptyCatsBody(pageMatch[1], pageMatch[2]));
    return;
  }
  // Esplora answers under /api only, as on api.ordpool.space: a reader that
  // builds its URL without /api gets the same 404 here as in production.
  if (pathname.startsWith('/api/')) {
    if (!isOrdpoolPublicRoute(req.method, pathname.slice('/api'.length))) {
      console.log(`[api] ${req.method} ${pathname} → 404, no public route of the ordpool backend`);
      res.writeHead(404, CORS_BASE);
      res.end();
      return;
    }
    // /api/address/.../utxo → /address/.../utxo, with the query as the ordpool backend passes it on
    const query = ordpoolPublicQuery(req.url.slice('/api'.length));
    if ('status' in query) {
      console.log(`[api] ${req.method} ${req.url} → ${query.status}, ${query.body}`);
      res.writeHead(query.status, { 'content-type': 'text/plain; charset=utf-8', ...CORS_BASE });
      res.end(query.body);
      return;
    }
    proxyToEsplora(req, res, query.url);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', ...CORS_BASE });
  res.end(`Cannot ${req.method} ${pathname}`);
});

// `broadcastSnapshot` is hoisted into the outer scope but only does
// real work when the WS path is wired up below. Default no-op so the
// admin endpoints can call it unconditionally.
let broadcastSnapshot = () => {};
// Holds the WebSocketServer once created, so clean shutdown can close it
// (it holds the port) before closing the HTTP server. Stays null when
// WS is disabled or its setup failed.
let wss = null;

if (WS_ENABLED) {
  try {
  // ESM resolves bare imports against the script's directory, not cwd,
  // so a plain `import 'ws'` from this file fails even when invoked
  // from frontend/. Resolve the path explicitly against process.cwd()
  // and feed the resulting file:// URL to `import()`. The ordpool
  // workflow runs this stub from `frontend/` where `ws` is a transitive
  // dep of the mempool fork. WS_PACKAGE_DIR lets a caller override the
  // lookup (e.g. when bundling the stub elsewhere).
  const { default: nodePath } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const wsDir = process.env.WS_PACKAGE_DIR
    ?? nodePath.resolve(process.cwd(), 'node_modules/ws');
  const wsEntry = pathToFileURL(nodePath.join(wsDir, 'wrapper.mjs')).href;
  const { WebSocketServer, WebSocket } = await import(wsEntry);
  wss = new WebSocketServer({ server, path: '/api/v1/ws' });
  // Mempool's frontend sends a JSON command to subscribe to channels
  // (`{"action":"want","data":[...]}`). The state-service consumes
  // top-level keys on every incoming server message. We only need to
  // push `fees` once so `recommendedFees$` emits and the cat21-mint
  // empty-state stops gating on `!utxoLoading()`-after-`recommendedFees$`.
  // Anything we don't recognise we silently drop.
  // `buildFrame()` is recomputed every send so a mid-test
  // POST /admin/fees flips the picker tier values on the next
  // broadcast (or the next client's first `init`).
  function buildFrame() {
    const feeRange = [currentFees.minimumFee, currentFees.fastestFee];
    return JSON.stringify({
      fees: currentFees,
      'mempool-blocks': [
        { blockSize: 1_500_000, blockVSize: 750_000, nTx: 1, totalFees: 5_000, medianFee: currentFees.halfHourFee, feeRange },
      ],
      da: {
        progressPercent: 0,
        difficultyChange: 0,
        estimatedRetargetDate: Date.now() + 1209600000,
        remainingBlocks: 2016,
        remainingTime: 1209600000,
        previousRetarget: 0,
        previousTime: Math.floor(Date.now() / 1000),
        nextRetargetHeight: 2016,
        timeAvg: 600,
        adjustedTimeAvg: 600,
        timeOffset: 0,
        expectedBlocks: 0,
      },
      backendInfo: { hostname: 'regtest-stub', version: 'e2e', gitCommit: 'e2e' },
      // The fees-box-clickable component's `isLoading$` is a
      // combineLatest of `isLoadingWebSocket$` and
      // `loadingIndicators$.pipe(startWith({mempool:0}))` — it stays
      // true (and the picker stays in its skeleton-tile state) until
      // `loadingIndicators.mempool` reaches 100. Without this key the
      // fee picker never exits skeleton and a Playwright spec waiting
      // for `.fee-estimation-container .item a` to count 4 times out
      // (observed on run 27482094562).
      loadingIndicators: { mempool: 100 },
    });
  }
  broadcastSnapshot = () => {
    const frame = buildFrame();
    for (const client of wss.clients) {
      if (client.readyState === 1 /* OPEN */) client.send(frame);
    }
  };
  // The latest blocks for the frame, as the backend's own WebSocket sends
  // them (a lighter form than /api/v1/blocks), or none without a backend:
  // one connection to it, `init` and `want blocks`, its first `blocks`.
  const backendWsBlocks = () => new Promise((resolve) => {
    if (!backend) { resolve(null); return; }
    const url = new URL('/api/v1/ws', backend);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const client = new WebSocket(url.href);
    const finish = (blocks) => { clearTimeout(timer); try { client.close(); } catch { /* closing */ } resolve(blocks); };
    const timer = setTimeout(() => finish(null), 10_000);
    client.on('open', () => {
      client.send(JSON.stringify({ action: 'init' }));
      client.send(JSON.stringify({ action: 'want', data: ['blocks'] }));
    });
    client.on('message', (raw) => {
      let msg = null;
      try { msg = JSON.parse(raw.toString()); } catch { msg = null; }
      if (msg && Array.isArray(msg.blocks)) finish(msg.blocks);
    });
    client.on('error', () => finish(null));
  });
  const sendSnapshot = async (ws) => {
    const blocks = await backendWsBlocks();
    if (ws.readyState !== 1) return;
    // A configured backend that sent no blocks is dead: the client's
    // connection fails, so the lane does too, rather than rendering a page
    // with no blocks.
    if (backend && !Array.isArray(blocks)) {
      ws.close(1011, 'ordpool backend unreachable');
      return;
    }
    const frame = JSON.parse(buildFrame());
    if (Array.isArray(blocks)) frame.blocks = blocks;
    ws.send(JSON.stringify(frame));
  };
  wss.on('connection', (ws) => {
    console.log('[ws] client connected');
    void sendSnapshot(ws);
    ws.on('message', (raw) => {
      // mempool's client kicks off `{"action":"init"}` then `want` —
      // re-send the snapshot on every command so any state pivot lands.
      console.log(`[ws] ← ${raw.toString().slice(0, 200)}`);
      let command = null;
      try { command = JSON.parse(raw.toString()); } catch { command = null; }
      // A tracked projected block: an empty one, in the backend's shape.
      if (command && typeof command['track-mempool-block'] === 'number') {
        ws.send(JSON.stringify({ 'projected-block-transactions': { index: command['track-mempool-block'], sequence: 0, blockTransactions: [] } }));
        return;
      }
      void sendSnapshot(ws);
    });
    ws.on('close', () => console.log('[ws] client disconnected'));
  });
  } catch (err) {
    // A failing `ws` import (e.g. run from a dir without the transitive
    // dep) must NOT sink the whole stub — the fee/status/proxy paths need
    // no WS. Degrade to the no-op broadcastSnapshot and let the HTTP
    // server still bind. Set WS_PACKAGE_DIR if a real WS is required here.
    wss = null;
    console.error(`[ws] setup failed, continuing without WebSocket: ${err?.stack ?? err}`);
  }
}

// HOST unset: every address, which the containers of the stack need.
server.listen(PORT, process.env.HOST, () => {
  console.log(`fees-esplora-stub listening on :${server.address().port} → ${ESPLORA_URL}${WS_ENABLED ? ' (WS enabled)' : ''}`);
});

// Idempotent: a fast double-signal (SIGINT then SIGTERM) must not
// double-close. Close the WS server first — it holds the listening port
// via the shared HTTP server — then close the HTTP server itself.
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const closeHttp = () => server.close(() => process.exit(0));
  if (wss) {
    wss.close(closeHttp);
  } else {
    closeHttp();
  }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
