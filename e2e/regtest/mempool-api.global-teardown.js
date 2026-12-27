// Stops the fees stubs `mempool-api.global-setup.js` started and removes the folder it made.
const { rmSync } = require('node:fs');
const path = require('node:path');

module.exports = async function stopMempoolApi() {
  if (process.env.ORDPOOL_E2E_LOSS_FILE) rmSync(path.dirname(process.env.ORDPOOL_E2E_LOSS_FILE), { recursive: true, force: true });
  for (const child of globalThis.__MEMPOOL_API_STUBS__ ?? []) {
    if (child.exitCode !== null) continue;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
  }
};
