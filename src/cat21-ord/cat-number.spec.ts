/**
 * @test-kind unit
 * Real:   lookupCatNumber
 * Faked:  fetch, answering with the captured regtest cat21-ord /inscription body (cats-at-output.fixtures.ts) or
 *         failure shapes named per case
 * Proves: the cat number is read from `number`; every failure (a non-2xx even with a numeric body, cat21-ord's
 *         plain-text 404, a network error, a non-integer number) gives null instead of throwing; an answer for
 *         another inscription gives null, and a malformed id is never asked for
 *
 * @jest-environment node
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import * as core from '../core.js';
import * as main from '../index.js';
import { isCatId, parseCatId, type CatId } from '../cat21-core/cat-id.js';
import { lookupCatNumber } from './cat-number.js';
import { catIdOfCat21OrdKey } from './cat21-ord-cat-key.js';
import { cat21OrdCatInscriptionFixture, cat21OrdOutputNotFoundBody } from './cats-at-output.fixtures.js';

const BASE = 'http://cat21-ord.test/';
/** cat21-ord's key in the captured answer, and the cat id behind it. */
const KEY = cat21OrdCatInscriptionFixture.id;
const ID = catIdOfCat21OrdKey(KEY);
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function answer(make: () => Promise<Response>) {
  const spy = jest.fn((_url: string, _init?: RequestInit) => make());
  globalThis.fetch = spy as unknown as typeof fetch;
  return spy;
}

describe('lookupCatNumber', () => {
  it('reads the number from cat21-ord /inscription, asking JSON of the trimmed base', async () => {
    const spy = answer(async () => new Response(JSON.stringify(cat21OrdCatInscriptionFixture), { status: 200 }));

    expect(await lookupCatNumber(BASE, ID)).toBe(2);
    expect(spy.mock.calls.map(([url, init]) => [url, new Headers(init?.headers).get('accept')]))
      .toEqual([[`http://cat21-ord.test/inscription/${KEY}`, 'application/json']]);
  });

  it.each([
    ['a non-2xx with a numeric body', async () => new Response(JSON.stringify({ number: 7 }), { status: 503 })],
    ['cat21-ord\'s plain-text 404', async () => new Response(cat21OrdOutputNotFoundBody, { status: 404 })],
    ['a network error', async () => { throw new TypeError('fetch failed'); }],
    ['a non-integer number', async () => new Response(JSON.stringify({ ...cat21OrdCatInscriptionFixture, number: 2.5 }), { status: 200 })],
  ] as const)('%s gives null', async (_label, make) => {
    answer(make);

    expect(await lookupCatNumber(BASE, ID)).toBeNull();
  });

  it('an answer for another inscription gives null: cat21-ord also resolves a number, so a record must match the id asked', async () => {
    answer(async () => new Response(JSON.stringify({ ...cat21OrdCatInscriptionFixture, id: 'cd'.repeat(32) + 'i0', number: 0 }), { status: 200 }));

    expect(await lookupCatNumber(BASE, ID)).toBeNull();
  });

  it.each(['0', 'abc', `${'ab'.repeat(32)}i0`, `${'AB'.repeat(32)}i0`])('the value %p, not a cat id, is never asked for', async (id) => {
    const spy = answer(async () => new Response(JSON.stringify({ ...cat21OrdCatInscriptionFixture, id, number: 0 }), { status: 200 }));

    expect(await lookupCatNumber(BASE, id as CatId)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

// ordpool.space names the cat a confirmed lockTime-21 transaction minted
// ("This transaction minted Cat #N") from the mint txid, without forming
// cat21-ord's key itself.
describe('exports for a consumer that names a cat from its mint txid', () => {
  it('reaches the wallet through /core and the sites through the main entry', () => {
    expect([core.lookupCatNumber, main.lookupCatNumber, core.parseCatId, main.parseCatId, core.isCatId, main.isCatId])
      .toEqual([lookupCatNumber, lookupCatNumber, parseCatId, parseCatId, isCatId, isCatId]);
  });
});
