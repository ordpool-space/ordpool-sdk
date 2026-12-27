/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, readFundingLanding, the information lines, the statements,
 *         fundingNoticeView
 * Faked:  the content scan and the coin read (ports)
 * Proves: a rare sat on the funding coin's landing sat that stays the wallet's own is told as information,
 *         in the approved line (alone, with an inscription, with a cat, under a reinscription), and is out of
 *         the funding notice; one that goes to someone else is a statement with a box and the full address;
 *         a rare sat elsewhere on the coin stays in the notice. Every named asset is named in exactly one
 *         place: the information, the notice or a statement.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, RareSatOnCoin, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { previewInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { shortenIdentifier } from './coin-card.js';
import { fundingNoticeView } from './funding-notice-view.js';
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
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const uncommonAt = (offset: number): RareSatOnCoin => ({ sat: String(45_000_000_000 + offset), offset, block: 9, kind: 'uncommon' });
const withRare = (r: RareSatOnCoin, more: Partial<UtxoAssetDetail> = {}): Partial<UtxoAssetDetail> => ({ ...more, rareSats: [r], rareSat: { sat: r.sat, block: r.block, rarity: 'uncommon' } });
const inscriptionAt = (offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${X}:0:${offset}`, sat: null });
const catAt = (offset: number): CatUtxoAsset => ({ kind: 'cat', catId: CAT, number: 9, satpoint: `${X}:0:${offset}`, sat: null });
const reading = (assets: CatUtxoAsset[]): CatUtxoContentPort => ({ inspectCatUtxo: async () => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }) });
const scanOf = (detail: Partial<UtxoAssetDetail>): ContentScanPort => ({ classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, ...detail } }) });
const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };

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
/** Where each named asset is named: in the information, the notice, the statements. Each must be named in exactly one. */
function placesOf(detail: Partial<UtxoAssetDetail>, info: string[], notice: ReturnType<typeof fundingNoticeView>, statements: string[]): Record<string, number> {
  const names = [
    ...(detail.inscriptionIds ?? []).map((id) => `inscription ${shortenIdentifier(id)}`),
    ...(detail.inscriptionIds ?? []).map((id) => `inscription ${id}`),
    ...(detail.cats ?? []).map((c) => `cat #${c.number}`),
    ...(detail.rareSats ?? []).map((r) => `${r.kind} sat from block ${r.block}`),
  ];
  const noticeText = norm((notice?.assetLines ?? []).map((l) => l.text).join(' | '));
  const places = [norm(info.join(' | ')), noticeText, norm(statements.join(' | '))];
  const out: Record<string, number> = {};
  for (const name of names) {
    const key = name.replace(/^inscription [0-9a-f]{64}i\d+$/, (m) => `inscription ${shortenIdentifier(m.slice(12))}`);
    out[key] = (out[key] ?? 0) + places.filter((p) => p.includes(norm(name))).length;
  }
  return out;
}

async function mint(detail: Partial<UtxoAssetDetail>, assets: CatUtxoAsset[], over: Partial<MintCoreParams> = {}) {
  const { simulation } = await previewMint(mintParams(over), { utxos: lone, scan: scanOf(detail), catUtxoContent: reading(assets) });
  const notice = fundingNoticeView(simulation.fundingUtxo ?? simulation.recommendation.recommended, { status: 'asset-notice' });
  const statements = simulation.assetConsentRequests.flatMap((r) => r.statements);
  return { info: simulation.landingInfo, notice, statements, places: placesOf(detail, simulation.landingInfo, notice, statements) };
}
async function inscribe(detail: Partial<UtxoAssetDetail>, assets: CatUtxoAsset[]) {
  const { simulation } = await previewInscribe(inscribeParams(), { utxos: lone, scan: scanOf(detail), catUtxoContent: reading(assets) });
  const notice = fundingNoticeView(simulation.fundingUtxo, { status: 'asset-notice' });
  const statements = simulation.assetConsentRequests.flatMap((r) => r.statements);
  return { info: simulation.landingInfo, notice, statements, places: placesOf(detail, simulation.landingInfo, notice, statements) };
}

