import {
  type PermalinkQuery,
  buildAcceptBidQueryParams,
  buildAskQueryParams,
  buildBidQueryParams,
  buildTransferQueryParams,
  parseAcceptBidQueryParams,
  parseAskQueryParams,
  parseBidQueryParams,
  parseTransferQueryParams,
} from './permalink.helper.js';

const REAL_TXID = 'ab49227cce490e2137872f7d08924187ee4f4bc7e8b3bda7ac63d7bba1d897df';
const REAL_P2WPKH = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8zeqchgx';
const REAL_P2TR = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxq7pkrz9';

describe('a parameter given more than once', () => {
  const OTHER_TXID = 'f'.repeat(64);
  const full: Record<string, [string, string]> = {
    ask: ['21000', '22000'], askPrice: ['21000', '22000'], payTo: [REAL_P2WPKH, REAL_P2TR], catNumber: ['42', '43'],
    fromAsk: ['1', '1'], bid: ['cHNidP8=', 'cHNidP9='], catTxid: [REAL_TXID, OTHER_TXID], catVout: ['0', '1'],
  };
  const outpoint = { txid: REAL_TXID, vout: 0 };
  /** Each parser with the whole answer, and what each parameter given twice takes out of it. */
  const parsers: Array<[string, (q: PermalinkQuery) => object, object, Record<string, object>]> = [
    ['ask', parseAskQueryParams, { askSats: 21000, sellerPaymentAddress: REAL_P2WPKH, catOutpoint: outpoint },
      { ask: { askSats: null }, payTo: { sellerPaymentAddress: null }, catTxid: { catOutpoint: null }, catVout: { catOutpoint: null } }],
    ['bid', parseBidQueryParams, { catNumber: 42, askSats: 21000, fromAsk: true, sellerPaymentAddress: REAL_P2WPKH, catOutpoint: outpoint },
      { catNumber: { catNumber: null }, askPrice: { askSats: null }, fromAsk: { fromAsk: false }, payTo: { sellerPaymentAddress: null }, catTxid: { catOutpoint: null }, catVout: { catOutpoint: null } }],
    ['accept', parseAcceptBidQueryParams, { bidBase64: 'cHNidP8=', catOutpoint: outpoint, bundleComplete: true },
      { bid: { bidBase64: null, bundleComplete: false }, catTxid: { catOutpoint: null, bundleComplete: false }, catVout: { catOutpoint: null, bundleComplete: false } }],
    ['transfer', parseTransferQueryParams, { catNumber: 42, catOutpoint: outpoint },
      { catNumber: { catNumber: null }, catTxid: { catOutpoint: null }, catVout: { catOutpoint: null } }],
  ];
  const cases = parsers.flatMap(([name, parse, whole, without]) => Object.entries(without).map(([key, missing]) => [name, key, parse, { ...whole, ...missing }] as const));
  const once = Object.entries(full).map(([key, [value]]) => [key, value]);

  it.each(cases)('%s link, %s twice: that value is missing, the rest is read', (_, key, parse, expected) => {
    expect(parse({ ...Object.fromEntries(once), [key]: full[key] })).toEqual(expected);
    expect(parse(new URLSearchParams([...once, [key, full[key][1]]]))).toEqual(expected);
  });

  it.each(parsers)('%s link: a list with one entry is that entry, an empty one is missing', (_, parse, whole, without) => {
    expect(parse(Object.fromEntries(once.map(([key, value]) => [key, [value]])))).toEqual(whole);
    const [key] = Object.keys(without);
    expect(parse({ ...Object.fromEntries(once), [key]: [] })).toEqual({ ...whole, ...without[key] });
  });
});

