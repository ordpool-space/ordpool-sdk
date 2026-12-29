/**
 * @test-kind unit
 * Real:   simulateTransfer, executeTransfer, readCatUtxoForTransfer, the
 *         built transfer PSBT, asset-consent.ts
 * Faked:  the cat coin's content (CatUtxoContentPort), funding coins, the
 *         signer and the broadcast
 * Proves: what a transfer moves beyond the cat's sat (another inscription,
 *         another cat, runes, content that could not be checked) is refused
 *         until confirmed by the token of exactly that request; the
 *         confirmed transfer builds and signs; a token for other content,
 *         another coin or another recipient is refused; what goes to the
 *         wallet's own address needs nothing; no token lifts a coin without
 *         a cat or with an asset the index cannot place.
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../format/short-id.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import type { BroadcastPort, CoreFundingUtxo, RareSatOnCoin, SignPort } from './ports.js';
import { executeTransfer, simulateTransfer, type TransferCoreParams } from './transfer.core.js';
import { CatUtxoRefusedError, normalizeInscriptionId, parseCatId, type CatUtxoContent, type CatUtxoContentPort } from './cat-utxo-content.js';
import type { AssetConsentRequest } from './asset-consent.js';
import { assetConsentFactsOf } from './asset-consent-facts.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK);
/** Someone else's address (the generator point's x-only key). */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK);
const OTHER_FOREIGN = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, btc.NETWORK);

const CAT_UTXO = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const SATPOINT = (offset: number) => `${CAT_UTXO.txid}:${CAT_UTXO.vout}:${offset}`;
const CAT_ID = parseCatId('a'.repeat(64));
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const OTHER_INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);

const content = (over: Partial<CatUtxoContent> = {}): CatUtxoContent => ({
  indexed: true,
  assets: [{ kind: 'cat', catId: CAT_ID, number: 1, satpoint: SATPOINT(0), sat: 1_000_000 }],
  runeNames: [],
  runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
  ...over,
});
const withInscriptionAt = (offset: number, id = INSC) => content({
  assets: [...content().assets, { kind: 'inscription', inscriptionId: id, number: 7, satpoint: SATPOINT(offset), sat: 1_000_000 + offset }],
});
const port = (c: CatUtxoContent | Error): CatUtxoContentPort => ({
  inspectCatUtxo: async () => { if (c instanceof Error) throw c; return c; },
});

const params = (over: Partial<TransferCoreParams> = {}): TransferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsPublicKey: ORDINALS_PUB,
  ordinalsAddress: ORDINALS.address!,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_ADDR,
  catUtxo: CAT_UTXO,
  expectedCatId: 'a'.repeat(64),
  recipientAddress: FOREIGN.address!,
  feeRatePerVbyte: 10,
  ...over,
});
const funding: CoreFundingUtxo = { txid: 'f'.repeat(64), vout: 0, value: 100_000 };
const readPorts = (c: CatUtxoContent | Error) => ({
  utxos: { spendableUtxos: async () => [funding] },
  scan: { classify: async () => 'clean' as const },
  catUtxoContent: port(c),
});
const sim = (c: CatUtxoContent | Error, over: Partial<TransferCoreParams> = {}) => simulateTransfer(params(over), readPorts(c));

/** The request a refused preview carries. */
async function requestOf(c: CatUtxoContent | Error, over: Partial<TransferCoreParams> = {}): Promise<AssetConsentRequest> {
  const err = await sim(c, over).then(() => null, (e: unknown) => e);
  if (!(err instanceof CatUtxoRefusedError) || !err.consentRequest) throw new Error(`expected a refusal with a request, got ${String(err)}`);
  return err.consentRequest;
}

