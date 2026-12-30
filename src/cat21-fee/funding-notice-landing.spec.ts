/**
 * @test-kind unit
 * Real:   fundingNoticeView, previewMint, previewInscribe, InscribeMintOrchestrator, recommendAvoidingConfirmation,
 *         the landing check and its information lines
 * Faked:  the content scan and the coin read (ports), the broadcast transport
 * Proves: an asset the landing information covers (it stays the wallet's own) is left out of the funding
 *         notice, and a coin with nothing else named gets no notice; other assets on the coin stay in it; no
 *         asset is named in both the information lines and the notice, for a mint, an inscribe and the
 *         inscribe orchestrator's snapshot. Each coin the landing check read carries what it found
 *         (`landingRefusal`: null, confirm or hard), a coin it did not read carries no claim; a recommendation
 *         left on a coin refused outright is marked not usable as the best fit.
 */
import { shortenIdentifier } from './coin-card.js';
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { previewInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { InscribeMintOrchestrator, type InscribeSnapshot } from '../inscribe/inscribe-mint-orchestrator.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { fundingNoticeView } from './funding-notice-view.js';
import { readFundingLanding } from '../inscribe/inscribe-asset-consent.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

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
const Z = 'c'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const inscriptionAt = (txid: string, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${txid}:0:${offset}`, sat: null });
const catAt = (txid: string, offset: number): CatUtxoAsset => ({ kind: 'cat', catId: CAT, number: 9, satpoint: `${txid}:0:${offset}`, sat: null });
const reading = (answers: Record<string, CatUtxoAsset[]>): CatUtxoContentPort => ({
  inspectCatUtxo: async (o) => ({ indexed: true, assets: answers[o] ?? [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}),
});
const scanOf = (details: Record<string, Partial<UtxoAssetDetail>>): ContentScanPort => ({
  classify: async (o) => (details[o] ? { verdict: 'has-assets', assets: { ...NOTHING, ...details[o] } } : 'clean'),
});

/** Every asset name a coin's scan gives, as the information lines and the notice both write it. */
const namesOf = (assets: UtxoAssetDetail) => [...assets.inscriptionIds.map((id) => `Inscription ${shortenIdentifier(id)}`), ...assets.cats.map((c) => `Cat #${c.number}`)];
/** The notice's asset lines as one text; the lines keep a number on one line with a non-breaking space, read here as a space. */
const noticeTextOf = (notice: ReturnType<typeof fundingNoticeView>) => (notice?.assetLines ?? []).map((l) => JSON.stringify(l)).join(' ').replace(/\u00a0/g, ' ');
/** The rule: an asset is named in the information lines or in the notice, never in both. */
function namedInBoth(landingInfo: string[], notice: ReturnType<typeof fundingNoticeView>, assets: UtxoAssetDetail): string[] {
  const noticeText = noticeTextOf(notice);
  return namesOf(assets).filter((name) => landingInfo.some((line) => line.includes(name)) && noticeText.includes(name));
}

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: ORDINALS, ownAddresses: [ORDINALS], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});
const inscribeParams = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: ORDINALS, ownAddresses: [ORDINALS],
  body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK,
  fundingTopology: 'separate-payment-address', ...over,
});
const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };

