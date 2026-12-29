/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, readFundingLanding, the request and its statements, the sentence
 *         above the boxes, landingCovered, fundingNoticeView, the avoidance
 * Faked:  the content scan and the coin read (ports)
 * Proves: every asset on a funding coin, wherever it sits, goes where the built transaction takes it (first
 *         in, first out): to the miner as fee or to an address not the wallet's needs a box ("I know that Cat #7
 *         goes to the miner as fee and is lost."), home as change stays in the notice; the sentence above the
 *         boxes says what leaves the wallet; an automatic pick never takes such a coin while another covers;
 *         every named asset is named in exactly one place (information, notice or statement).
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import * as core from '../core.js';
import * as main from '../index.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, RareSatOnCoin, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { previewInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { shortenIdentifier } from '../cat21-fee/coin-card.js';
import { pickAnotherCoinSentence } from './pick-another-coin.js';
import { fundingNoticeView } from '../cat21-fee/funding-notice-view.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintPayment = btc.p2wpkh(PUB, scure).address!;
const tr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const ORDINALS = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;

const X = 'a'.repeat(64);
const Y = 'b'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const catAt = (txid: string, offset: number): CatUtxoAsset => ({ kind: 'cat', catId: CAT, number: 7, satpoint: `${txid}:0:${offset}`, sat: null });
const inscriptionAt = (txid: string, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${txid}:0:${offset}`, sat: null });
const reading = (answers: Record<string, CatUtxoAsset[]>, runes: Record<string, string[]> = {}): CatUtxoContentPort => ({
  inspectCatUtxo: async (o) => ({ indexed: true, assets: answers[o] ?? [], runeNames: runes[o] ?? [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }),
});
const scanOf = (details: Record<string, Partial<UtxoAssetDetail>>): ContentScanPort => ({
  classify: async (o) => (details[o] ? { verdict: 'has-assets', assets: { ...NOTHING, ...details[o] } } : 'clean'),
});
const CAT_DETAIL = { catIds: [CAT], cats: [{ catId: CAT, number: 7, sat: null }] };
const coinsOf = (...c: Array<[string, number]>) => ({ spendableUtxos: async () => c.map(([txid, value]) => ({ txid, vout: 0, value })) });

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: ORDINALS, ownAddresses: [ORDINALS], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});
const inscribeParams = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: ORDINALS, ownAddresses: [ORDINALS],
  body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK,
  fundingTopology: 'separate-payment-address', ...over,
});

const norm = (t: string) => t.replace(/ /g, ' ').toLowerCase();
/** How many of the places (information, notice, statements) name the asset; the rule is exactly one. */
function placesOf(name: string, info: string[], notice: ReturnType<typeof fundingNoticeView>, statements: string[]): number {
  const places = [info.join(' | '), (notice?.assetLines ?? []).map((l) => l.text).join(' | '), statements.join(' | ')].map(norm);
  return places.filter((p) => p.includes(norm(name))).length;
}

describe('every asset on a funding coin goes where the build takes it', () => {
  it('a cat in the fee: a box, the sentence above it, the coin still auto-picked only behind the box; with the token it goes through and the notice does not name it', async () => {
    const ports = { utxos: coinsOf([X, 15_000]), scan: scanOf({ [`${X}:0`]: CAT_DETAIL }), catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 14_454)] }) };
    const refused = await previewMint(mintParams(), ports);
    const request = refused.simulation.assetConsentRequests[0];
    const given = await previewMint(mintParams({ assetConsents: [{ token: request.token }] }), ports);
    const notice = fundingNoticeView(given.simulation.fundingUtxo, { status: 'asset-notice' });
    expect({
      code: refused.refusal?.code, message: refused.refusal?.message, userMessage: refused.refusal?.userMessage, statements: request.statements,
      afterToken: { refusal: given.refusal, places: placesOf('Cat #7', given.simulation.landingInfo, notice, request.statements) },
    }).toEqual({
      code: 'funding-assets-leave',
      message: `funding ${X}:0: carries Cat #7, leaving the wallet with this transaction, unconfirmed`,
      userMessage: 'The coin paying for this mint carries Cat #7, which leaves your wallet with this transaction. Confirm it below to use this coin.',
      statements: [nb('I know that Cat #7 goes to the miner as fee and is lost.')],
      afterToken: { refusal: null, places: 1 },
    });
  });

  it('a confirmation that matches no request: the message names what leaves now, not the landing sat', async () => {
    const ports = { utxos: coinsOf([X, 15_000]), scan: scanOf({ [`${X}:0`]: CAT_DETAIL }), catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 14_454)] }) };
    const { simulation } = await previewMint(mintParams(), ports);
    const { refusal } = await previewMint(mintParams({ assetConsents: [{ token: `${simulation.assetConsentRequests[0].token}0` }] }), ports);
    expect({ code: refusal?.code, message: refusal?.message }).toEqual({
      code: 'asset-consent-stale',
      message: `funding ${X}:0: carries Cat #7, leaving the wallet with this transaction, unconfirmed; a confirmation given matches no current request`,
    });
  });

  it.each<[string, Partial<UtxoAssetDetail>, string]>([
    ['more rare sats, none listed', { moreRareSats: true }, 'rare sats'],
    ['only the headline rare sat, without a position', { rareSat: { sat: '5000000000', block: 1, rarity: 'uncommon' } }, 'rare sats'],
    ['one listed, on the change, and more', { moreRareSats: true, rareSats: [{ sat: '5000000000', offset: 5_000, block: 1, kind: 'uncommon' }] }, 'more than 1 rare sat'],
  ])('a scan that names %s: a box, never "more than 0"', async (_name, detail, what) => {
    const assets = { ...NOTHING, ...detail };
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: detail }), catUtxoContent: reading({}) };
    const pin = { selectedFundingUtxo: { txid: X, vout: 0, value: 60_000, bucket: 'assets' as const, assets } };
    const { simulation, refusal } = await previewMint(mintParams(pin), ports);
    expect({ code: refusal?.code, message: refusal?.message, userMessage: refusal?.userMessage.replace(/\u00a0/g, ' '), statements: simulation.assetConsentRequests[0]?.statements }).toEqual({
      code: 'funding-assets-leave',
      message: `funding ${X}:0: carries ${what}, some of which can leave the wallet with this transaction, unconfirmed`,
      userMessage: `The coin paying for this mint carries ${what}, some of which can leave your wallet with this transaction. Confirm them below to use this coin.`,
      statements: [nb(`I know that this coin carries ${what}, and whatever of them leaves goes to the miner as fee, where it is lost.`)],
    });
  });

  describe('a page without a box for more rare sats than the list holds', () => {
    const LISTED: RareSatOnCoin = { sat: '5000000000', offset: 5_000, block: 1, kind: 'uncommon' };
    const toFee = { selected: 15_000, over: {} };
    const toSomeoneElse = { selected: 15_000, over: { recipientAddress: FOREIGN, ownAddresses: [] } };
    /** The first request of a mint paid by a coin with these assets, and the sentence above its box. */
    const asked = async (detail: Partial<UtxoAssetDetail>, placed: CatUtxoAsset[], { selected, over }: { selected: number; over: Partial<MintCoreParams> } = toFee) => {
      const assets = { ...NOTHING, ...detail };
      const ports = { utxos: coinsOf([X, selected]), scan: scanOf({ [`${X}:0`]: detail }), catUtxoContent: reading({ [`${X}:0`]: placed }, { [`${X}:0`]: assets.runeNames }) };
      const pin = { selectedFundingUtxo: { txid: X, vout: 0, value: selected, bucket: 'assets' as const, assets } };
      const { simulation, refusal } = await previewMint(mintParams({ ...pin, ...over }), ports);
      return { request: simulation.assetConsentRequests[0], above: refusal?.userMessage };
    };
    const more = { moreRareSats: true, rareSats: [LISTED] };
    const MORE = 'more than 1 rare sat, some of which can leave your wallet with this transaction. Pick another coin.';

    it.each<[string, Partial<UtxoAssetDetail>, CatUtxoAsset[], string, typeof toFee | typeof toSomeoneElse]>([
      ['nothing else', more, [], MORE, toFee],
      ['none of them listed', { moreRareSats: true }, [], 'rare sats, some of which can leave your wallet with this transaction. Pick another coin.', toFee],
      ['a cat in the fee', { ...more, ...CAT_DETAIL }, [catAt(X, 14_454)], `Cat #7, which leaves your wallet with this transaction, and ${MORE}`, toFee],
      ['an inscription on the landing sat, to someone else', { ...more, inscriptionIds: [INSC] }, [inscriptionAt(X, 0)], `Inscription ${shortenIdentifier(INSC)} on the sat the new cat goes onto, and ${MORE}`, toSomeoneElse],
      ['a rune, to someone else', { ...more, runeNames: ['UNCOMMON•GOODS'] }, [], `Rune UNCOMMON•GOODS (amount unknown), which leaves your wallet with this transaction, and ${MORE}`, toSomeoneElse],
    ])('%s: the sentence says to pick another coin, and names the same as the one above the box', async (_name, detail, placed, said, how) => {
      const { request, above } = await asked(detail, placed, how);
      const told = pickAnotherCoinSentence(request);
      expect(told?.text.replace(/\u00a0/g, ' ')).toBe(`The coin paying for this mint carries ${said}`);
      expect(told?.text.replace(' Pick another coin.', ' Confirm them below to use this coin.')).toBe(above);
      expect(told?.counts.filter((c) => c.kind === 'rare-sat')).toEqual([expect.objectContaining({ items: request.moreRareSats?.items, complete: false })]);
    });

    it('is offered to the wallet only: the entry of the websites has the sentence above the box and not this one', () => {
      expect([Object.keys(core), Object.keys(main)].map((names) => names.includes('pickAnotherCoinSentence'))).toEqual([true, false]);
    });

    it('a whole list, a coin that could not be read, another coin of the action, and another action: null', async () => {
      const whole = await asked(CAT_DETAIL, [catAt(X, 14_454)]);
      expect(whole.request.items).toHaveLength(1);
      expect(pickAnotherCoinSentence(whole.request)).toBeNull();
      const { request } = await asked(more, []);
      expect(pickAnotherCoinSentence({ ...request, unchecked: { destinations: [], known: [] } })).toBeNull();
      expect(pickAnotherCoinSentence({ ...request, role: 'sat-source' })).toBeNull();
      for (const action of ['inscribe', 'transfer'] as const) expect(pickAnotherCoinSentence({ ...request, action })).toBeNull();
    });
  });

  it('an inscription that returns home as change: no box, and the notice names it', async () => {
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 5_000)] }) };
    const { simulation, refusal } = await previewMint(mintParams(), ports);
    const notice = fundingNoticeView(simulation.fundingUtxo, { status: 'asset-notice' });
    expect({ refusal, requests: simulation.assetConsentRequests, places: placesOf(`Inscription ${shortenIdentifier(INSC)}`, simulation.landingInfo, notice, []) })
      .toEqual({ refusal: null, requests: [], places: 1 });
  });

  it('an inscription inside the new cat\'s output, to someone else: a box with the full address', async () => {
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 330)] }) };
    const { simulation } = await previewMint(mintParams({ recipientAddress: FOREIGN, ownAddresses: [] }), ports);
    expect(simulation.assetConsentRequests[0]?.statements).toEqual([nb(`I know that Inscription ${shortenIdentifier(INSC)} goes to the recipient (${FOREIGN}).`)]);
  });

  it('on the landing sat and in the fee at once: one sentence above the boxes for both, under the landing code', async () => {
    const ports = {
      utxos: coinsOf([X, 15_000]),
      scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC], ...CAT_DETAIL } }),
      catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 0), catAt(X, 14_454)] }),
    };
    const { refusal, simulation } = await previewMint(mintParams({ recipientAddress: FOREIGN, ownAddresses: [] }), ports);
    expect({ code: refusal?.code, message: refusal?.message, userMessage: refusal?.userMessage.replace(/\u00a0/g, ' '), statements: simulation.assetConsentRequests[0]?.statements }).toEqual({
      code: 'funding-sat-unconfirmed',
      message: `funding ${X}:0: carries Inscription ${INSC} on the sat the new cat goes onto, and Cat #7, leaving the wallet with this transaction, unconfirmed`,
      userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(INSC)} on the sat the new cat goes onto, and Cat #7, which leaves your wallet with this transaction. Confirm them below to use this coin.`,
      statements: [
        nb(`I know that Inscription ${shortenIdentifier(INSC)} goes to the recipient (${FOREIGN}), together with the new cat on its sat.`),
        nb('I know that Cat #7 goes to the miner as fee and is lost.'),
      ],
    });
  });

  it('two assets in the fee: the plural', async () => {
    const ports = {
      utxos: coinsOf([X, 15_000]),
      scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC], ...CAT_DETAIL } }),
      catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 14_000), catAt(X, 14_454)] }),
    };
    const { refusal } = await previewMint(mintParams(), ports);
    expect(refusal?.userMessage.replace(/\u00a0/g, ' ')).toBe(`The coin paying for this mint carries Inscription ${shortenIdentifier(INSC)} and Cat #7, which leave your wallet with this transaction. Confirm them below to use this coin.`);
  });

  it('a rare sat in the fee: a box', async () => {
    const rare: RareSatOnCoin = { sat: '45000014454', offset: 14_454, block: 9, kind: 'uncommon' };
    const ports = { utxos: coinsOf([X, 15_000]), scan: scanOf({ [`${X}:0`]: { rareSats: [rare], rareSat: { sat: rare.sat, block: 9, rarity: 'uncommon' } } }), catUtxoContent: reading({}) };
    const { simulation } = await previewMint(mintParams(), ports);
    expect(simulation.assetConsentRequests[0]?.statements).toEqual([nb('I know that the uncommon sat from block 9 goes to the miner as fee and is lost.')]);
  });

  it('runes on the funding coin go with the new cat: to someone else they need a box, and the notice does not name them once confirmed', async () => {
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: { runeNames: ['UNCOMMON•GOODS'] } }), catUtxoContent: reading({}, { [`${X}:0`]: ['UNCOMMON•GOODS'] }) };
    const foreign = mintParams({ recipientAddress: FOREIGN, ownAddresses: [] });
    const refused = await previewMint(foreign, ports);
    const request = refused.simulation.assetConsentRequests[0];
    const given = await previewMint({ ...foreign, assetConsents: [{ token: request.token }] }, ports);
    expect({ statements: request.statements, covered: given.simulation.fundingUtxo?.landingCovered?.runeNames }).toEqual({
      statements: [nb(`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the recipient (${FOREIGN}).`)],
      covered: ['UNCOMMON•GOODS'],
    });
  });

  it('inscribe: an inscription past the commit output lands in the reveal fee, a box', async () => {
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 1_000)] }) };
    const { simulation } = await previewInscribe(inscribeParams(), ports);
    expect(simulation.assetConsentRequests[0]?.statements).toEqual([nb(`I know that Inscription ${shortenIdentifier(INSC)} goes to the miner as fee and is lost.`)]);
  });

  it('the automatic pick passes over a coin with a cat in the fee while another covers', async () => {
    const ports = {
      utxos: coinsOf([X, 15_000], [Y, 60_000]),
      scan: scanOf({ [`${X}:0`]: CAT_DETAIL, [`${Y}:0`]: { inscriptionIds: [INSC] } }),
      catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 14_454)], [`${Y}:0`]: [inscriptionAt(Y, 5_000)] }),
    };
    const { simulation, refusal } = await previewMint(mintParams(), ports);
    expect({ picked: simulation.fundingUtxo?.txid === Y, refusal, xRow: simulation.recommendation.candidates.find((c) => c.txid === X)?.landingRefusal?.kind })
      .toEqual({ picked: true, refusal: null, xRow: 'confirm' });
  });
});
