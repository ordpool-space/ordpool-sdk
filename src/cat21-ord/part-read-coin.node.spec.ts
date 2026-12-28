/**
 * @test-kind unit
 * Real:   inspectCatUtxoViaOrd, classifyOutpoint, assertCatUtxoMovable,
 *         simulateTransfer
 * Faked:  fetch: both ords and electrs, in the captured shapes; funding coins
 * Proves: what one index lists on a cat's coin is kept when the other index,
 *         electrs or a later read gives no usable answer: the refusal carries
 *         it, never as all there is (`indexed: false`), and the sentence to
 *         confirm names it. An answering index that says "spent" is enough. An
 *         index that lists nothing beside a silent one leaves the coin unread.
 *         Two coins whose reads end with the same error keep their own contents.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { assertCatUtxoMovable, CatUtxoRefusedError, parseCatId, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { simulateTransfer } from '../cat21-core/transfer.core.js';
import { PartReads } from '../cat21-core/unanswered-read.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { Network } from '../network.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';
import { inspectCatUtxoViaOrd } from './inspect-cat-utxo.js';

const ORD = 'https://ord.test';
const CAT21ORD = 'https://cat21ord.test';
const ESPLORA = 'https://esplora.test/api';
const COIN = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const OUTPOINT = `${COIN.txid}:0`;
const CAT = parseCatId('a'.repeat(64));
const CAT_2 = parseCatId('b'.repeat(64));
const INSCRIPTION = `${'c'.repeat(64)}i0`;
const RUNE = { 'UNCOMMON•GOODS': { amount: 2500, divisibility: 0, symbol: '¤' } };
const DOWN = 503;

afterEach(() => { jest.restoreAllMocks(); });

/** What each server answers: a body, or the status of an error. */
interface Answers { ord?: object | number; cat21Ord?: object | number; outspend?: object | number; inscription?: (url: string) => object | number }

function answering({ ord = {}, cat21Ord = {}, outspend = { spent: false }, inscription }: Answers): void {
  const fixture = cleanOutputFixture();
  const place = (url: string) => ({ satpoint: `${OUTPOINT}:${url.includes(cat21OrdKeyOfCat(CAT_2)) ? 100 : 0}`, sat: null, number: url.includes(cat21OrdKeyOfCat(CAT_2)) ? 2 : 1 });
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const answer = url.includes('/outspend/') ? outspend
      : url.includes('/inscription/') ? (inscription ?? place)(url)
        : url.startsWith(CAT21ORD) ? (typeof cat21Ord === 'number' ? cat21Ord : { ...fixture.cat21Ord, ...cat21Ord })
          : typeof ord === 'number' ? ord : { ...fixture.ord, ...ord };
    return typeof answer === 'number' ? new Response('down', { status: answer }) : new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  });
}

const port: CatUtxoContentPort = {
  inspectCatUtxo: (outpoint) => inspectCatUtxoViaOrd(outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ESPLORA, contentScan: SCAN_WITHOUT_PALINDROMES }),
};
const refusal = () => assertCatUtxoMovable(port, OUTPOINT, 'transfer').then(() => { throw new Error('the coin was let through'); }, (e: unknown) => {
  if (e instanceof CatUtxoRefusedError) return e;
  throw e;
});
const cats = (...ids: string[]) => ({ cats: ids.map((id) => cat21OrdKeyOfCat(parseCatId(id))) });

