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
export declare const ORDPOOL_PUBLIC_ROUTES_COMMIT = "34f140f65451dcc8bdf00bad9b1a6057fdfa2400";
/** Whether the ordpool backend hands `method` on `path` (without `/api` and without a query) to the Esplora server. */
export declare function isOrdpoolPublicRoute(method: string, path: string): boolean;
//# sourceMappingURL=ordpool-public-routes.d.ts.map