describe('the funding notice leaves out what the landing information covers', () => {
  it('fundingNoticeView: a coin whose only named asset is covered gets no notice; another asset on it stays, and comes back to the wallet; an untraced coin keeps the general sentence', () => {
    const assets = { ...NOTHING, inscriptionIds: [INSC], catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] };
    const onlyCovered = fundingNoticeView({ bucket: 'assets', assets: { ...NOTHING, inscriptionIds: [INSC] }, landingCovered: { inscriptionIds: [INSC], catIds: [], rareSats: [], runeNames: [] } }, { status: 'asset-notice' });
    const withCat = fundingNoticeView({ bucket: 'assets', assets, landingCovered: { inscriptionIds: [INSC], catIds: [], rareSats: [], runeNames: [] } }, { status: 'asset-notice' });
    const catCovered = fundingNoticeView({ bucket: 'assets', assets, landingCovered: { inscriptionIds: [], catIds: [CAT], rareSats: [], runeNames: [] } }, { status: 'asset-notice' });
    // No landingCovered: the SDK did not follow this coin through a build (a transfer, a bid).
    const untraced = fundingNoticeView({ bucket: 'assets', assets }, { status: 'asset-notice' });
    expect({
      onlyCovered,
      withCat: noticeTextOf(withCat).includes(INSC),
      withCatSentence: withCat?.sentence,
      catCoveredNamesCat: noticeTextOf(catCovered).includes('Cat #9'),
      untracedSentence: untraced?.sentence,
    }).toEqual({
      onlyCovered: null, withCat: false,
      withCatSentence: 'They leave the coin and come back to you, so they stay yours.',
      catCoveredNamesCat: false,
      untracedSentence: 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.',
    });
  });

  it('mint onto the sat of an inscription that stays yours: the information line, no notice; to someone else: the statement names it, the notice does not', async () => {
    const scan = scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } });
    const home = await previewMint(mintParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 0)] }) });
    const homeNotice = fundingNoticeView(home.simulation.fundingUtxo, { status: 'asset-notice' });
    expect({ info: home.simulation.landingInfo.length, notice: homeNotice, both: namedInBoth(home.simulation.landingInfo, homeNotice, home.simulation.fundingUtxo!.assets!) })
      .toEqual({ info: 1, notice: null, both: [] });

    // To someone else, confirmed: no information line; the statement names the inscription, so the notice does not.
    const port = reading({ [`${X}:0`]: [inscriptionAt(X, 0)] });
    const foreign = mintParams({ recipientAddress: FOREIGN, ownAddresses: [] });
    const refused = await previewMint(foreign, { utxos: lone, scan, catUtxoContent: port });
    const token = refused.simulation.assetConsentRequests[0].token;
    const away = await previewMint({ ...foreign, assetConsents: [{ token }] }, { utxos: lone, scan, catUtxoContent: port });
    const awayNotice = fundingNoticeView(away.simulation.fundingUtxo, { status: 'asset-notice' });
    expect({ info: away.simulation.landingInfo, inNotice: noticeTextOf(awayNotice).includes(shortenIdentifier(INSC)), inStatement: away.simulation.assetConsentRequests.some((r) => r.statements.some((st) => st.includes(shortenIdentifier(INSC)))) })
      .toEqual({ info: [], inNotice: false, inStatement: true });
  });

  it('inscribe onto the sat of a cat that stays yours, with an inscription elsewhere on the coin: the cat in the information line only, the inscription in the notice only', async () => {
    const scan = scanOf({ [`${X}:0`]: { inscriptionIds: [INSC], catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] } });
    const { simulation } = await previewInscribe(inscribeParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 0), inscriptionAt(X, 5_000)] }) });
    const notice = fundingNoticeView(simulation.fundingUtxo, { status: 'asset-notice' });
    const noticeText = noticeTextOf(notice);
    expect({
      info: simulation.landingInfo, inscriptionInNotice: noticeText.includes(INSC), catInNotice: noticeText.includes('Cat #9'),
      both: namedInBoth(simulation.landingInfo, notice, simulation.fundingUtxo!.assets!),
    }).toEqual({
      info: ['The new inscription is inscribed on the sat of Cat #9. Cat #9\u00a0is not lost: it stays yours and now also carries the new inscription.'],
      inscriptionInNotice: true, catInNotice: false, both: [],
    });
  });

  it('the inscribe orchestrator\'s resolved coin carries the same: no notice for a reinscription that stays yours', async () => {
    const o = new InscribeMintOrchestrator({
      openSends: openSendsWithoutNode(),
      getUtxos: async () => [{ txid: X, vout: 0, value: 200_000, status: { confirmed: true } }],
      scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }),
      catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 0)] }),
      transport: recordingInscribeTransport(),
      network: NETWORK,
      fundingTopology: 'derive',
    });
    await o.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS, paymentAddress: mintPayment, paymentPublicKey: hex.encode(PUB) });
    o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('x'), contentType: 'text/plain' }, recipient: ORDINALS });
    o.setFeeRate(10);
    const s = await new Promise<InscribeSnapshot>((resolve) => {
      let unsub: () => void = () => {};
      unsub = o.subscribe((x) => { if (x.resolvedFundingStatus !== null && x.resolvedFundingStatus !== 'scanning') { unsub(); resolve(x); } });
    });
    const notice = fundingNoticeView(s.resolvedFundingUtxo, { status: 'asset-notice' });
    expect({ info: s.landingInfo.length, notice, both: namedInBoth(s.landingInfo, notice, s.resolvedFundingUtxo!.assets!) }).toEqual({ info: 1, notice: null, both: [] });
  });
});

