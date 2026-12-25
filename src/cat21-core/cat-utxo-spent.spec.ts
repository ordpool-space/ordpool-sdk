/**
 * @test-kind unit
 * Real:   inspectCatUtxoViaOrd, readOutspend, assertCatUtxoMovable, readBidAcceptContent,
 *         readCatUtxoForTransfer
 * Faked:  fetch, served the captured answers: ord's and cat21-ord's /output and
 *         electrs' outspend for an output unspent, spent in the mempool and spent
 *         in a block (OUTSPEND_ANSWERS, regtest run 50457582245), the coin's
 *         /inscription answers from builtCoinAnswers
 * Proves: a cat coin already spent, in the mempool (electrs' outspend) or in a
 *         block (ord's /output and electrs), is refused as 'outpoint-spent' with the sentence
 *         of the action it was meant for, also while the other server gives no
 *         answer; an unspent coin is read as before.
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { parseCatId } from './cat-id.js';
import { assertCatUtxoMovable, CatUtxoRefusedError, OUTPOINT_SPENT_SENTENCES, preSignFailure, readBidAcceptContent, readCatUtxoForTransfer, type CatUtxoContentPort } from './cat-utxo-content.js';
import { previewFailure, sendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';
import { cat21OrdKeyOfCat } from '../cat21-ord/cat21-ord-cat-key.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { builtCoinAnswers, OUTSPEND_ANSWERS, routesForCoinAnswers, type CapturedCoinAnswers } from '../cat21-mint/coin-answers.fixtures.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

/** `down`: the server whose every request fails. */
function serve(answers: CapturedCoinAnswers, down?: string): CatUtxoContentPort {
  const routes = routesForCoinAnswers(answers, urls);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (down !== undefined && url.startsWith(down)) throw new TypeError('fetch failed');
    if (!(url in routes)) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not in the table' } as unknown as Response;
    const body = routes[url];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
  }) as typeof fetch;
  return { inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ...urls, contentScan: SCAN_WITHOUT_PALINDROMES }) };
}

const CAT = parseCatId('c'.repeat(64));
/** A cat coin as it stands before it is spent, at its own outpoint. */
const catCoin = (outspend: Record<string, unknown>): CapturedCoinAnswers => ({
  ...builtCoinAnswers({ outpoint: `${'d'.repeat(64)}:0`, value: 546, cats: [{ key: cat21OrdKeyOfCat(CAT), number: 7, offset: 0 }] }),
  outspend,
});
/** The captured output after it was spent in a block: both /output answers say so, electrs names the spender. */
const spentInBlock: CapturedCoinAnswers = {
  outpoint: String(OUTSPEND_ANSWERS.ordOutputSpent.outpoint),
  ord: OUTSPEND_ANSWERS.ordOutputSpent,
  cat21Ord: OUTSPEND_ANSWERS.cat21OrdOutputSpent,
  ordInscriptions: {},
  cat21OrdInscriptions: {},
  outspend: OUTSPEND_ANSWERS.block,
};

const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: { reason?: string; code?: string | null; userMessage?: string }) => ({ reason: e.reason, code: e.code, userMessage: e.userMessage }));

const CAT_ID = 'a'.repeat(64);