describe('one server gives no usable answer', () => {
  it.each<[string, Answers, { cats?: unknown[]; inscriptions?: string[]; runes?: string[]; unknownCause?: string }]>([
    ['ord is down: the cats cat21-ord lists', { ord: DOWN, cat21Ord: cats(CAT, CAT_2) }, { cats: [[CAT, 1, `${OUTPOINT}:0`], [CAT_2, 2, `${OUTPOINT}:100`]] }],
    ['cat21-ord is down: the rune and the inscription ord lists', { ord: { runes: RUNE, inscriptions: [INSCRIPTION] }, cat21Ord: DOWN }, { inscriptions: [INSCRIPTION], runes: ['UNCOMMON•GOODS'] }],
    ['electrs is down: what both indexes list', { ord: { runes: RUNE }, cat21Ord: cats(CAT), outspend: DOWN }, { cats: [[CAT, 1, `${OUTPOINT}:0`]], runes: ['UNCOMMON•GOODS'], unknownCause: 'read-failed' }],
    ['the place of a cat cannot be read: it is named without number and place', { cat21Ord: cats(CAT, CAT_2), inscription: (url) => (url.includes(cat21OrdKeyOfCat(CAT_2)) ? DOWN : { satpoint: `${OUTPOINT}:0`, sat: null, number: 1 }) },
      { cats: [[CAT, 1, `${OUTPOINT}:0`], [CAT_2, null, null]] }],
  ])('%s', async (_, answers, listed) => {
    answering(answers);
    const { reason, content, unknownCause } = await refusal();
    expect({
      reason, unknownCause: unknownCause?.kind, indexed: content?.indexed,
      cats: content?.assets.flatMap((a) => (a.kind === 'cat' ? [[a.catId, a.number, a.satpoint]] : [])),
      inscriptions: content?.assets.flatMap((a) => (a.kind === 'inscription' ? [a.inscriptionId] : [])),
      runes: content?.runeNames,
    }).toEqual({ reason: 'content-unknown', unknownCause: 'http-status', indexed: false, cats: [], inscriptions: [], runes: [], ...listed });
  });

  it.each<[string, Answers]>([
    ['ord is down and cat21-ord lists nothing', { ord: DOWN }],
    ['cat21-ord is down and ord lists nothing', { cat21Ord: DOWN }],
    ['both are down', { ord: DOWN, cat21Ord: DOWN }],
  ])('%s: the coin is unread, not empty', async (_, answers) => {
    answering(answers);
    const { reason, content } = await refusal();
    expect({ reason, content }).toEqual({ reason: 'content-unknown', content: null });
  });

  it('ord says the coin is spent while cat21-ord is down: it is spent', async () => {
    answering({ ord: { spent: true }, cat21Ord: DOWN });
    expect((await refusal()).reason).toBe('spent');
  });
});

describe('the sentence to confirm names what the answering index lists', () => {
  const key = secp256k1.getPublicKey(new Uint8Array(32).fill(2), true);
  const recipient = btc.p2tr(secp256k1.getPublicKey(new Uint8Array(32).fill(1), true).slice(1), undefined, btc.NETWORK).address!;
  const statements = async () => {
    const err: unknown = await simulateTransfer({
      walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
      ordinalsPublicKey: key.slice(1), ordinalsAddress: btc.p2tr(key.slice(1), undefined, btc.NETWORK).address!,
      paymentPublicKey: key, paymentAddress: btc.p2wpkh(key, btc.NETWORK).address!,
      catUtxo: COIN, expectedCatId: CAT, recipientAddress: recipient, feeRatePerVbyte: 10,
    }, {
      utxos: { spendableUtxos: async () => [{ txid: 'f'.repeat(64), vout: 0, value: 100_000 }] }, scan: { classify: async () => 'clean' as const }, catUtxoContent: port,
    }).then(() => null, (e: unknown) => e);
    return err instanceof CatUtxoRefusedError ? err.consentRequest?.statements : err;
  };

  it('a rune, while cat21-ord is down: the cat may not be on it', async () => {
    answering({ ord: { runes: RUNE }, cat21Ord: DOWN });
    expect(await statements()).toEqual([nb(`I know that this coin carries Rune UNCOMMON•GOODS 2500 ¤, that the rest of its contents could not be checked, so the cat may not be on it, and that all of it goes to the recipient (${recipient}).`)]);
  });

  it('a second cat, while ord is down: the cat is known to be on it', async () => {
    answering({ ord: DOWN, cat21Ord: cats(CAT, CAT_2) });
    expect(await statements()).toEqual([nb(`I know that this coin carries Cat #2, that the rest of its contents could not be checked, and that all of it goes to the recipient (${recipient}).`)]);
  });
});

it('two coins whose reads end with the same error keep their own contents', async () => {
  const parts = new PartReads<string>();
  const err = new Error('aborted');
  parts.keep(err, 'a:0', 'cat');
  parts.keep(err, 'b:0', 'rune');
  expect([parts.of(err, 'a:0'), parts.of(err, 'b:0'), parts.of(err, 'c:0'), parts.of(new Error('aborted'), 'a:0')]).toEqual(['cat', 'rune', null, null]);
});