describe('transfer: what leaves beyond the cat\'s sat needs a confirmation of exactly that', () => {
  it('an inscription on another sat: refused with a request naming it and the recipient output', async () => {
    const err = await sim(withInscriptionAt(400)).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    const r = (err as CatUtxoRefusedError).consentRequest;
    expect({ reason: (err as CatUtxoRefusedError).reason, request: r && { action: r.action, role: r.role, outpoint: r.outpoint, items: r.items, statements: r.statements } }).toEqual({
      reason: 'additional-inscriptions',
      request: {
        action: 'transfer',
        role: 'cat-utxo',
        outpoint: `${CAT_UTXO.txid}:${CAT_UTXO.vout}`,
        items: [{ kind: 'inscription', text: `Inscription ${INSC}`, id: INSC, link: { kind: 'inscription', ref: INSC }, destination: { kind: 'recipient', vout: 0, script: hex.encode(FOREIGN.script), address: FOREIGN.address } }],
        statements: [nb(`I know that Inscription ${shortenIdentifier(INSC)} goes to the recipient (${FOREIGN.address!}).`)],
      },
    });
  });

  it('confirmed with its token, the transfer builds and the result carries the request', async () => {
    const request = await requestOf(withInscriptionAt(400));
    const result = await sim(withInscriptionAt(400), { assetConsents: [{ token: request.token }] });
    expect({ status: result.status, request: result.assetConsentRequest }).toEqual({ status: 'ready', request });
  });

  it('a token given for content that has since changed: the refusal says so; never confirmed, it keeps its own sentence', async () => {
    const request = await requestOf(withInscriptionAt(400));
    const stale = await sim(withInscriptionAt(400, OTHER_INSC), { assetConsents: [{ token: request.token }] }).then(() => null, (e: unknown) => e);
    const fresh = await sim(withInscriptionAt(400)).then(() => null, (e: unknown) => e);
    expect({
      stale: stale instanceof CatUtxoRefusedError && { code: stale.code, reason: stale.reason, userMessage: stale.userMessage, newRequest: stale.consentRequest?.token !== request.token },
      fresh: fresh instanceof CatUtxoRefusedError && { code: fresh.code, staleSentence: fresh.userMessage === 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.' },
    }).toEqual({
      stale: { code: 'asset-consent-stale', reason: 'additional-inscriptions', userMessage: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.', newRequest: true },
      fresh: { code: null, staleSentence: false },
    });
  });

  it('a token for other content, another coin or another recipient is refused', async () => {
    const request = await requestOf(withInscriptionAt(400));
    const consents = [{ token: request.token }];
    await expect(sim(withInscriptionAt(400, OTHER_INSC), { assetConsents: consents })).rejects.toMatchObject({ reason: 'additional-inscriptions' });
    await expect(sim(withInscriptionAt(400), { assetConsents: consents, recipientAddress: OTHER_FOREIGN.address! })).rejects.toMatchObject({ reason: 'additional-inscriptions' });
    const otherCoin = { ...CAT_UTXO, txid: 'b'.repeat(64) };
    await expect(sim(withInscriptionAt(400), { assetConsents: consents, catUtxo: otherCoin })).rejects.toMatchObject({ reason: 'additional-inscriptions' });
  });

  it('runes: the request names them with the recipient', async () => {
    const r = await requestOf(content({ runeNames: ['UNCOMMON•GOODS'], runeBalances: null }));
    expect({ reason: r.reason, statements: r.statements }).toEqual({ reason: 'runes', statements: [nb(`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the recipient (${FOREIGN.address!}).`)] });
  });

  it('a cat on another sat: the request names it', async () => {
    const r = await requestOf(content({ assets: [...content().assets, { kind: 'cat', catId: parseCatId('b'.repeat(64)), number: 2, satpoint: SATPOINT(100), sat: 1_000_100 }] }));
    expect({ reason: r.reason, statements: r.statements }).toEqual({ reason: 'multiple-cats', statements: [nb(`I know that Cat #2 goes to the recipient (${FOREIGN.address!}).`)] });
  });

  it('content the indexes have not read: the request says so and names where the coin goes; confirmed, it builds', async () => {
    const r = await requestOf(content({ indexed: false }));
    expect({ reason: r.reason, items: r.items, statements: r.statements }).toEqual({
      reason: 'content-unknown',
      items: [],
      statements: [nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN.address!}).`)],
    });
    await expect(sim(content({ indexed: false }), { assetConsents: [{ token: r.token }] })).resolves.toMatchObject({ status: 'ready' });
  });

  it('a read that failed is unchecked content too, and builds once confirmed', async () => {
    const r = await requestOf(new Error('network down'));
    const result = await sim(new Error('network down'), { assetConsents: [{ token: r.token }] });
    expect({ status: result.status, indexed: result.catUtxoContent.indexed }).toEqual({ status: 'ready', indexed: false });
  });

  it.each<[string, CatUtxoContent | Error, string]>([
    ['no answer', new Error('network down'), 'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.'],
    ['an index answered 503', new OrdHttpStatusError('ord x answered 503', 503, 'x'), 'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.'],
    ['an index behind, only the cat was read', content({ indexed: false }), 'Not everything on this coin could be read, so there may be more on it than is named below. Try again in a moment, or confirm below.'],
    ['an index behind, nothing was read', content({ indexed: false, assets: [] }), 'The content of this coin is not known yet, so we cannot say what is on it. Try again once the indexes have caught up, or confirm below.'],
  ])('unknown content (%s): the sentence above the checkbox points to it', async (_, read, userMessage) => {
    const err = await sim(read).catch((e: unknown) => e) as CatUtxoRefusedError;
    expect({ userMessage: err.userMessage, offered: err.consentRequest !== null }).toEqual({ userMessage: nb(userMessage), offered: true });
  });

  it('to the wallet\'s own ordinals address nothing leaves: no request, it builds', async () => {
    const result = await sim(withInscriptionAt(400), { recipientAddress: ORDINALS.address! });
    expect({ status: result.status, request: result.assetConsentRequest }).toEqual({ status: 'ready', request: null });
  });

  it('a recipient whose script is not one of the wallet\'s own addresses needs a confirmation, even when it is the caller\'s choice', async () => {
    await expect(sim(withInscriptionAt(400), { recipientAddress: OTHER_FOREIGN.address! })).rejects.toMatchObject({ consentRequest: { reason: 'additional-inscriptions' } });
  });
});

describe('transfer: a rare sat on the cat\'s coin', () => {
  const rare = (offset: number, kind: RareSatOnCoin['kind'] = 'uncommon', block = 51): RareSatOnCoin => ({ sat: String(1_000_000 + offset), offset, block, kind });
  const toRecipient = (what: string) => nb(`I know that ${what} goes to the recipient (${FOREIGN.address!}).`);
  const refused = (c: CatUtxoContent, over: Partial<TransferCoreParams> = {}) => sim(c, over).then(() => null, (e: unknown) => e as CatUtxoRefusedError);

  it.each([['the sat of the cat', 0], ['another sat of the coin', 400]])('%s: named above the checkbox and in it, and it builds once confirmed', async (_, offset) => {
    const c = content({ rareSats: [rare(offset)] });
    const err = await refused(c);
    expect({ reason: err?.reason, userMessage: err?.userMessage, statements: err?.consentRequest?.statements }).toEqual({
      reason: 'rare-sats',
      userMessage: nb('This coin also carries the uncommon sat from block 51. Moving it would move it too.'),
      statements: [toRecipient('the uncommon sat from block 51')],
    });
    await expect(sim(c, { assetConsents: [{ token: err!.consentRequest!.token }] })).resolves.toMatchObject({ status: 'ready' });
  });

  it('two rare sats: both named', async () => {
    const err = await refused(content({ rareSats: [rare(0), rare(400, 'rare', 2016)] }));
    expect({ userMessage: err?.userMessage, statements: err?.consentRequest?.statements }).toEqual({
      userMessage: nb('This coin also carries the uncommon sat from block 51 and the rare sat from block 2016. Moving it would move them too.'),
      statements: [toRecipient('the uncommon sat from block 51'), toRecipient('the rare sat from block 2016')],
    });
  });

  it('one sat that is rare in two ways is one item', async () => {
    const err = await refused(content({ rareSats: [rare(0), rare(0, 'palindrome-2d')] }));
    expect(err?.consentRequest?.statements).toEqual([toRecipient('the uncommon sat from block 51, also a 2D palindrome')]);
  });

  it('beside an inscription: both are named, each with its own statement', async () => {
    const c = { ...withInscriptionAt(400), rareSats: [rare(0)] };
    expect((await refused(c))?.consentRequest?.items.map((i) => i.kind)).toEqual(['inscription', 'rare-sat']);
  });

  it('more rare sats than are listed: one statement for all of them', async () => {
    const request = (await refused(content({ rareSats: [rare(0), rare(400)], moreRareSats: true })))?.consentRequest;
    expect({ items: request?.items, listed: request?.moreRareSats?.items.length, to: request?.moreRareSats?.destinations.map((d) => d.kind), statements: request?.statements.length })
      .toEqual({ items: [], listed: 2, to: ['recipient'], statements: 1 });
  });

  const big = { catUtxo: { ...CAT_UTXO, value: 9_000 }, targetPostageSats: 546 };

  it.each<[string, Partial<CatUtxoContent>, string]>([
    ['one', { rareSats: [rare(5_000)] }, 'The uncommon sat from block 51 is not lost: it stays yours.'],
    ['two', { rareSats: [rare(5_000), rare(6_000, 'rare', 2016)] }, 'The uncommon sat from block 51 and the rare sat from block 2016 are not lost: they stay yours.'],
  ])('%s that comes back as change: nothing to confirm, and one line says that it stays', async (_, over, line) => {
    const result = await sim(content(over), big);
    expect({ status: result.status, request: result.assetConsentRequest, info: result.landingInfo }).toEqual({ status: 'ready', request: null, info: [nb(line)] });
  });

  it('one goes to the recipient, one comes back: only the first is asked about, the line beside it names the second', async () => {
    const err = await refused(content({ rareSats: [rare(0), rare(5_000, 'rare', 2016)] }), big);
    const info = [nb('The rare sat from block 2016 is not lost: it stays yours.')];
    expect({ statements: err?.consentRequest?.statements, info: err?.landingInfo, agent: assetConsentFactsOf(err)?.landingInfo })
      .toEqual({ statements: [toRecipient('the uncommon sat from block 51')], info, agent: info });
    await expect(sim(content({ rareSats: [rare(0), rare(5_000, 'rare', 2016)] }), { ...big, assetConsents: [{ token: err!.consentRequest!.token }] })).resolves.toMatchObject({ landingInfo: info });
  });

  it('more rare sats than are listed: told by their number when all of the coin comes back, not at all when some of it leaves', async () => {
    const many = content({ rareSats: [rare(0), rare(5_000)], moreRareSats: true });
    const own = await sim(many, { ...big, recipientAddress: ORDINALS.address! });
    expect({ info: own.landingInfo, counts: own.landingInfoDetails[0].counts.map((c) => [c.label, c.items.length, c.complete]) })
      .toEqual({ info: [nb('More than 2 rare sats are not lost: they stay yours.')], counts: [[nb('More than 2 rare sats'), 2, false]] });
    expect((await refused(many, big))?.landingInfo).toEqual([]);
  });

  it('to the wallet\'s own address, and with no rare sat on the coin: nothing to confirm', async () => {
    const own = await sim(content({ rareSats: [rare(0)] }), { recipientAddress: ORDINALS.address! });
    const plain = await sim(content());
    expect([own.assetConsentRequest, plain.assetConsentRequest]).toEqual([null, null]);
    expect([own.landingInfo, plain.landingInfo]).toEqual([[nb('The uncommon sat from block 51 is not lost: it stays yours.')], []]);
  });

  it('no coin to pay from: that is what is said, not the rare sat', async () => {
    const ports = { ...readPorts(content({ rareSats: [rare(0)] })), utxos: { spendableUtxos: async () => [] } };
    await expect(simulateTransfer(params(), ports)).resolves.toMatchObject({ status: 'insufficient', assetConsentRequest: null });
  });
});

describe('transfer: the cat to move is on the coin', () => {
  const OTHER_CAT = parseCatId('b'.repeat(64));
  const refusal = (c: CatUtxoContent, over: Partial<TransferCoreParams> = {}) =>
    sim(c, { expectedCatId: OTHER_CAT, ...over }).then(() => null, (e: unknown) => e as CatUtxoRefusedError);

  it.each<[string, CatUtxoContent]>([
    ['one other cat', content()],
    ['another cat and an inscription on another sat', withInscriptionAt(400)],
    ['another cat and a rune', content({ runeNames: ['UNCOMMON•GOODS'] })],
  ])('a coin with %s: refused, and there is nothing to confirm', async (_, c) => {
    const err = await refusal(c);
    expect({ reason: err?.reason, catIds: err?.catIds, request: err?.consentRequest, userMessage: err?.userMessage })
      .toEqual({ reason: 'not-on-input', catIds: [OTHER_CAT], request: null, userMessage: `This coin does not carry the cat minted in ${OTHER_CAT}.` });
  });

  it('a confirmation given for that coin does not lift it', async () => {
    const { token } = await requestOf(withInscriptionAt(400));
    expect((await refusal(withInscriptionAt(400), { assetConsents: [{ token }] }))?.reason).toBe('not-on-input');
  });

  it('a coin the indexes have not read yet: the presence of the cat is part of what is confirmed', async () => {
    const unread = content({ indexed: false, assets: [] });
    const r = await requestOf(unread, { expectedCatId: OTHER_CAT });
    expect({ reason: r.reason, statements: r.statements }).toEqual({
      reason: 'content-unknown',
      statements: [nb(`I know that the contents of this coin could not be checked, so the cat may not be on it, and whatever is on it goes to the recipient (${FOREIGN.address!}).`)],
    });
    await expect(sim(unread, { expectedCatId: OTHER_CAT, assetConsents: [{ token: r.token }] })).resolves.toMatchObject({ status: 'ready' });
  });

  it('a coin with no cat keeps its own sentence', async () => {
    expect((await refusal(content({ assets: [] })))?.userMessage).toBe('This coin carries no cat.');
  });

  it.each([['the first', CAT_ID], ['the second', OTHER_CAT], ['one in upper case', OTHER_CAT.toUpperCase()]])('two cats on one sat move together, whichever is named: %s', async (_, expectedCatId) => {
    const both = content({ assets: [...content().assets, { kind: 'cat', catId: OTHER_CAT, number: 2, satpoint: SATPOINT(0), sat: 1_000_000 }] });
    const result = await sim(both, { expectedCatId });
    expect({ status: result.status, request: result.assetConsentRequest, moved: result.catUtxoContent.assets.length }).toEqual({ status: 'ready', request: null, moved: 2 });
  });

  describe('two cats on two sats: the one that was not chosen is what goes along', () => {
    const AT = { [CAT_ID]: 0, [OTHER_CAT]: 100 } as Record<string, number>;
    const NUMBER = { [CAT_ID]: 1, [OTHER_CAT]: 2 } as Record<string, number>;
    const catOn = (catId: typeof CAT_ID) => ({ kind: 'cat' as const, catId, number: NUMBER[catId], satpoint: SATPOINT(AT[catId]), sat: 1_000_000 + AT[catId] });
    const inscriptionOn = (catId: typeof CAT_ID) => ({ kind: 'inscription' as const, inscriptionId: INSC, number: 7, satpoint: SATPOINT(AT[catId]), sat: 1_000_000 + AT[catId] });
    const goes = (what: string) => nb(`I know that ${what} goes to the recipient (${FOREIGN.address!}).`);

    it.each([
      ['the first of the list', CAT_ID, OTHER_CAT, [CAT_ID, OTHER_CAT]],
      ['the second of the list', OTHER_CAT, CAT_ID, [CAT_ID, OTHER_CAT]],
      ['the first of the turned list', OTHER_CAT, CAT_ID, [OTHER_CAT, CAT_ID]],
      ['the second of the turned list', CAT_ID, OTHER_CAT, [OTHER_CAT, CAT_ID]],
    ])('%s is chosen', async (_, chosen, other, order) => {
      const cats = content({ assets: order.map(catOn) });
      const err = await sim(cats, { expectedCatId: chosen }).then(() => null, (e: unknown) => e as CatUtxoRefusedError);
      const request = err?.consentRequest;
      expect({ reason: err?.reason, userMessage: err?.userMessage, ids: request?.items.map((i) => i.id), statements: request?.statements }).toEqual({
        reason: 'multiple-cats',
        userMessage: nb(`This coin carries Cat #${NUMBER[chosen]} and, on another sat, Cat #${NUMBER[other]}. Moving it would move all of them.`),
        ids: [other],
        statements: [goes(`Cat #${NUMBER[other]}`)],
      });
      const token = request!.token;
      await expect(sim(cats, { expectedCatId: chosen, assetConsents: [{ token }] })).resolves.toMatchObject({ status: 'ready', assetConsentRequest: { token } });
      // The confirmation names the other cat, so it says nothing once the other cat is the one to move.
      await expect(sim(cats, { expectedCatId: other, assetConsents: [{ token }] })).rejects.toMatchObject({ code: 'asset-consent-stale' });
    });

    it.each([['first', CAT_ID, OTHER_CAT], ['second', OTHER_CAT, CAT_ID]])('an inscription on the sat of the cat not chosen is named too, one on the chosen cat\'s sat is not (%s chosen)', async (_, chosen, other) => {
      const both = [catOn(CAT_ID), catOn(OTHER_CAT)];
      const beside = await requestOf(content({ assets: [...both, inscriptionOn(other)] }), { expectedCatId: chosen });
      const along = await requestOf(content({ assets: [...both, inscriptionOn(chosen)] }), { expectedCatId: chosen });
      expect([beside.items.map((i) => i.id), along.items.map((i) => i.id)]).toEqual([[other, INSC], [other]]);
    });
  });

  describe('a smaller output 0', () => {
    const at = (offset: number) => content({ assets: [{ kind: 'cat', catId: CAT_ID, number: 1, satpoint: SATPOINT(offset), sat: 1_000_000 + offset }] });
    const shrunk = { catUtxo: { ...CAT_UTXO, value: 10_000 }, targetPostageSats: 546 };

    it('keeps a cat on its last sat', async () => {
      await expect(sim(at(545), shrunk)).resolves.toMatchObject({ status: 'ready', catOutputSats: 546 });
    });

    it('is refused when the cat would land behind it, before anything is signed', async () => {
      const message = 'the cat sits at offset 546 of its coin and would not land in output 0; pass a larger targetPostageSats or none';
      await expect(sim(at(546), shrunk)).rejects.toThrow(message);
      const sign = jest.fn(async () => ({ hex: 'deadbeefsigned', weight: 600 }));
      await expect(executeTransfer(params(shrunk), { ...readPorts(at(546)), sign: { sign }, broadcast: { broadcast: async () => ({ txid: 'x', channel: 'mempool' }) } }, { assetSpend: 'after-notice' })).rejects.toThrow(message);
      expect(sign.mock.calls).toEqual([]);
      await expect(sim(at(546), { catUtxo: shrunk.catUtxo })).resolves.toMatchObject({ status: 'ready', catOutputSats: 10_000 });
    });
  });

  it('a name that is no cat id is refused before anything is read', async () => {
    const inspectCatUtxo = jest.fn(async () => content());
    await expect(simulateTransfer(params({ expectedCatId: `${CAT_ID}i0` }), { ...readPorts(content()), catUtxoContent: { inspectCatUtxo } })).rejects.toThrow('invalid cat id');
    expect(inspectCatUtxo.mock.calls).toEqual([]);
  });
});

