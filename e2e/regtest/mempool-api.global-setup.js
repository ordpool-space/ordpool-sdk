// Starts the fees stub for the regtest run: the `mempoolApiUrl` the specs give
// the SDK's readers (mempoolApiUrl). It answers esplora under /api like
// api.ordpool.space, so a reader that builds a URL against another form fails
// here as it would in production. Ready means /healthz answers; a stub that
// never answers fails the run.
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chainStack, stackUrl } = require('../../dist-e2e/stack-ports.js');

module.exports = async function startMempoolApi() {
  chainStack(); // a run without a stack of its own ends here, before anything starts
  const url = stackUrl('feesStub');
  const child = spawn(process.execPath, [path.join(__dirname, 'fees-electrs-stub.mjs')], { stdio: 'inherit', env: process.env });
  globalThis.__MEMPOOL_API_STUB__ = child;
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
};
