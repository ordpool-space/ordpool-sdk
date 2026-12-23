"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ORDPOOL_PUBLIC_ROUTES_COMMIT = void 0;
exports.isOrdpoolPublicRoute = isOrdpoolPublicRoute;
exports.ordpoolPublicQuery = ordpoolPublicQuery;
/**
 * The Esplora routes `api.ordpool.space` opens under `/api`. The ordpool
 * backend answers every other one with an empty 404, although the server behind
 * it knows it, so a route missing here works against electrs and fails in
 * production. The regtest stand-in for that backend (`fees-electrs-stub.mjs`)
 * opens exactly these, and passes on exactly the query parameters below.
 *
 * Mirrors `PUBLIC_ESPLORA_ROUTES`, `publicQuery` and `electrsQuery` of
 * `backend/src/electrs-proxy-middleware.ts` and the maxima of
 * `backend/src/api/_ordpool/esplora-proxy-limits.ts` in ordpool-space/ordpool
 * at `ORDPOOL_PUBLIC_ROUTES_COMMIT`. A route or a parameter is added there
 * first, and then here together with the commit.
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
/** The parameters that are passed on. Any other is dropped, so it has no effect in production either. */
const QUERY_KEYS = new Set(['after_txid', 'txids', 'maxfeerate', 'limit', 'order', 'offset']);
/**
 * The parameters of the paged address history, with the shape of their value.
 * One that occurs twice or has another shape is dropped. electrs does not know
 * them.
 */
const PAGING_SHAPES = new Map([
    ['limit', /^[0-9]{1,4}$/],
    ['order', /^(asc|desc)$/],
    ['offset', /^[0-9]{1,9}$/],
]);
const MAX_SUMMARY_LIMIT = 5000;
const MAX_OUTSPENDS_TXIDS = 50;
/**
 * What the ordpool backend does with the query of an open route when electrs
 * is behind it. `url` is path and query without `/api`. A request that needs a
 * paged history is refused with 501: electrs would ignore the parameters and
 * answer another page.
 */
function ordpoolPublicQuery(url) {
    const q = url.indexOf('?');
    if (q === -1)
        return { url };
    const path = url.slice(0, q);
    const params = new URLSearchParams(url.slice(q + 1));
    const summary = /\/txs\/summary(\/|$)/.test(path);
    let changed = false;
    const drop = (key) => { params.delete(key); changed = true; };
    for (const key of new Set(params.keys())) {
        const shape = PAGING_SHAPES.get(key);
        const values = params.getAll(key);
        if (!QUERY_KEYS.has(key) || (shape && (values.length > 1 || !shape.test(values[0]))))
            drop(key);
    }
    // On /txs/chain the cursor is a part of the path.
    if (params.has('after_txid') && /\/txs\/chain(\/|$)/.test(path))
        drop('after_txid');
    // electrs answers a summary at its full length anyway, so asking for that much, or more, is no paging.
    if (summary && Number(params.get('limit') ?? 0) >= MAX_SUMMARY_LIMIT)
        drop('limit');
    if ([...PAGING_SHAPES.keys()].some((key) => params.has(key)))
        return { status: 501, body: 'paging needs the rbitcoin upstream' };
    if (path === '/txs/outspends' && (params.get('txids') ?? '').split(',').length > MAX_OUTSPENDS_TXIDS) {
        return { status: 400, body: `at most ${MAX_OUTSPENDS_TXIDS} txids` };
    }
    if (!changed)
        return { url };
    const rest = params.toString();
    return { url: rest ? `${path}?${rest}` : path };
}
//# sourceMappingURL=ordpool-public-routes.js.map