/** The inscribe orchestrator on one 200,000-sat coin, settled once its funding is decided. */
async function inscribeSnapshotOn(scan: ContentScanPort, port: CatUtxoContentPort, batch = false): Promise<InscribeSnapshot> {
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    getUtxos: async () => [{ txid: X, vout: 0, value: 200_000, status: { confirmed: true } }],
    scan, catUtxoContent: port, transport: recordingInscribeTransport(), network: NETWORK, fundingTopology: 'derive',
  });
  await o.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS, paymentAddress: mintPayment, paymentPublicKey: hex.encode(PUB) });
  const source = { kind: 'file' as const, body: new TextEncoder().encode('x'), contentType: 'text/plain' };
  if (batch) o.setBatch({ mode: 'separate-outputs', inscriptions: [{ source }] });
  else o.setContent({ source, recipient: ORDINALS });
  o.setFeeRate(10);
  return new Promise<InscribeSnapshot>((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((x) => { if (x.actionInputRefusal !== null || (x.resolvedFundingStatus !== null && x.resolvedFundingStatus !== 'scanning')) { unsub(); resolve(x); } });
  });
}

describe('each coin the landing check read says what it found; a coin refused outright is never the usable best fit', () => {
  const three = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }, { txid: Y, vout: 0, value: 90_000 }, { txid: Z, vout: 0, value: 120_000 }] };
  const scan = scanOf({ [`${X}:0`]: { catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] }, [`${Y}:0`]: { inscriptionIds: [INSC] }, [`${Z}:0`]: { inscriptionIds: [INSC] } });

  it('X refused outright (hard), Y clean on its landing sat (null), Z never read (no field); the pick is Y, usable', async () => {
    const { simulation } = await previewMint(mintParams({ recipientAddress: FOREIGN, ownAddresses: [] }), {
      utxos: three, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 0)], [`${Y}:0`]: [inscriptionAt(Y, 5_000)], [`${Z}:0`]: [inscriptionAt(Z, 0)] }),
    });
    const of = (txid: string) => simulation.recommendation.candidates.find((c) => c.txid === txid);
    expect({
      x: of(X)?.landingRefusal && { code: of(X)!.landingRefusal!.code, kind: of(X)!.landingRefusal!.kind },
      y: of(Y)?.landingRefusal, zHasField: of(Z) !== undefined && 'landingRefusal' in of(Z)!,
      picked: simulation.fundingUtxo?.txid, usable: simulation.recommendedUsable,
    }).toEqual({ x: { code: 'funding-sat-unconfirmed', kind: 'hard' }, y: null, zHasField: false, picked: Y, usable: true });
  });

  it('an inscription leaving for someone else is a checkbox (confirm)', async () => {
    const { simulation } = await previewMint(mintParams({ recipientAddress: FOREIGN, ownAddresses: [] }), {
      utxos: lone, scan: scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), catUtxoContent: reading({ [`${X}:0`]: [inscriptionAt(X, 0)] }),
    });
    expect({ kind: simulation.recommendation.recommended?.landingRefusal?.kind, usable: simulation.recommendedUsable }).toEqual({ kind: 'confirm', usable: true });
  });

  it('the only coin refused outright stays the recommendation, marked not usable as the best fit', async () => {
    const { simulation, refusal } = await previewMint(mintParams(), { utxos: lone, scan: scanOf({ [`${X}:0`]: { catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] } }), catUtxoContent: reading({ [`${X}:0`]: [catAt(X, 0)] }) });
    expect({ recommended: simulation.recommendation.recommended?.txid, usable: simulation.recommendedUsable, fundingUtxo: simulation.fundingUtxo, refusal: refusal?.code })
      .toEqual({ recommended: X, usable: false, fundingUtxo: null, refusal: 'funding-sat-unconfirmed' });
  });

  it('the inscribe orchestrator: an asset without a position on the only coin is refused outright, the recommendation not usable as the best fit', async () => {
    const unplaced: CatUtxoAsset = { ...inscriptionAt(X, 0), satpoint: null };
    const s = await inscribeSnapshotOn(scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), reading({ [`${X}:0`]: [unplaced] }));
    expect({ kind: s.fundingRecommendation.recommended?.landingRefusal?.kind, usable: s.recommendedUsable }).toEqual({ kind: 'hard', usable: false });
  });

  it('the same for a batch, whose first inscription goes onto the funding coin\'s first sat', async () => {
    const unplaced: CatUtxoAsset = { ...inscriptionAt(X, 0), satpoint: null };
    const s = await inscribeSnapshotOn(scanOf({ [`${X}:0`]: { inscriptionIds: [INSC] } }), reading({ [`${X}:0`]: [unplaced] }), true);
    expect({ kind: s.fundingRecommendation.recommended?.landingRefusal?.kind, usable: s.recommendedUsable }).toEqual({ kind: 'hard', usable: false });
  });
});

