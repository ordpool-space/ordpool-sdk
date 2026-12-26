// Public e2e helper surface, compiled to dist-e2e/ (tsconfig.e2e.json) and
// exposed as the `ordpool-sdk/e2e` subpath. Consumers import the wallet
// onboarders + regtest helpers from here instead of copying the raw .ts out of
// node_modules (Node/Playwright won't strip-types .ts under node_modules; the
// compiled JS here needs no transpile step).
//
// @playwright/test is an OPTIONAL peer dep: only importers of this subpath need
// it (the compiled onboarders require it at runtime, resolved from the
// consumer's own copy). Non-testing consumers of ordpool-sdk/core never load
// this file and need nothing.
//
// The regtest HTTP stub (e2e/regtest/fees-esplora-stub.mjs) is NOT part of this
// surface: it is run as a script (`node .../fees-esplora-stub.mjs`), never
// imported, so it stays a plain .mjs shipped in the tarball.
export * from './playwright/onboard-unisat';
export * from './playwright/onboard-wizz';
export * from './playwright/wizz-offline-routes';
export * from './playwright/okx-offline-routes';
export * from './playwright/unisat-offline-routes';
export * from './playwright/xverse-offline-routes';
export * from './playwright/xverse-popup';
export * from './playwright/xverse-app-wallet';
export * from './playwright/xverse-app-link';
export * from './playwright/leather-offline-routes';
export * from './playwright/phantom-offline-routes';
export * from './playwright/cat21wallet-ord-routes';
export * from './playwright/alby-auto-approve';
export * from './playwright/alby-offline-routes';
export * from './playwright/onboard-leather';
export * from './playwright/cdp-click';
export * from './playwright/onboard-okx';
export * from './playwright/onboard-phantom';
export * from './playwright/onboard-alby';
export * from './playwright/onboard-cat21wallet';
export * from './playwright/onboard-xverse';
export * from './playwright/wallet-onboarders';
export * from './playwright/wallet-test-vectors';
export * from './playwright/approval-popup';
export * from './playwright/click-until-effect';
export * from './playwright/select-card';
export * from './regtest/rpc-types';
export * from './playwright/wallet-rejection';
export * from './playwright/wait-helpers';
export * from './playwright/browser-error-guard';
export * from './playwright/radix-checkbox';
export * from './playwright/cat21wallet-sign-popup';
export * from './regtest/dirty-coin-placement';
export * from './regtest/regtest-helpers';
export * from './regtest/esplora-synced';
export * from './regtest/node-mempool';
export * from './regtest/ordpool-prices-fixture';
export * from './regtest/ordpool-public-routes';
export * from './regtest/ordpool-backend-captures';
export * from './stack';
export * from './stack-slots';
export * from './playwright/workaround-wait-for-timeout';
export * from './playwright/okx-sign-popup';
export * from './playwright/decline-sign-popup';
export * from './playwright/launch-wallet-context';
export * from './playwright/net-log';
export * from './playwright/okx-connect-popup';
export * from './playwright/e2e-expect';
