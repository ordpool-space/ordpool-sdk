/**
 * @test-kind unit
 * Real:   classifyOutpoint, lookupCatNumber, inspectCatUtxoViaOrd
 * Faked:  the caller's fetch: both ords and electrs, in the captured shapes; the global fetch throws
 * Proves: a caller's own fetch sends every request of a coin check. The cat look-up answers null when its request
 *         fails, so one that still went through the global fetch shows in the list of addresses and in the number.
 *         Each request asks for JSON, ends with the caller's signal and has its time limit, as with the global fetch
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { parseCatId } from '../cat21-core/cat-id.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { lookupCatNumber } from './cat-number.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture, ordInscriptionFixture } from './cats-at-output.fixtures.js';
import { inspectCatUtxoViaOrd } from './inspect-cat-utxo.js';

const ORD = 'https://ord.test';
const CAT21ORD = 'https://cat21ord.test';
const ESPLORA = 'https://esplora.test/api';
const { outpoint } = cat21OrdOutputWithCatFixture;
const [catKey] = cat21OrdOutputWithCatFixture.cats;
const inscriptionId = ordInscriptionFixture.id;

const ANSWERS: Record<string, unknown> = {
  [`${ORD}/output/${outpoint}`]: { ...cleanOutputFixture().ord, inscriptions: [inscriptionId] },
  [`${CAT21ORD}/output/${outpoint}`]: cat21OrdOutputWithCatFixture,
  [`${CAT21ORD}/inscription/${catKey}`]: cat21OrdCatInscriptionFixture,
  [`${ORD}/inscription/${inscriptionId}`]: { ...ordInscriptionFixture, satpoint: `${outpoint}:0` },
  [`${ESPLORA}/tx/${outpoint.replace(':', '/outspend/')}`]: { spent: false },
};

let asked: string[];
let accepts: Set<string | null>;
/** The address whose server never answers. */
let silent: string | null;
const own: typeof fetch = async (input, init) => {
  asked.push(String(input));
  accepts.add(new Headers(init?.headers).get('Accept'));
  if (String(input) === silent) {
    await new Promise((_, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)); });
  }
  return new Response(JSON.stringify(ANSWERS[String(input)]));
};
const servers = { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES, fetch: own };

beforeEach(() => {
  asked = [];
  accepts = new Set();
  silent = null;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => { throw new Error(`the global fetch was asked for ${String(input)}`); });
});
afterEach(() => {
  const throughTheGlobalOne = jest.mocked(globalThis.fetch).mock.calls.length;
  jest.restoreAllMocks();
  expect({ throughTheGlobalOne, accepts: [...accepts] }).toEqual({ throughTheGlobalOne: 0, accepts: ['application/json'] });
});

describe('a coin with a cat and an inscription, read with the caller\'s own fetch', () => {
  it('classifyOutpoint sends every request through it, the cat look-up too', async () => {
    const { cats, inscriptionIds } = await classifyOutpoint(outpoint, servers);
    expect({ number: cats.map((c) => c.number), inscriptionIds, asked: [...asked].sort() }).toEqual({
      number: [cat21OrdCatInscriptionFixture.number], inscriptionIds: [inscriptionId],
      asked: [`${CAT21ORD}/inscription/${catKey}`, `${CAT21ORD}/output/${outpoint}`, `${ORD}/output/${outpoint}`],
    });
  });

  it('inspectCatUtxoViaOrd sends every request through it, electrs and each asset included', async () => {
    const { assets } = await inspectCatUtxoViaOrd(outpoint, { ...servers, esploraApiUrl: ESPLORA });
    expect({ assets: assets.map((a) => [a.kind, a.number]), asked: [...asked].sort() }).toEqual({
      assets: [['cat', cat21OrdCatInscriptionFixture.number], ['inscription', ordInscriptionFixture.number]],
      asked: Object.keys(ANSWERS).sort(),
    });
  });

  it('lookupCatNumber asks through it', async () => {
    await expect(lookupCatNumber(CAT21ORD, parseCatId(outpoint.split(':')[0]), { fetch: own })).resolves.toBe(cat21OrdCatInscriptionFixture.number);
  });

  it.each(Object.keys(ANSWERS))('a server that never answers ends the read at the time limit, and at once when the caller cancels: %s', async (address) => {
    silent = address;
    const read = (limit: { timeoutMs?: number; signal?: AbortSignal }) => inspectCatUtxoViaOrd(outpoint, { ...servers, ...limit, esploraApiUrl: ESPLORA });
    await expect(read({ timeoutMs: 20 })).rejects.toThrow('no complete answer within 20 ms');
    await expect(read({ signal: AbortSignal.timeout(20) })).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