describe('transfer: no token lifts what is not a matter of confirmation', () => {
  const anyToken = [{ token: 'f'.repeat(64) }];

  it('a coin without a cat', async () => {
    await expect(sim(content({ assets: [] }), { assetConsents: anyToken })).rejects.toMatchObject({ reason: 'no-cat', consentRequest: null });
  });

  it('an asset the index cannot place on the coin', async () => {
    const unplaced = content({ assets: [...content().assets, { kind: 'inscription', inscriptionId: INSC, number: 7, satpoint: null, sat: null }] });
    const err = await sim(unplaced, { assetConsents: anyToken }).catch((e: unknown) => e) as CatUtxoRefusedError;
    expect(err).toMatchObject({ reason: 'content-unknown', unknownCause: { kind: 'unplaced' }, consentRequest: null });
    expect(err.userMessage).toContain('so it cannot be moved safely');
  });
});

describe('executeTransfer checks the confirmation on the transaction it signs', () => {
  const signPort = (): { port: SignPort; calls: number } & { count: () => number } => {
    let calls = 0;
    return { calls, count: () => calls, port: { sign: async () => { calls += 1; return { hex: 'deadbeefsigned', weight: 600 }; } } };
  };
  const broadcast: BroadcastPort = { broadcast: async () => ({ txid: 'broadcast-txid', channel: 'mempool' }) };

  it('without the confirmation it never reaches the signer', async () => {
    const sign = signPort();
    await expect(executeTransfer(params(), { ...readPorts(withInscriptionAt(400)), sign: sign.port, broadcast }, { assetSpend: 'after-notice' }))
      .rejects.toMatchObject({ reason: 'additional-inscriptions' });
    expect(sign.count()).toBe(0);
  });

  it('with it, it signs and returns the request', async () => {
    const request = await requestOf(withInscriptionAt(400));
    const sign = signPort();
    const out = await executeTransfer(params({ assetConsents: [{ token: request.token }] }), { ...readPorts(withInscriptionAt(400)), sign: sign.port, broadcast }, { assetSpend: 'after-notice' });
    expect({ txid: out.txid, signed: sign.count() }).toEqual({ txid: 'broadcast-txid', signed: 1 });
  });
});