describe('a rare sat on the landing sat', () => {
  it('alone, the cat minted onto it at home: the information line, no notice', async () => {
    const r = await mint(withRare(uncommonAt(0)), []);
    expect({ info: r.info, notice: r.notice, places: r.places }).toEqual({
      info: ['The new cat is minted on the uncommon sat from block\u00a09. The rare sat is not lost: it stays yours and now carries the new cat.'],
      notice: null, places: { 'uncommon sat from block 9': 1 },
    });
  });

  it('with an inscription, the cat minted onto both at home: one line', async () => {
    const r = await mint(withRare(uncommonAt(0), { inscriptionIds: [INSC] }), [inscriptionAt(0)]);
    expect({ info: r.info, notice: r.notice, places: r.places }).toEqual({
      info: [`The new cat is minted on the sat of Inscription ${shortenIdentifier(INSC)}, which is also the uncommon sat from block\u00a09. Neither is lost: both stay yours, and the sat now also carries the new cat.`],
      notice: null, places: { [`inscription ${shortenIdentifier(INSC)}`]: 1, 'uncommon sat from block 9': 1 },
    });
  });

  it('with a cat, an inscription inscribed onto both at home: one line', async () => {
    const r = await inscribe(withRare(uncommonAt(0), { catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] }), [catAt(0)]);
    expect({ info: r.info, places: r.places }).toEqual({
      info: ['The new inscription is inscribed on the sat of Cat #9, which is also the uncommon sat from block\u00a09. Cat #9\u00a0and the rare sat are not lost: they stay yours and the sat now also carries the new inscription.'],
      places: { 'cat #9': 1, 'uncommon sat from block 9': 1 },
    });
  });

  it('under a reinscription at home: one line', async () => {
    const r = await inscribe(withRare(uncommonAt(0), { inscriptionIds: [INSC] }), [inscriptionAt(0)]);
    expect({ info: r.info, places: r.places }).toEqual({
      info: [`The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(INSC)}, which is also the uncommon sat from block\u00a09. Both stay yours.`],
      places: { [`inscription ${shortenIdentifier(INSC)}`]: 1, 'uncommon sat from block 9': 1 },
    });
  });

  it('going to someone else: a statement with the full address, no information line', async () => {
    const r = await mint(withRare(uncommonAt(0)), [], { recipientAddress: FOREIGN, ownAddresses: [] });
    expect({ info: r.info, statements: r.statements }).toEqual({
      info: [], statements: [nb(`I know that the uncommon sat from block\u00a09 goes to the recipient (${FOREIGN}), together with the new cat on its sat.`)],
    });
  });

  // The scan lists a sat once per kind it has; the sentences name it once.
  const twoKindsAt = (offset: number): Partial<UtxoAssetDetail> => ({
    rareSats: [{ sat: '5000110005', offset, block: 1, kind: 'paliblock' }, { sat: '5000110005', offset, block: 1, kind: 'palindrome-3d' }],
  });
  const satMentions = (r: { info: string[]; statements: string[] }) => [...r.info, ...r.statements].join(' | ').split('5000110005').length - 1;
  it.each([
    ['on the landing sat, at home: the information line', () => mint(twoKindsAt(0), [])],
    ['on the landing sat, to someone else: the statement', () => mint(twoKindsAt(0), [], { recipientAddress: FOREIGN, ownAddresses: [] })],
    ['in the fee: the statement', async () => {
      const { simulation } = await previewMint(mintParams(), { utxos: { spendableUtxos: async () => [{ txid: X, vout: 0, value: 15_000 }] }, scan: scanOf(twoKindsAt(14_454)), catUtxoContent: reading([]) });
      return { info: simulation.landingInfo, statements: simulation.assetConsentRequests.flatMap((q) => q.statements) };
    }],
  ])('a sat with two kinds, %s names its sat number once', async (_name, run) => {
    expect(satMentions(await run())).toBe(1);
  });

  it('a rare sat elsewhere on the coin stays in the notice, and no information line names it', async () => {
    const r = await mint(withRare(uncommonAt(500)), []);
    expect({ info: r.info, inNotice: r.places['uncommon sat from block 9'] }).toEqual({ info: [], inNotice: 1 });
  });
});
