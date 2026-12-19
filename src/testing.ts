// Captured responses for test doubles, as the `ordpool-sdk/testing` subpath.
//
// A lean barrel with a CommonJS emit behind its `require` condition, so a test
// helper running under Node loads it without the wallet-connector graph that
// `/core` carries. The `ordpool-sdk/e2e` wallet shields answer a wallet's fee
// lookup from here. Every test fixture is exported here and only here, so
// shipping code never imports one by accident and every consumer reads the
// same capture.
//
// It also carries pure builders for spec inputs that need a real signature
// (`buildSignedTestBid`, `signTestBip322Message`): `@scure` and `@noble`
// only, so they run in Node and in a browser.
export * from './cat21-mint/utxo-content.fixtures.js';
export * from './cat21-mint/coin-answers.fixtures.js';
export * from './cat21-mint/rune-answers.fixtures.js';
export * from './cat21-mint/recommended-fees.fixtures.js';
export * from './cat21-mint/precise-fees.fixtures.js';
export * from './cat21-mint/electrs-utxo.fixtures.js';
export * from './cat21-ord/cats-at-output.fixtures.js';
export * from './testing/bid-psbt.js';
export * from './testing/json-shape.js';
export * from './testing/bip322-signer.js';
