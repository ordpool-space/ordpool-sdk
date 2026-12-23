/**
 * @jest-environment node
 *
 * HTTP-touching spec: mocks `fetch`/`Response` (native in node, quirky under
 * jsdom). Same per-file node directive as the other network specs.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { makeWatchOnlyProbe } from './make-watch-only-probe.js';
import { cleanOutputFixture } from '../../cat21-mint/utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../../testing/content-scan.js';

const ESPLORA = 'https://api.ordpool.space';
const ORD = 'https://ord.ordpool.space';
const CAT21ORD = 'https://ord.cat21.space';

const CONFIG = { esploraApiUrl: ESPLORA, ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES };

// The captured regtest answers for a clean coin (utxo-content.fixtures.ts):
// stock ord's /output and cat21-ord's /output, both indexed and empty.
const CLEAN_OUTPUT = cleanOutputFixture().ord;
const NO_CATS = cleanOutputFixture().cat21Ord;

/** Drive the whole probe with a per-URL handler. */
function mockFetch(handler: (url: string) => { body: unknown; status?: number }) {
  const spy = jest.fn((url: string) => {
    const { body, status } = handler(url);
    return new Response(JSON.stringify(body), { status: status ?? 200 });
  });
  (globalThis as unknown as { fetch: typeof fetch }).fetch = spy as unknown as typeof fetch;
  return spy;
}

afterEach(() => { jest.restoreAllMocks(); });

describe('makeWatchOnlyProbe', () => {
  it('reports a single clean UTXO as funded, no cat', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) return { body: [{ txid: 'aa'.repeat(32), vout: 0, value: 12_000 }] };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(ORD)) return { body: CLEAN_OUTPUT };
      return { body: NO_CATS };
    });

    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1pclean');

    expect(result).toEqual({ funded: true, fundedSats: 12_000, hasCat: false });
  });

  it('excludes a cat UTXO from funds and reports hasCat from the cat index', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) return { body: [{ txid: 'cc'.repeat(32), vout: 0, value: 546 }] };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [42] } };
      if (url.startsWith(ORD)) return { body: CLEAN_OUTPUT };
      // cat21-ord /output: the UTXO holds the cat -> not clean
      return { body: { cats: ['cc'.repeat(32) + 'i0'], sat_ranges: [[500_000_000, 500_000_001]] } };
    });

    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1pcat');

    expect(result).toEqual({ funded: false, fundedSats: 0, hasCat: true });
  });

  it('sums only the clean UTXOs when funds and an inscription share the address', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) {
        return { body: [
          { txid: 'aa'.repeat(32), vout: 0, value: 12_000 },  // clean
          { txid: 'bb'.repeat(32), vout: 0, value: 8_000 },    // inscription
        ] };
      }
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(ORD) && url.includes('bb'.repeat(32))) {
        return { body: { inscriptions: ['bb'.repeat(32) + 'i0'], runes: null, sat_ranges: [[1_000_000_000, 1_000_000_010]] } };
      }
      if (url.startsWith(ORD)) return { body: CLEAN_OUTPUT };
      return { body: NO_CATS };
    });

    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1pmixed');

    expect(result).toEqual({ funded: true, fundedSats: 12_000, hasCat: false });
  });

  it('excludes an unclassifiable UTXO (ord error) from funds, conservatively', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) return { body: [{ txid: 'aa'.repeat(32), vout: 0, value: 12_000 }] };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(ORD)) return { body: 'boom', status: 502 };  // classifyOutpoint throws
      return { body: NO_CATS };
    });

    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1punknown');

    expect(result).toEqual({ funded: false, fundedSats: 0, hasCat: false });
  });

  it('fails when a coin of the answer has no value, rather than counting it into the balance', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) return { body: [{ txid: 'a'.repeat(64), vout: 0, status: { confirmed: true } }] };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      return { body: url.startsWith(ORD) ? CLEAN_OUTPUT : NO_CATS };
    });
    await expect(makeWatchOnlyProbe(CONFIG)('bcrt1pbroken')).rejects.toThrow(`the coin ${'a'.repeat(64)}:0 has no valid value`);
  });

  it('returns unfunded for an address with no UTXOs (esplora 404)', async () => {
    mockFetch((url) => {
      if (url.startsWith(ESPLORA)) return { body: 'not found', status: 404 };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      return { body: NO_CATS };
    });

    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1pempty');

    expect(result).toEqual({ funded: false, fundedSats: 0, hasCat: false });
  });
});

describe('makeWatchOnlyProbe: an outpoint electrs lists twice', () => {
  /**
   * Captured live from regtest electrs on 2026-09-12, moments after the
   * funding transaction confirmed: the SAME outpoint appears twice, once
   * confirmed and once not. Summing it naively reports 1 000 000 sats for an
   * address that received 500 000.
   */
  const DOUBLE_LISTED = [
    {
      txid: 'a8e8467c132d2198513552b56c4768f989c4af739a9d83b5df7cc60c6c2e708d',
      vout: 0,
      status: { confirmed: true, block_height: 552 },
      value: 500_000,
    },
    {
      txid: 'a8e8467c132d2198513552b56c4768f989c4af739a9d83b5df7cc60c6c2e708d',
      vout: 0,
      status: { confirmed: false },
      value: 500_000,
    },
  ];

  it('counts it once, so the balance is what the address actually holds', async () => {
    const spy = mockFetch((url) => {
      if (url.includes('/utxo')) return { body: DOUBLE_LISTED };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(CAT21ORD)) return { body: NO_CATS };
      return { body: CLEAN_OUTPUT };
    });
    const probe = makeWatchOnlyProbe(CONFIG);
    const result = await probe('bcrt1qexample');

    expect(result.fundedSats).toBe(500_000);
    expect(result.funded).toBe(true);

    // And exactly one outpoint is classified. (Each one is looked up at both
    // ord instances, so count distinct outpoints, not requests.)
    const classified = new Set(
      spy.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes('/output/'))
        .map((url) => url.slice(url.lastIndexOf('/output/') + '/output/'.length)),
    );
    expect([...classified]).toEqual(['a8e8467c132d2198513552b56c4768f989c4af739a9d83b5df7cc60c6c2e708d:0']);
  });

  it('counts it once whichever order the two copies arrive in', async () => {
    mockFetch((url) => {
      if (url.includes('/utxo')) return { body: [DOUBLE_LISTED[1], DOUBLE_LISTED[0]] };
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(CAT21ORD)) return { body: NO_CATS };
      return { body: CLEAN_OUTPUT };
    });
    const probe = makeWatchOnlyProbe(CONFIG);
    expect((await probe('bcrt1qexample')).fundedSats).toBe(500_000);
  });

  it('two genuinely different outpoints still both count', async () => {
    mockFetch((url) => {
      if (url.includes('/utxo')) {
        return { body: [DOUBLE_LISTED[0], { ...DOUBLE_LISTED[0], vout: 1, value: 100_000 }] };
      }
      if (url.startsWith(CAT21ORD) && url.includes('/address/')) return { body: { cat_numbers: [] } };
      if (url.startsWith(CAT21ORD)) return { body: NO_CATS };
      return { body: CLEAN_OUTPUT };
    });
    const probe = makeWatchOnlyProbe(CONFIG);
    expect((await probe('bcrt1qexample')).fundedSats).toBe(600_000);
  });
});
