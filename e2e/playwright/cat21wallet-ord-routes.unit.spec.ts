/**
 * @test-kind unit
 * Real:   mainnetAddressOnRegtest, cat21OrdRegtestUrl, installCat21WalletOrdRoutes, wasCancelledByItsPage,
 *         closeCat21WalletPage, @scure/btc-signer
 * Faked:  the BrowserContext (route), the route (request/fetch/fulfill) and the page (goto/close), shapes:
 *         @playwright/test types; the ERR_ABORTED failure is the one Chromium reports for a read whose page
 *         navigated away (observed with Cat21 Wallet 1178faf, 2026-10-11)
 * Proves: Cat21 Wallet's ord.cat21.space reads go to the regtest cat21-ord and its ord.ordpool.space reads to stock
 *         ord, with its mainnet addresses as their regtest twins; its regtest bitcoin API is answered by the stack's
 *         Esplora server, whatever its port; a read its page cancelled ends quietly and any other forwarding failure fails loudly; a wallet page
 *         is navigated away before it closes
 */
import {
  CAT21_WALLET_API_HOST,
  CAT21_WALLET_FULL_ORD_HOST,
  CAT21_WALLET_ORD_HOST,
  CAT21_WALLET_REGTEST_API_HOST,
  cat21OrdRegtestUrl,
  electrsAnswerOnMainnet,
  installCat21WalletApiRoutes,
  regtestAddressOnMainnet,
  walletApiRegtestUrl,
  walletRegtestApiUrl,
  closeCat21WalletPage,
  installCat21WalletOrdRoutes,
  mainnetAddressOnRegtest,
  wasCancelledByItsPage,
} from './cat21wallet-ord-routes';

// The test seed's BIP-84 payment and BIP-86 ordinals addresses (account 0),
// with their regtest encodings computed outside @scure (a plain bech32 /
// bech32m re-encode of the same witness program under the `bcrt` prefix).
const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const PAYMENT_REGTEST = 'bcrt1qcr8te4kr609gcawutmrza0j4xv80jy8zeqchgx';
const ORDINALS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const ORDINALS_REGTEST = 'bcrt1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqvg32hk';

