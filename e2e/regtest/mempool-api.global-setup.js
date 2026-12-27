// Starts the fees stub for the regtest run: the `mempoolApiUrl` the specs give
// the SDK's readers (mempoolApiUrl). It
// answers esplora under /api like api.ordpool.space, so a reader that builds a
// URL against another form fails here as it would in production. Ready means
// /healthz answers; a stub that never answers fails the run.
// Also names the file the specs share when a transaction is lost (`waitForRelay`).
const { spawn } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { chainStack, stackPort, stackUrl } = require('../../dist-e2e/stack-ports.js');

async function start(service, esploraUrl) {
  const url = stackUrl(service);
  const env = { ...process.env, PORT: String(stackPort(service)), ESPLORA_URL: esploraUrl };
  const child = spawn(process.execPath, [path.join(__dirname, 'fees-esplora-stub.mjs')], { stdio: 'inherit', env });
  globalThis.__MEMPOOL_API_STUBS__.push(child);
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the fees stub exited (${child.exitCode}) before it answered ${url}/healthz`);
    try {
      if ((await fetch(`${url}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`the fees stub did not answer ${url}/healthz within 30 s`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

module.exports = async function startMempoolApi() {
  const { urls } = chainStack(); // a run without a stack of its own ends here, before anything starts
  process.env.ORDPOOL_E2E_LOSS_FILE = path.join(mkdtempSync(path.join(tmpdir(), 'ordpool-e2e-')), 'lost-transaction');
  globalThis.__MEMPOOL_API_STUBS__ = [];
  await start('feesStub', urls.esplora);
};