describe('a cat coin already spent is refused with the sentence of its action', () => {
  it.each([
    ['in the mempool (electrs outspend)', () => catCoin(OUTSPEND_ANSWERS.mempool)],
    ['in a block (ord /output spent)', () => spentInBlock],
  ])('%s', async (_name, coin) => {
    const answers = coin();
    const port = serve(answers);
    const o = answers.outpoint;
    expect({
      transfer: await refusalOf(assertCatUtxoMovable(port, o, 'transfer')),
      createBid: await refusalOf(assertCatUtxoMovable(port, o, 'create-bid')),
      accept: await refusalOf(readBidAcceptContent(port, o, 'accept')),
      transferRead: await refusalOf(readCatUtxoForTransfer(port, o, CAT_ID)),
    }).toEqual({
      transfer: { reason: 'spent', code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.transfer },
      createBid: { reason: 'spent', code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES['create-bid'] },
      accept: { reason: 'spent', code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.accept },
      transferRead: { reason: 'spent', code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.transfer },
    });
  });

  it.each([
    ['electrs says spent, ord is down', () => catCoin(OUTSPEND_ANSWERS.mempool), urls.ordApiUrl],
    ['ord says spent, electrs is down', () => spentInBlock, urls.esploraApiUrl],
  ])('%s: refused as spent, never offered as a coin that could not be read', async (_name, coin, down) => {
    const answers = coin();
    const port = serve(answers, down);
    expect(await refusalOf(readCatUtxoForTransfer(port, answers.outpoint, CAT_ID))).toEqual({ reason: 'spent', code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.transfer });
  });

  it.each([['ord', urls.ordApiUrl], ['electrs', urls.esploraApiUrl]])('unspent, but %s is down: the coin counts as not read', async (_name, down) => {
    const answers = catCoin(OUTSPEND_ANSWERS.unspent);
    const { leaving } = await readCatUtxoForTransfer(serve(answers, down), answers.outpoint, CAT_ID);
    expect({ reason: leaving?.refusal.reason, unchecked: leaving?.unchecked }).toEqual({ reason: 'content-unknown', unchecked: true });
  });

  it('ord says spent for a spender in the mempool too: electrs decides which of the two it is', async () => {
    const mempoolOf = async (coin: CapturedCoinAnswers) => {
      const { spent, spentInMempool } = await serve(coin).inspectCatUtxo(coin.outpoint);
      return { spent, spentInMempool };
    };
    expect({
      mempool: await mempoolOf({ ...spentInBlock, outspend: OUTSPEND_ANSWERS.mempool }),
      block: await mempoolOf(spentInBlock),
      electrsBehind: await mempoolOf({ ...spentInBlock, outspend: OUTSPEND_ANSWERS.unspent }),
    }).toEqual({
      mempool: { spent: true, spentInMempool: true },
      block: { spent: true, spentInMempool: undefined },
      electrsBehind: { spent: true, spentInMempool: undefined },
    });
  });

  it('unspent: the coin is read as before, its cat on it', async () => {
    const answers = catCoin(OUTSPEND_ANSWERS.unspent);
    const content = await assertCatUtxoMovable(serve(answers), answers.outpoint, 'transfer');
    expect({ spent: content.spent, cats: content.assets.map((a) => a.kind) }).toEqual({ spent: false, cats: ['cat'] });
  });

  it('the approved sentences', () => {
    expect(OUTPOINT_SPENT_SENTENCES).toEqual({
      transfer: 'This coin has already been spent, so it cannot be moved.',
      accept: 'The coin this bid asks for has already been spent, so the bid cannot be accepted.',
      ask: "This cat's coin has already been spent, so it cannot be listed for sale. Load the cat again.",
      'create-bid': "This cat's coin has already been spent, so no bid can be made on it. Load the cat again.",
      funding: 'This coin has already been spent, so it is not used.',
      parent: 'The parent inscription is being moved in a transaction that is not confirmed yet. Try again once it is confirmed.',
    });
  });
});

describe('a failure right before the signature', () => {
  const refused = (unknownCause: ConstructorParameters<typeof CatUtxoRefusedError>[1]['unknownCause']) =>
    new CatUtxoRefusedError('d:0', { reason: 'content-unknown', content: null, unknownCause, catIds: [], inscriptionIds: [], unitSatpoint: null });
  const codeOf = (err: unknown) => {
    const f = preSignFailure(err, sendFailure, 'raw');
    return { code: f.failureCode, userMessage: f.userMessage };
  };
  const PREVIEW = { code: 'preview-failed', userMessage: previewFailure('raw').userMessage };

  it('a read with no usable answer is preview-failed; content that is known but not placed stays a refusal; a spent coin is outpoint-spent', () => {
    expect({
      readFailed: codeOf(refused({ kind: 'read-failed', detail: 'aborted' })),
      httpStatus: codeOf(refused({ kind: 'http-status', status: 503, detail: 'busy' })),
      notIndexed: codeOf(refused({ kind: 'not-indexed' })),
      unplaced: codeOf(refused({ kind: 'unplaced' })).code,
      spentFunding: codeOf(new InscribeInputError('outpoint-spent', 'funding d:0: already spent', OUTPOINT_SPENT_SENTENCES.funding, {})),
      other: codeOf(new Error('broadcast rejected')).code,
    }).toEqual({
      readFailed: PREVIEW, httpStatus: PREVIEW, notIndexed: PREVIEW,
      unplaced: 'cat-utxo-refused',
      spentFunding: { code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.funding },
      other: 'unknown',
    });
  });

  it('the approved sentences of preview-failed and of the spent fallback', () => {
    expect([previewFailure('raw').userMessage, preSignFailure(new CatUtxoRefusedError('d:0', { reason: 'spent', content: null, unknownCause: null, catIds: [], inscriptionIds: [], unitSatpoint: null }, null, { code: 'outpoint-spent', userMessage: '' }), sendFailure, 'raw').userMessage])
      .toEqual(['This could not be prepared right now, so nothing is spent. Try again in a moment.', 'This coin has already been spent, so nothing is sent.']);
  });
});
