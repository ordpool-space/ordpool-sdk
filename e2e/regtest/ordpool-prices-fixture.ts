/** The answer of ordpool.space's `GET /api/v1/prices`, with where and when it was captured. */
export interface OrdpoolPricesFixture {
  source: string;
  capturedAt: string;
  /** The response body, as the endpoint sent it: BTC exchange rates by currency and the rates' `time`. */
  body: { time: number; USD: number; EUR: number; GBP: number; CAD: number; CHF: number; AUD: number; JPY: number };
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
export function ordpoolPricesFixture(): OrdpoolPricesFixture {
  return {
    source: 'GET https://api.ordpool.space/api/v1/prices',
    capturedAt: '2026-11-29T18:14:03Z',
    body: { time: 1795975204, USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 },
  };
}
