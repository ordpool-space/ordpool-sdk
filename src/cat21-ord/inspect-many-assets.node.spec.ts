/**
 * @test-kind unit
 * Real:   inspectCatUtxoViaOrd
 * Faked:  fetch: both ords and electrs, in the captured shapes
 * Proves: every inscription on a coin is read, in ord's order, however many
 *         there are, with a bounded number of reads at a time; one read that
 *         fails fails the whole answer, so no coin comes back half read
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { INSCRIPTION_READS_AT_ONCE, inspectCatUtxoViaOrd } from './inspect-cat-utxo.js';

const ORD = 'https://ord.test';
const CAT21ORD = 'https://cat21ord.test';
const OUTPOINT = `${'a'.repeat(64)}:0`;
const IDS = Array.from({ length: 30 }, (_, i) => `${(i + 1).toString(16).padStart(64, '0')}i0`);

afterEach(() => { jest.restoreAllMocks(); });

function answering(failing: string | null = null) {
  const seen = { now: 0, most: 0 };
  const fixture = cleanOutputFixture();
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/outspend/')) return json({ spent: false });
    if (url.includes('/output/')) return json(url.startsWith(CAT21ORD) ? fixture.cat21Ord : { ...fixture.ord, inscriptions: IDS });
    seen.now += 1;
    seen.most = Math.max(seen.most, seen.now);
    await new Promise((resolve) => setImmediate(resolve));
    seen.now -= 1;
    const id = url.split('/inscription/')[1];
    return id === failing ? json('down', 503) : json({ satpoint: `${OUTPOINT}:${IDS.indexOf(id)}`, sat: null, number: IDS.indexOf(id) });
  });
  return seen;
}
const read = () => inspectCatUtxoViaOrd(OUTPOINT, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: 'https://esplora.test/api', contentScan: SCAN_WITHOUT_PALINDROMES });

describe('a coin with 30 inscriptions', () => {
  it('is read to the end, in order, with a bounded number of reads at a time', async () => {
    const seen = answering();
    const { assets } = await read();
    expect(assets.map((a) => a.kind === 'inscription' && [a.inscriptionId, a.number, a.satpoint])).toEqual(IDS.map((id, i) => [id, i, `${OUTPOINT}:${i}`]));
    expect(seen.most).toBe(INSCRIPTION_READS_AT_ONCE);
  });

  it('one read that fails fails the whole answer', async () => {
    answering(IDS[29]);
    await expect(read()).rejects.toThrow('503');
  });
});
