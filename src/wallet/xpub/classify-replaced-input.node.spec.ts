/**
 * @test-kind unit
 * Real:   classifyReplacedInput, classifyOutpoint, contentScanVerdictOf
 * Faked:  fetch: both ords' `/output` answers for a coin a pending transaction spends (`spent: true`, the sat ranges still
 *         there) and the Esplora server's captured outspend answers
 * Proves: only the replaced transaction, still pending, may spend the coin, and what the ords say about the coin counts as
 *         for any other; the spender is
 *         read first, so its answer never depends on how fast an ord is; a read that fails or is stopped rejects
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { OUTSPEND_ANSWERS } from '../../cat21-mint/coin-answers.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../../testing/content-scan.js';
import { classifyOutpoint, classifyReplacedInput, contentScanVerdictOf, NotReplacedInputError } from './classify-outpoint.js';

const [ORD, CAT21ORD, ESPLORA] = ['https://ord.test', 'https://cat21ord.test', 'https://esplora.test'];
const OUTPOINT = `${'a'.repeat(64)}:0`;
const PENDING = OUTSPEND_ANSWERS.mempool.txid as string;
const INSCRIPTION = `${'b'.repeat(64)}i0`;
const COIN = { value: 10_000, spent: true, indexed: true, sat_ranges: [[5_000_000_001, 5_000_010_001]], address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la' };

afterEach(() => { jest.restoreAllMocks(); });

function check({ ord = {}, cat21Ord = {}, outspend = OUTSPEND_ANSWERS.mempool, replacedTxid = PENDING, signal }: {
  ord?: object; cat21Ord?: object; outspend?: object | number; replacedTxid?: string; signal?: AbortSignal;
} = {}) {
  const urls: string[] = [];
  const fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    if (url === `${ESPLORA}/tx/${'a'.repeat(64)}/outspend/0`) return typeof outspend === 'number' ? new Response('', { status: outspend }) : new Response(JSON.stringify(outspend));
    if (url === `${ORD}/output/${OUTPOINT}`) return new Response(JSON.stringify({ ...COIN, inscriptions: [], runes: {}, ...ord }));
    if (url === `${CAT21ORD}/output/${OUTPOINT}`) return new Response(JSON.stringify({ ...COIN, cats: [], runes: null, ...cat21Ord }));
    return new Response('not found', { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  const scan = { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, contentScan: SCAN_WITHOUT_PALINDROMES, fetch, signal };
  return {
    urls,
    replaced: () => classifyReplacedInput(OUTPOINT, { ...scan, esploraApiUrl: ESPLORA, replacedTxid }),
    plain: () => classifyOutpoint(OUTPOINT, scan).then(contentScanVerdictOf),
  };
}

describe('classifyReplacedInput', () => {
  it('a plain coin the replaced transaction spends is clean here, and refused as spent everywhere else', async () => {
    await expect(check().replaced()).resolves.toEqual({ verdict: 'clean' });
    await expect(check().plain()).rejects.toThrow(`content of ${OUTPOINT} is unknown: ${OUTPOINT} is already spent, by a pending transaction or in a block`);
  });

  it.each([
    ['another transaction spends it', { replacedTxid: 'c'.repeat(64) }, { spentBy: PENDING, height: null }, `${PENDING} spends it`],
    ['nothing spends it', { outspend: OUTSPEND_ANSWERS.unspent }, { spentBy: null, height: null }, 'nothing spends it'],
    ['the transaction is in a block already', { outspend: OUTSPEND_ANSWERS.block }, { spentBy: PENDING, height: 103 }, `${PENDING} spends it in block 103`],
  ])('%s: refused, and the error says what spends it', async (_name, answers, facts, why) => {
    const replacedTxid = 'replacedTxid' in answers ? answers.replacedTxid : PENDING;
    const err = await check(answers).replaced().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotReplacedInputError);
    expect(err).toMatchObject({ code: 'not-replaced-input', ...facts, outpoint: OUTPOINT, replacedTxid, message: `${OUTPOINT} is no input of the pending ${replacedTxid}: ${why}` });
  });

  it.each([
    ['an inscription', { ord: { inscriptions: [INSCRIPTION] } }, { inscriptionIds: [INSCRIPTION] }],
    ['a rune', { ord: { runes: { 'UNCOMMON•GOODS': { amount: 1, divisibility: 0, symbol: '⧉' } } } }, { runeNames: ['UNCOMMON•GOODS'] }],
    ['a cat', { cat21Ord: { cats: [`${'d'.repeat(64)}i0`] } }, { catIds: ['d'.repeat(64)] }],
    ['a rare sat', { ord: { sat_ranges: [[5_000_000_000, 5_000_010_000]] } }, { rareSat: { sat: '5000000000', block: 1, rarity: 'uncommon' } }],
  ])('%s on the coin is named', async (_name, answers, assets) => {
    await expect(check(answers).replaced()).resolves.toMatchObject({ verdict: 'has-assets', assets: { ...assets, incomplete: false } });
  });

  it.each([
    ['ord has not indexed the coin', { ord: { indexed: false } }],
    ['cat21-ord has not indexed the coin', { cat21Ord: { indexed: false } }],
    ['ord gives no sat ranges', { ord: { sat_ranges: null } }],
    ['ord gives no address', { ord: { address: null } }],
    ['the spender cannot be read', { outspend: 503 }],
  ])('%s: rejected, never clean, and not as a coin something else spends', async (_name, answers) => {
    const err = await check(answers).replaced().catch((e: unknown) => e);
    expect([err instanceof Error, err instanceof NotReplacedInputError]).toEqual([true, false]);
  });

  it('names the spender before anything about the content counts: no ord is asked when it is another one', async () => {
    const asked = check({ replacedTxid: 'c'.repeat(64) });
    await expect(asked.replaced()).rejects.toBeInstanceOf(NotReplacedInputError);
    expect(asked.urls).toEqual([`${ESPLORA}/tx/${'a'.repeat(64)}/outspend/0`]);
  });

  it('a check that was stopped has no answer', async () => {
    await expect(check({ signal: AbortSignal.abort(new Error('stopped')) }).replaced()).rejects.toThrow('stopped');
  });
});
