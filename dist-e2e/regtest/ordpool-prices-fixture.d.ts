/** The answer of ordpool.space's `GET /api/v1/prices`, with where and when it was captured. */
export interface OrdpoolPricesFixture {
    source: string;
    capturedAt: string;
    /** The response body, as the endpoint sent it: BTC exchange rates by currency and the rates' `time`. */
    body: {
        time: number;
        USD: number;
        EUR: number;
        GBP: number;
        CAD: number;
        CHF: number;
        AUD: number;
        JPY: number;
    };
}
/**
 * BTC exchange rates for a fiat column on regtest, where no price exists: our
 * own endpoint's answer, captured once. The regtest stub serves `body` on
 * `/api/v1/prices` with the time of each request, and a spec can serve it
 * through `page.route` the same way. With the captured `time` the rates are old,
 * and a page that ignores old rates shows none.
 * A fresh object on every call, so a caller that changes it changes only its
 * copy.
 */
export declare function ordpoolPricesFixture(): OrdpoolPricesFixture;
//# sourceMappingURL=ordpool-prices-fixture.d.ts.map