// The electrs lane: ordpool-electrs stands by as the fallback for rbitcoin, so
// what the SDK asks of an Esplora server is proven against it as well. Runs in a
// stack started with ESPLORA_SERVER=electrs, which holds both servers, because
// esplora-servers compares their answers.
const { esploraServer } = require('../dist-e2e/stack-ports.js');
const regtest = require('./jest.config.regtest.js');

if (esploraServer() !== 'electrs') throw new Error('The electrs lane needs a stack started with ESPLORA_SERVER=electrs');

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  ...regtest,
  testPathIgnorePatterns: ['/node_modules/'],
  testMatch: [
    ...['esplora-servers', 'server-calls-esplora', 'accepted-later', 'fresh-coins', 'core-actions', 'replaced-input'].map((name) => `<rootDir>/e2e/chain/${name}.chain.spec.ts`),
    // electrs refuses a transaction of a block in other words than rbitcoin (esplora-differences.ts).
    ...['sent-by-own-wallet', 'inscribe-package-broadcast'].map((name) => `<rootDir>/e2e/regtest/${name}.spec.ts`),
  ],
};