describe('mainnetAddressOnRegtest', () => {
  it('re-encodes a P2WPKH and a P2TR mainnet address for regtest', () => {
    expect(mainnetAddressOnRegtest(PAYMENT)).toBe(PAYMENT_REGTEST);
    expect(mainnetAddressOnRegtest(ORDINALS)).toBe(ORDINALS_REGTEST);
  });

  it.each(['address', 'status', '0', PAYMENT_REGTEST, 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l0'])(
    'has no regtest twin for %s',
    (segment) => {
      expect(mainnetAddressOnRegtest(segment)).toBeNull();
    },
  );
});

describe('cat21OrdRegtestUrl', () => {
  it('moves an /address read to the regtest ord, with the address translated', () => {
    expect(cat21OrdRegtestUrl(new URL(`https://ord.cat21.space/address/${ORDINALS}`), 'http://localhost:28080'))
      .toBe(`http://localhost:28080/address/${ORDINALS_REGTEST}`);
  });

  it('keeps paths without an address and the query string as they are', () => {
    expect(cat21OrdRegtestUrl(new URL('https://ord.cat21.space/status'), 'http://localhost:8080/'))
      .toBe('http://localhost:8080/status');
    expect(cat21OrdRegtestUrl(new URL('https://ord.cat21.space/output/ab%3A0?x=1'), 'http://localhost:8080'))
      .toBe('http://localhost:8080/output/ab%3A0?x=1');
  });
});

describe('CAT21_WALLET_ORD_HOST', () => {
  it.each([
    [`https://ord.cat21.space/address/${PAYMENT}`, true],
    ['https://ord.ordpool.space/output/ab:0', false],
    ['https://backend2.cat21.space/api/cats', false],
    ['http://localhost:8080/status', false],
  ])('matches %s: %s', (url, matches) => {
    expect(CAT21_WALLET_ORD_HOST.test(url)).toBe(matches);
  });
});

describe('installCat21WalletOrdRoutes', () => {
  type Handler = (route: unknown) => Promise<void>;

  it('fetches the regtest twin of the request and fulfils the wallet with that answer', async () => {
    const routes: { pattern: RegExp; handler: Handler }[] = [];
    await installCat21WalletOrdRoutes(
      { route: async (pattern: RegExp, handler: Handler) => { routes.push({ pattern, handler }); } } as never,
      { ordUrl: 'http://localhost:28080', ordStockUrl: 'http://localhost:28081' },
    );
    expect(routes.map((r) => r.pattern)).toEqual([CAT21_WALLET_ORD_HOST, CAT21_WALLET_FULL_ORD_HOST]);
    const url = `https://ord.cat21.space/address/${PAYMENT}`;
    expect(routes[0].pattern.test(url)).toBe(true);

    const regtestAnswer = { headers: () => ({ 'content-type': 'application/json' }) };
    const calls: { fetched?: string; fulfilled?: { response: unknown; headers: Record<string, string> } } = {};
    await routes[0].handler({
      request: () => ({ url: () => url }),
      fetch: async (o: { url: string }) => { calls.fetched = o.url; return regtestAnswer; },
      fulfill: async (o: { response: unknown; headers: Record<string, string> }) => { calls.fulfilled = o; },
    });
    expect(calls.fetched).toBe(`http://localhost:28080/address/${PAYMENT_REGTEST}`);
    expect(calls.fulfilled?.response).toBe(regtestAnswer);
    expect(calls.fulfilled?.headers).toEqual({ 'content-type': 'application/json', 'access-control-allow-origin': '*' });

    const coin = `https://ord.ordpool.space/output/${'ab'.repeat(32)}:0`;
    expect([routes[0].pattern.test(coin), routes[1].pattern.test(coin), routes[1].pattern.test(url)]).toEqual([false, true, false]);
    await routes[1].handler({
      request: () => ({ url: () => coin }),
      fetch: async (o: { url: string }) => { calls.fetched = o.url; return regtestAnswer; },
      fulfill: async () => undefined,
    });
    expect(calls.fetched).toBe(`http://localhost:28081/output/${'ab'.repeat(32)}:0`);
  });
});

describe('a read its page cancelled', () => {
  type Handler = (route: unknown) => Promise<void>;

  async function handler(): Promise<Handler> {
    const routes: Handler[] = [];
    await installCat21WalletOrdRoutes(
      { route: async (_pattern: RegExp, h: Handler) => { routes.push(h); } } as never,
      { ordUrl: 'http://localhost:28080' },
    );
    return routes[0];
  }

  /** A route whose forward rejects, for a request that failed with `errorText` (or did not fail). */
  function failingRoute(errorText: string | null) {
    const calls = { fulfilled: 0 };
    return {
      calls,
      route: {
        request: () => ({
          url: () => `https://ord.cat21.space/address/${PAYMENT}`,
          failure: () => (errorText === null ? null : { errorText }),
        }),
        fetch: async () => { throw new Error('route.fetch: Target page, context or browser has been closed'); },
        fulfill: async () => { calls.fulfilled += 1; },
      },
    };
  }

  it('wasCancelledByItsPage is ERR_ABORTED and nothing else', () => {
    expect(wasCancelledByItsPage({ failure: () => ({ errorText: 'net::ERR_ABORTED' }) })).toBe(true);
    expect(wasCancelledByItsPage({ failure: () => ({ errorText: 'net::ERR_CONNECTION_REFUSED' }) })).toBe(false);
    expect(wasCancelledByItsPage({ failure: () => null })).toBe(false);
  });

  it('ends without an answer when the page cancelled it', async () => {
    const r = failingRoute('net::ERR_ABORTED');
    await (await handler())(r.route);
    expect(r.calls.fulfilled).toBe(0);
  });

  it.each([['the request still alive', null], ['a refused connection', 'net::ERR_CONNECTION_REFUSED']])(
    'rethrows the forwarding error for %s',
    async (_name, errorText) => {
      const r = failingRoute(errorText);
      await expect((await handler())(r.route)).rejects.toThrow('route.fetch: Target page, context or browser has been closed');
      expect(r.calls.fulfilled).toBe(0);
    },
  );
});

describe('closeCat21WalletPage', () => {
  it('navigates the page away, then closes it', async () => {
    const steps: string[] = [];
    await closeCat21WalletPage({
      goto: async (url: string) => { steps.push(`goto ${url}`); return null; },
      close: async () => { steps.push('close'); },
    } as never);
    expect(steps).toEqual(['goto about:blank', 'close']);
  });
});

describe('Cat21 Wallet on api.ordpool.space: answered from the regtest stack', () => {
  type Handler = (route: unknown) => Promise<void>;
  const ESPLORA = 'http://localhost:3002';
  const STUB = 'http://localhost:4010';
  const TXID = 'a'.repeat(64);
  const at = (path: string, targets: { esploraUrl: string; backendUrl?: string } = { esploraUrl: ESPLORA, backendUrl: STUB }) =>
    walletApiRegtestUrl(new URL(`https://api.ordpool.space${path}`), targets);

  it('each request from the wallet\'s list goes where the stack answers it; the rest has no answer', () => {
    expect({
      utxo: at(`/api/address/${PAYMENT}/utxo`),
      txsPaged: at(`/api/address/${ORDINALS}/txs?after_txid=${TXID}`),
      summary: at(`/api/address/${PAYMENT}`),
      broadcast: at('/api/tx'),
      tx: at(`/api/tx/${TXID}`),
      outspends: at(`/api/txs/outspends?txids=${TXID},${'b'.repeat(64)}`),
      fees: at('/api/v1/fees/precise'),
      prices: at('/api/v1/prices'),
      feesWithoutStub: at('/api/v1/fees/precise', { esploraUrl: ESPLORA }),
      historicalPrice: at('/api/v1/historical-price?currency=USD&timestamp=1'),
      notAnAddress: at('/api/address/not-an-address/utxo'),
      other: at('/api/mempool/recent'),
      hostMatches: [CAT21_WALLET_API_HOST.test('https://api.ordpool.space/api/tx'), CAT21_WALLET_API_HOST.test('https://ord.ordpool.space/api/tx')],
    }).toEqual({
      utxo: `${ESPLORA}/address/${PAYMENT_REGTEST}/utxo`,
      txsPaged: `${ESPLORA}/address/${ORDINALS_REGTEST}/txs?after_txid=${TXID}`,
      summary: `${ESPLORA}/address/${PAYMENT_REGTEST}`,
      broadcast: `${ESPLORA}/tx`,
      tx: `${ESPLORA}/tx/${TXID}`,
      outspends: `${ESPLORA}/txs/outspends?txids=${TXID},${'b'.repeat(64)}`,
      fees: `${STUB}/api/v1/fees/precise`,
      prices: `${STUB}/api/v1/prices`,
      feesWithoutStub: null,
      historicalPrice: null,
      notAnAddress: null,
      other: null,
      hostMatches: [true, false],
    });
  });

  it('an esplora answer names the wallet\'s mainnet addresses again: the address summary, inputs and outputs', () => {
    expect([
      electrsAnswerOnMainnet({ address: PAYMENT_REGTEST, chain_stats: { tx_count: 1 } }),
      electrsAnswerOnMainnet([{ vin: [{ prevout: { scriptpubkey_address: PAYMENT_REGTEST } }], vout: [{ scriptpubkey_address: ORDINALS_REGTEST }, { scriptpubkey_type: 'op_return' }] }]),
      regtestAddressOnMainnet(PAYMENT),
    ]).toEqual([
      { address: PAYMENT, chain_stats: { tx_count: 1 } },
      [{ vin: [{ prevout: { scriptpubkey_address: PAYMENT } }], vout: [{ scriptpubkey_address: ORDINALS }, { scriptpubkey_type: 'op_return' }] }],
      null,
    ]);
  });

  async function handler(): Promise<Handler> {
    const routes: Handler[] = [];
    await installCat21WalletApiRoutes({ route: async (_p: RegExp, h: Handler) => { routes.push(h); } } as never, { esploraUrl: ESPLORA, backendUrl: STUB });
    return routes[0];
  }
  const answer = (body: unknown, contentType: string) => ({ ok: () => true, headers: () => ({ 'content-type': contentType }), json: async () => body });
  async function call(h: Handler, url: string, method: string, response: ReturnType<typeof answer>) {
    const c: { fetched?: string; fulfilled?: { response?: unknown; status?: number; headers: Record<string, string>; body?: string } } = {};
    await h({ request: () => ({ url: () => url, method: () => method }), fetch: async (o: { url: string }) => { c.fetched = o.url; return response; }, fulfill: async (o: never) => { c.fulfilled = o; } });
    return c;
  }

  it('an esplora read is fetched by the test process and rewritten to mainnet; the broadcast and the stub\'s prices pass through the browser as they came', async () => {
    const original = globalThis.fetch;
    const nodeFetched: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      nodeFetched.push(String(input));
      return new Response(JSON.stringify([{ vout: [{ scriptpubkey_address: PAYMENT_REGTEST }] }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const h = await handler();
      const txs = await call(h, `https://api.ordpool.space/api/address/${PAYMENT}/txs`, 'GET', answer(null, 'application/json'));
      const broadcastAnswer = answer(TXID, 'text/plain');
      const broadcast = await call(h, 'https://api.ordpool.space/api/tx', 'POST', broadcastAnswer);
      const pricesAnswer = answer({ USD: 1 }, 'application/json');
      const prices = await call(h, 'https://api.ordpool.space/api/v1/prices', 'GET', pricesAnswer);
      expect({
        txs: [nodeFetched, txs.fetched, txs.fulfilled?.status, JSON.parse(txs.fulfilled?.body ?? 'null'), txs.fulfilled?.headers['access-control-allow-origin']],
        broadcast: [broadcast.fetched, broadcast.fulfilled?.response === broadcastAnswer, broadcast.fulfilled?.body],
        prices: [prices.fetched, prices.fulfilled?.response === pricesAnswer, prices.fulfilled?.body],
      }).toEqual({
        txs: [[`${ESPLORA}/address/${PAYMENT_REGTEST}/txs`], undefined, 200, [{ vout: [{ scriptpubkey_address: PAYMENT }] }], '*'],
        broadcast: [`${ESPLORA}/tx`, true, undefined],
        prices: [`${STUB}/api/v1/prices`, true, undefined],
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('the regtest network asks the stack\'s Esplora server as it is, and the fees stub for the fee rates', () => {
    const regtest = (path: string, targets: { esploraUrl: string; backendUrl?: string } = { esploraUrl: ESPLORA, backendUrl: STUB }) =>
      walletRegtestApiUrl(new URL(`http://localhost:3010${path}`), targets);
    expect({
      tx: regtest(`/tx/${TXID}`),
      outspends: regtest(`/txs/outspends?txids=${TXID}`),
      utxo: regtest(`/address/${PAYMENT_REGTEST}/utxo`),
      fees: regtest('/v1/fees/precise'),
      feesWithoutStub: regtest('/v1/fees/precise', { esploraUrl: ESPLORA }),
      otherBackendPath: regtest('/v1/historical-price?currency=USD'),
      hostMatches: ['http://localhost:3010/tx/ab', 'http://localhost:30100/tx/ab', 'http://localhost:3011/tx/ab'].map((url) => CAT21_WALLET_REGTEST_API_HOST.test(url)),
    }).toEqual({
      tx: `${ESPLORA}/tx/${TXID}`,
      outspends: `${ESPLORA}/txs/outspends?txids=${TXID}`,
      utxo: `${ESPLORA}/address/${PAYMENT_REGTEST}/utxo`,
      fees: `${STUB}/api/v1/fees/precise`,
      feesWithoutStub: null,
      otherBackendPath: null,
      hostMatches: [true, false, false],
    });
  });

  it('a regtest answer keeps its regtest addresses', async () => {
    const routes: Array<{ pattern: RegExp; h: Handler }> = [];
    await installCat21WalletApiRoutes({ route: async (pattern: RegExp, h: Handler) => { routes.push({ pattern, h }); } } as never, { esploraUrl: ESPLORA });
    expect(routes.map((r) => r.pattern)).toEqual([CAT21_WALLET_API_HOST, CAT21_WALLET_REGTEST_API_HOST]);
    const original = globalThis.fetch;
    const body = { vout: [{ scriptpubkey_address: PAYMENT_REGTEST }] };
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const c = await call(routes[1].h, `http://localhost:3010/tx/${TXID}`, 'GET', answer(null, 'application/json'));
      expect([asked, c.fetched, JSON.parse(c.fulfilled?.body ?? 'null')]).toEqual([[`${ESPLORA}/tx/${TXID}`], undefined, body]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('a request nothing on the stack answers is aborted, never sent on', async () => {
    const h = await handler();
    const calls = { aborted: '', fetched: 0 };
    await h({ request: () => ({ url: () => 'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1' }), abort: async (e: string) => { calls.aborted = e; }, fetch: async () => { calls.fetched += 1; } });
    expect(calls).toEqual({ aborted: 'failed', fetched: 0 });
  });
});
