// Stops the fees stubs `mempool-api.global-setup.js` started.
module.exports = async function stopMempoolApi() {
  for (const child of globalThis.__MEMPOOL_API_STUBS__ ?? []) {
    if (child.exitCode !== null) continue;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
  }
};