describe('the refusal for an asset without a position reads as a sentence', () => {
  const refusalFor = async (assets: CatUtxoAsset[]) => {
    try {
      await readFundingLanding({ txid: X, vout: 0 }, 0, 'mint', reading({ [`${X}:0`]: assets }));
      return 'no refusal';
    } catch (err) {
      return (err as { userMessage: string }).userMessage.replace(/\u00a0/g, ' ');
    }
  };
  it('a named cat, a cat known by nothing but its kind, and two assets', async () => {
    const nowhere = { satpoint: null };
    expect({
      named: await refusalFor([{ ...catAt(X, 0), ...nowhere }]),
      unnamed: await refusalFor([{ ...catAt(X, 0), number: null, ...nowhere }]),
      two: await refusalFor([{ ...catAt(X, 0), ...nowhere }, { ...inscriptionAt(X, 0), ...nowhere }]),
    }).toEqual({
      named: 'The coin paying for this mint carries Cat #9, which has no position on the coin, so it is not used.',
      unnamed: 'The coin paying for this mint carries a cat whose number is not known, and it has no position on the coin, so it is not used.',
      two: `The coin paying for this mint carries Cat #9 and Inscription ${shortenIdentifier(INSC)}, which have no position on the coin, so it is not used.`,
    });
  });
});

it('a coin with more rare sats than the list holds is never told to come back whole, also when all listed ones are followed', () => {
  const rareSat = { sat: '5000000000', offset: 0, block: 1, kind: 'uncommon' as const };
  const landingCovered = { inscriptionIds: [], catIds: [], rareSats: [rareSat.sat], runeNames: [] };
  const sentence = (moreRareSats: boolean) => fundingNoticeView({ bucket: 'assets', assets: { ...NOTHING, inscriptionIds: [INSC], rareSats: [rareSat], moreRareSats }, landingCovered }, { status: 'asset-notice' })?.sentence;
  const onlyListed = fundingNoticeView({ bucket: 'assets', assets: { ...NOTHING, rareSats: [rareSat], moreRareSats: true }, landingCovered }, { status: 'asset-notice' });
  expect(sentence(false)).toBe('They leave the coin and come back to you, so they stay yours.');
  expect({ same: sentence(true) === sentence(false), noticeStays: onlyListed !== null }).toEqual({ same: false, noticeStays: true });
});
