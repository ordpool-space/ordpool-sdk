"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ORDPOOL_PUBLIC_ROUTES_COMMIT = void 0;
exports.isOrdpoolPublicRoute = isOrdpoolPublicRoute;
/**
 * The Esplora routes `api.ordpool.space` opens under `/api`. The ordpool
 * backend answers every other one with an empty 404, although the server behind
 * it knows it, so a route missing here works against electrs and fails in
 * production. The regtest stand-in for that backend (`fees-electrs-stub.mjs`)
 * opens exactly these.
 *
 * Mirrors `PUBLIC_ESPLORA_ROUTES` of `backend/src/electrs-proxy-middleware.ts`
 * in ordpool-space/ordpool at `ORDPOOL_PUBLIC_ROUTES_COMMIT`. A route is added
 * there first, and then here together with the commit.
 */
exports.ORDPOOL_PUBLIC_ROUTES_COMMIT = '34f140f65451dcc8bdf00bad9b1a6057fdfa2400';
const HASH = '[0-9a-fA-F]{64}';
/** What an address and a script hash both answer. */
const HISTORY = `(/txs|/txs/summary(/${HASH})?|/txs/chain(/${HASH})?|/txs/mempool|/utxo)?`;
const ROUTES = [
    ['GET', new RegExp(`^/tx/${HASH}(/hex|/status|/outspend/\\d+)?$`)],
    ['GET', /^\/txs\/outspends$/],
    ['POST', /^\/tx$/],
    ['POST', /^\/txs\/(test|package)$/],
    ['GET', new RegExp(`^/address/[^/]+${HISTORY}$`)],
    ['GET', new RegExp(`^/scripthash/${HASH}${HISTORY}$`)],
    ['GET', /^\/address-prefix\/[^/]+$/],
    ['GET', new RegExp(`^/block/${HASH}(/header|/txids|/txs/\\d+|/txid/\\d+)?$`)],
    ['GET', /^\/block-height\/\d+$/],
    ['GET', /^\/blocks\/tip\/height$/],
];
/** Whether the ordpool backend hands `method` on `path` (without `/api` and without a query) to the Esplora server. */
function isOrdpoolPublicRoute(method, path) {
    return ROUTES.some(([m, route]) => m === method && route.test(path));
}
//# sourceMappingURL=ordpool-public-routes.js.map