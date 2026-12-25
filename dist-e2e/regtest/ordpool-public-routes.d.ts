/**
 * The Esplora routes `api.ordpool.space` opens under `/api`. The ordpool
 * backend answers every other one with an empty 404, although the server behind
 * it knows it, so a route missing here works against esplora and fails in
 * production. The regtest stand-in for that backend (`fees-esplora-stub.mjs`)
 * opens exactly these, and passes on exactly the query parameters below.
 *
 * Mirrors `PUBLIC_ESPLORA_ROUTES`, `publicQuery` and `electrsQuery` of
 * `backend/src/electrs-proxy-middleware.ts` and the maxima of
 * `backend/src/api/_ordpool/esplora-proxy-limits.ts` in ordpool-space/ordpool
 * at `ORDPOOL_PUBLIC_ROUTES_COMMIT`. A route or a parameter is added there
 * first, and then here together with the commit.
 */
export declare const ORDPOOL_PUBLIC_ROUTES_COMMIT = "34f140f65451dcc8bdf00bad9b1a6057fdfa2400";
/** Whether the ordpool backend hands `method` on `path` (without `/api` and without a query) to the Esplora server. */
export declare function isOrdpoolPublicRoute(method: string, path: string): boolean;
/** What the ordpool backend does with a query: hand `url` to esplora, or answer by itself. */
export type OrdpoolPublicQuery = {
    url: string;
} | {
    status: 400 | 501;
    body: string;
};
/**
 * What the ordpool backend does with the query of an open route when esplora
 * is behind it. `url` is path and query without `/api`. A request that needs a
 * paged history is refused with 501: esplora would ignore the parameters and
 * answer another page.
 */
export declare function ordpoolPublicQuery(url: string): OrdpoolPublicQuery;
//# sourceMappingURL=ordpool-public-routes.d.ts.map