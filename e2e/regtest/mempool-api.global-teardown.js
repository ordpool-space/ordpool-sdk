// Stops the fees stub `mempool-api.global-setup.js` started.
module.exports = async function stopMempoolApi() {
  const child = globalThis.__MEMPOOL_API_STUB__;
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  }
};
