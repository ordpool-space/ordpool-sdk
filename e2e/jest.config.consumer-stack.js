// What bitcoind drops leaves rbitcoin too, on the stack the apps start
// (consumer-environment-bootstrap.sh). The spec asks bitcoind and rbitcoin
// alone, and that stack runs neither ord here, so the shared setup stays out.
// The per-wait bound and its reason are those of jest.config.core-removals.js.
const coreRemovals = require('./jest.config.core-removals.js');

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = { ...coreRemovals, testMatch: ['<rootDir>/e2e/chain/consumer-stack-removals.chain.spec.ts'] };
