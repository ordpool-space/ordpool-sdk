// What bitcoind drops leaves rbitcoin too (core-removals/docker-compose.yml).
// The spec starts its own small stack and needs nothing of the shared one but
// its images, so the shared stack's setup does not run here.
const regtest = require('./jest.config.regtest.js');

/**
 * The per-wait bound here: rbitcoin acts on a report 60 s after it came
 * (`FollowTiming::DEFAULT.settle`), so the 30 s of the other lanes would end
 * before anything can happen. Far below the 600 s after which rbitcoin compares
 * its mempool without a report (`LIVENESS_SWEEP_SECS`).
 */
process.env.ORDPOOL_E2E_TIMEOUT_MS = String(90_000);

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  ...regtest,
  testPathIgnorePatterns: ['/node_modules/'],
  testMatch: ['<rootDir>/e2e/chain/core-removals.chain.spec.ts'],
  setupFilesAfterEnv: [],
  globalSetup: undefined,
  globalTeardown: undefined,
};