describe('permalink helpers', () => {
  describe('ask permalink', () => {
    it('builds and parses a valid ask query (legacy — no payTo)', () => {
      const params = buildAskQueryParams({ askSats: 21000 });
      expect(params).toEqual({ ask: '21000' });
      expect(parseAskQueryParams(new URLSearchParams(params))).toEqual({
        askSats: 21000,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
    });

    it('builds and parses an ask with the seller payment address', () => {
      const params = buildAskQueryParams({ askSats: 21000, sellerPaymentAddress: REAL_P2WPKH });
      expect(params).toEqual({ ask: '21000', payTo: REAL_P2WPKH });
      expect(parseAskQueryParams(new URLSearchParams(params))).toEqual({
        askSats: 21000,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: null,
      });
    });

    it('accepts P2TR payment addresses too (some wallets use them)', () => {
      const params = buildAskQueryParams({ askSats: 1, sellerPaymentAddress: REAL_P2TR });
      expect(params['payTo']).toBe(REAL_P2TR);
    });

    it('rejects garbage sellerPaymentAddress at build time', () => {
      expect(() =>
        buildAskQueryParams({ askSats: 21000, sellerPaymentAddress: 'not-an-address' }),
      ).toThrow(/valid Bitcoin address/);
      expect(() =>
        buildAskQueryParams({ askSats: 21000, sellerPaymentAddress: '' }),
      ).toThrow(/valid Bitcoin address/);
    });

    it('rejects non-positive askSats at build time', () => {
      expect(() => buildAskQueryParams({ askSats: 0 })).toThrow(/positive integer/);
      expect(() => buildAskQueryParams({ askSats: -1 })).toThrow(/positive integer/);
      expect(() => buildAskQueryParams({ askSats: 1.5 })).toThrow(/positive integer/);
    });

    it('parse returns both fields null when the params are missing', () => {
      expect(parseAskQueryParams(new URLSearchParams())).toEqual({
        askSats: null,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
    });

    it('parse rejects tampered ask values', () => {
      for (const bad of ['abc', '-100', '0', '1.5', '1000 ', ' 1000', '1e5']) {
        expect(parseAskQueryParams({ ask: bad })).toEqual({
          askSats: null,
          sellerPaymentAddress: null,
          catOutpoint: null,
        });
      }
    });

    it('parse silently drops a tampered payTo — consumer address decoder catches it before signing', () => {
      expect(parseAskQueryParams({ ask: '21000', payTo: 'evil-string' })).toEqual({
        askSats: 21000,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
    });

    it('parses ask values that survive a round-trip through URLSearchParams', () => {
      const url = new URL(`https://cat21.space/cat/42?ask=99999&payTo=${REAL_P2WPKH}`);
      expect(parseAskQueryParams(url.searchParams)).toEqual({
        askSats: 99999,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: null,
      });
    });

    it('builds and parses catOutpoint (pins the seller intent to a specific UTXO)', () => {
      const params = buildAskQueryParams({
        askSats: 21000,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: { txid: REAL_TXID, vout: 0 },
      });
      expect(params).toEqual({
        ask: '21000',
        payTo: REAL_P2WPKH,
        catTxid: REAL_TXID,
        catVout: '0',
      });
      expect(parseAskQueryParams(new URLSearchParams(params))).toEqual({
        askSats: 21000,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: { txid: REAL_TXID, vout: 0 },
      });
    });

    it('rejects malformed catOutpoint at build time', () => {
      expect(() =>
        buildAskQueryParams({
          askSats: 21000,
          catOutpoint: { txid: 'not-hex', vout: 0 },
        }),
      ).toThrow(/catOutpoint\.txid/);
      expect(() =>
        buildAskQueryParams({
          askSats: 21000,
          catOutpoint: { txid: REAL_TXID, vout: -1 },
        }),
      ).toThrow(/catOutpoint\.vout/);
    });

    it('parse silently drops a tampered catOutpoint — same defence-in-depth as payTo', () => {
      const parsed = parseAskQueryParams({
        ask: '21000',
        payTo: REAL_P2WPKH,
        catTxid: 'ab', // too short
        catVout: '0',
      });
      expect(parsed.catOutpoint).toBeNull();
    });
  });

  describe('bid permalink', () => {
    it('builds bare "make me a bid" params when no askSats is given', () => {
      const params = buildBidQueryParams({ catNumber: 42 });
      expect(params).toEqual({ catNumber: '42' });
    });

    it('builds full "responding to ask" params when askSats is given', () => {
      const params = buildBidQueryParams({ catNumber: 42, askSats: 21000 });
      expect(params).toEqual({ catNumber: '42', askPrice: '21000', fromAsk: '1' });
    });

    it('builds with sellerPaymentAddress forwarded from the ask permalink', () => {
      const params = buildBidQueryParams({
        catNumber: 42,
        askSats: 21000,
        sellerPaymentAddress: REAL_P2WPKH,
      });
      expect(params).toEqual({
        catNumber: '42',
        askPrice: '21000',
        fromAsk: '1',
        payTo: REAL_P2WPKH,
      });
    });

    it('parses fully-populated params', () => {
      const parsed = parseBidQueryParams(
        new URLSearchParams({ catNumber: '42', askPrice: '21000', fromAsk: '1', payTo: REAL_P2WPKH }),
      );
      expect(parsed).toEqual({
        catNumber: 42,
        askSats: 21000,
        fromAsk: true,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: null,
      });
    });

    it('parses without askSats — buyer landed on a bare make-bid link', () => {
      const parsed = parseBidQueryParams(new URLSearchParams({ catNumber: '42' }));
      expect(parsed).toEqual({
        catNumber: 42,
        askSats: null,
        fromAsk: false,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
    });

    it('rejects tampered catNumber at parse time', () => {
      expect(parseBidQueryParams({ catNumber: 'abc' })).toEqual({
        catNumber: null,
        askSats: null,
        fromAsk: false,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
      expect(parseBidQueryParams({ catNumber: '-1' })).toEqual({
        catNumber: null,
        askSats: null,
        fromAsk: false,
        sellerPaymentAddress: null,
        catOutpoint: null,
      });
    });

    it('rejects negative catNumber at build time', () => {
      expect(() => buildBidQueryParams({ catNumber: -1 })).toThrow(/non-negative integer/);
      expect(() => buildBidQueryParams({ catNumber: 1.5 })).toThrow(/non-negative integer/);
    });

    it('fromAsk only fires on exact string "1" — no truthy-coercion for future-proofing', () => {
      expect(parseBidQueryParams({ fromAsk: 'true' }).fromAsk).toBe(false);
      expect(parseBidQueryParams({ fromAsk: 'yes' }).fromAsk).toBe(false);
      expect(parseBidQueryParams({ fromAsk: '1' }).fromAsk).toBe(true);
    });

    it('builds and parses catOutpoint (forwarded from the ask permalink; pins seller intent to a specific UTXO)', () => {
      const params = buildBidQueryParams({
        catNumber: 42,
        askSats: 21000,
        sellerPaymentAddress: REAL_P2WPKH,
        catOutpoint: { txid: REAL_TXID, vout: 0 },
      });
      expect(params).toEqual({
        catNumber: '42',
        askPrice: '21000',
        fromAsk: '1',
        payTo: REAL_P2WPKH,
        catTxid: REAL_TXID,
        catVout: '0',
      });
      const parsed = parseBidQueryParams(new URLSearchParams(params));
      expect(parsed.catOutpoint).toEqual({ txid: REAL_TXID, vout: 0 });
    });
  });

  describe('accept-bid permalink', () => {
    it('builds and parses a valid one-click bundle', () => {
      const params = buildAcceptBidQueryParams({
        bidBase64: 'cHNidP8B==',
        catOutpoint: { txid: REAL_TXID, vout: 0 },
      });
      expect(params).toEqual({
        bid: 'cHNidP8B==',
        catTxid: REAL_TXID,
        catVout: '0',
      });
      const parsed = parseAcceptBidQueryParams(new URLSearchParams(params));
      expect(parsed.bidBase64).toBe('cHNidP8B==');
      expect(parsed.catOutpoint).toEqual({ txid: REAL_TXID, vout: 0 });
      expect(parsed.bundleComplete).toBe(true);
    });

    it('builds a bid-only bundle when catOutpoint is omitted (seller picks in the UI)', () => {
      const params = buildAcceptBidQueryParams({ bidBase64: 'cHNidP8B==' });
      expect(params).toEqual({ bid: 'cHNidP8B==' });
      const parsed = parseAcceptBidQueryParams(new URLSearchParams(params));
      expect(parsed.bidBase64).toBe('cHNidP8B==');
      expect(parsed.catOutpoint).toBeNull();
      expect(parsed.bundleComplete).toBe(false);
    });

    it('rejects uppercase-hex txid by lowercasing on build (invariant: URL is canonical lowercase)', () => {
      const params = buildAcceptBidQueryParams({
        bidBase64: 'x',
        catOutpoint: { txid: REAL_TXID.toUpperCase(), vout: 0 },
      });
      expect(params['catTxid']).toBe(REAL_TXID);
    });

    it('parse reports bundleComplete=false when bid is missing', () => {
      const parsed = parseAcceptBidQueryParams({ catTxid: REAL_TXID, catVout: '0' });
      expect(parsed.bidBase64).toBeNull();
      expect(parsed.catOutpoint).toEqual({ txid: REAL_TXID, vout: 0 });
      expect(parsed.bundleComplete).toBe(false);
    });

    it('parse reports bundleComplete=false when catOutpoint is missing', () => {
      const parsed = parseAcceptBidQueryParams({ bid: 'cHNidP8B==' });
      expect(parsed.bidBase64).toBe('cHNidP8B==');
      expect(parsed.catOutpoint).toBeNull();
      expect(parsed.bundleComplete).toBe(false);
    });

    it('rejects a short txid at build time', () => {
      expect(() =>
        buildAcceptBidQueryParams({
          bidBase64: 'x',
          catOutpoint: { txid: 'ab', vout: 0 },
        }),
      ).toThrow(/64-hex/);
    });

    it('rejects a non-integer vout at build time', () => {
      expect(() =>
        buildAcceptBidQueryParams({
          bidBase64: 'x',
          catOutpoint: { txid: REAL_TXID, vout: -1 },
        }),
      ).toThrow(/non-negative integer/);
      expect(() =>
        buildAcceptBidQueryParams({
          bidBase64: 'x',
          catOutpoint: { txid: REAL_TXID, vout: 1.5 },
        }),
      ).toThrow(/non-negative integer/);
    });

    it('parse defends against tampered non-hex txid', () => {
      const parsed = parseAcceptBidQueryParams({
        bid: 'x',
        catTxid: 'zz49227cce490e2137872f7d08924187ee4f4bc7e8b3bda7ac63d7bba1d897df',
        catVout: '0',
      });
      expect(parsed.catOutpoint).toBeNull();
    });
  });

  describe('transfer permalink', () => {
    it('builds with catNumber only — page falls back to picker for the outpoint', () => {
      expect(buildTransferQueryParams({ catNumber: 42 })).toEqual({ catNumber: '42' });
    });

    it('builds with catNumber + outpoint for deep-link', () => {
      expect(
        buildTransferQueryParams({
          catNumber: 42,
          catOutpoint: { txid: REAL_TXID, vout: 0 },
        }),
      ).toEqual({ catNumber: '42', catTxid: REAL_TXID, catVout: '0' });
    });

    it('parses both flavours', () => {
      expect(parseTransferQueryParams(new URLSearchParams({ catNumber: '42' }))).toEqual({
        catNumber: 42,
        catOutpoint: null,
      });
      expect(
        parseTransferQueryParams(
          new URLSearchParams({ catNumber: '42', catTxid: REAL_TXID, catVout: '3' }),
        ),
      ).toEqual({ catNumber: 42, catOutpoint: { txid: REAL_TXID, vout: 3 } });
    });
  });
});
