/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator (single and batch: preview, consent,
 *         mint), Cat21MintOrchestrator, Cat21Service.createCat21Transaction,
 *         inscribeChildAndBroadcast, the commit and reveal builders
 * Faked:  the content scan and the coin read (ports), the broadcast
 *         transport, the wallet's signer
 * Proves: every surface that inscribes or mints without a sat source reads
 *         what already sits on the funding coin's sat the new inscription or
 *         cat goes onto, shows the request in its snapshot, and asks no
 *         wallet before the token of exactly that request is given. A batch
 *         puts its first inscription there; in satpoints mode the
 *         inscriptions sit on their own coins and the funding coin carries
 *         none.
 */
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { shortenIdentifier } from '../cat21-fee/coin-card.js';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { firstValueFrom } from 'rxjs';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { InscribeMintOrchestrator, InscribeOrchestratorDeps, InscribeSnapshot, InscribeWalletContext } from './inscribe-mint-orchestrator.js';
import type { ContentScanPort, UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import type { CatUtxoAsset, CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { Cat21Service } from '../cat21-mint/cat21.service.js';
import { Cat21MintOrchestrator, type MintSnapshot } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { Cat21SdkConfig } from '../cat21-mint/cat21-sdk-config.js';
import { consentRequestsOf } from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';
import { inscribeChildAndBroadcast } from './inscribe-child-orchestrator.js';
import { inscribeBatchAndBroadcast } from './inscribe-orchestrator.js';
import { readFundingLanding } from './inscribe-asset-consent.js';
import { fundingNoticeView } from '../cat21-fee/funding-notice-view.js';

// Only the signer registry is faked: every surface runs its real build and
// check, and the fake signer records whether a wallet was asked at all.
jest.mock('../wallet/signers', () => {
  const actual = jest.requireActual('../wallet/signers') as Record<string, unknown>;
  return { ...actual, findSignerOrThrow: jest.fn() };
});
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ordKey = schnorr.utils.randomPrivateKey();
const ordTr = btc.p2tr(schnorr.getPublicKey(ordKey), undefined, btc.NETWORK, true);
/** Someone else's addresses (the x-only keys of 1G and 2G). */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;
const FOREIGN_2 = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, btc.NETWORK).address!;

const wallet: InscribeWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ordTr.address!,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const funding: TxnOutput = { txid: 'a'.repeat(64), vout: 0, status: { confirmed: true }, value: 200_000 };
const FUNDING = `${funding.txid}:0`;
const OTHER = normalizeInscriptionId(`${'b'.repeat(64)}i0`);
const inscriptionAt = (offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: OTHER, number: 7, satpoint: `${FUNDING}:${offset}`, sat: null });

const NOTHING: UtxoAssetDetail = {
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
};
const named: UtxoClassification = { verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: [OTHER] } };
const reading = (assets: CatUtxoAsset[]): CatUtxoContentPort => ({
  inspectCatUtxo: async () => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}),
});
/** The scan beside a coin read: it names what the read places at that moment, and `named` when the read fails. */
const scanOf = (read: CatUtxoContentPort): ContentScanPort => ({
  classify: async (outpoint) => {
    if (outpoint !== FUNDING) return 'clean';
    const content = await read.inspectCatUtxo(outpoint).catch(() => null);
    if (!content) return named;
    const cats = content.assets.flatMap((a) => (a.kind === 'cat' ? [{ catId: a.catId, number: a.number, sat: a.sat }] : []));
    const inscriptionIds = content.assets.flatMap((a) => (a.kind === 'inscription' ? [a.inscriptionId] : []));
    return cats.length + inscriptionIds.length === 0 ? 'clean' : { verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds, cats, catIds: cats.map((c) => c.catId) } };
  },
});
const deps = (assets: CatUtxoAsset[]): InscribeOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: reading(assets),
  getUtxos: async () => [funding],
  scan: scanOf(reading(assets)),
  transport: recordingInscribeTransport(),
  network: Network.Mainnet,
  // A separate payment address: a coin with named assets is spent after the notice.
  fundingTopology: 'derive',
});

function waitFor(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}
function waitMint(o: Cat21MintOrchestrator, pred: (s: MintSnapshot) => boolean): Promise<MintSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}
/** Scanned and priced: either refused with a request, or resolved to a coin. */
const decided = (x: InscribeSnapshot) => x.actionInputRefusal !== null || (x.resolvedFundingStatus !== null && x.resolvedFundingStatus !== 'scanning');
const settled = (o: InscribeMintOrchestrator) => waitFor(o, decided);
const file = (text: string) => ({ kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain' });

afterEach(() => { (findSignerOrThrow as unknown as jest.Mock).mockReset(); });

describe('InscribeMintOrchestrator: a funding coin whose sat already carries an inscription', () => {
  const SENTENCE = nb(`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(OTHER)}, and both go to the recipient (${FOREIGN}).`);

  it('single: the snapshot carries the request, mint asks no wallet without it, and the confirmation clears the refusal', async () => {
    const o = new InscribeMintOrchestrator(deps([inscriptionAt(0)]));
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the funding coin'), recipient: FOREIGN });
    o.setFeeRate(10);
    const refused = await settled(o);
    expect({
      role: refused.actionInputRefusal?.role, code: refused.actionInputRefusal?.code, status: refused.resolvedFundingStatus,
      given: refused.assetConsentGiven, statements: refused.assetConsentRequests.flatMap((r) => r.statements),
    }).toEqual({ role: 'funding', code: 'funding-sat-unconfirmed', status: null, given: false, statements: [SENTENCE] });
    await expect(o.mint()).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    expect(findSignerOrThrow).not.toHaveBeenCalled();

    // The coins and their rows stay, so the page can offer another coin.
    expect({ candidates: refused.fundingRecommendation.candidates.map((c) => c.txid), rows: refused.simulations.length > 0 }).toEqual({ candidates: [funding.txid], rows: true });

    const [request] = refused.assetConsentRequests;
    o.setAssetConsents([{ token: request.token }]);
    const ready = await waitFor(o, (x) => x.assetConsentGiven && decided(x));
    expect({ refusal: ready.actionInputRefusal, given: ready.assetConsentGiven, requests: ready.assetConsentRequests, status: ready.resolvedFundingStatus })
      .toEqual({ refusal: null, given: true, requests: [request], status: 'asset-notice' });
  });

  it('single: a cat on the first sat, inscribed to the wallet\'s ordinals address: information, no request, the CTA stays on', async () => {
    const cat0 = { kind: 'cat' as const, catId: parseCatId('d'.repeat(64)), number: 0, satpoint: `${FUNDING}:0`, sat: null };
    const o = new InscribeMintOrchestrator(deps([cat0]));
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the genesis cat'), recipient: ordTr.address! });
    o.setFeeRate(10);
    const s = await settled(o);
    expect({ refusal: s.actionInputRefusal, requests: s.assetConsentRequests, given: s.assetConsentGiven, status: s.resolvedFundingStatus, info: s.landingInfo }).toEqual({
      refusal: null, requests: [], given: true, status: 'asset-notice',
      info: ['The new inscription is inscribed on the sat of Cat #0. Cat #0\u00a0is not lost: it stays yours and now also carries the new inscription.'],
    });
  });

  it('single: a cat that stays yours is told while the inscription in the fee waits for its confirmation, also after a mint refused for it', async () => {
    const cat0 = { kind: 'cat' as const, catId: parseCatId('d'.repeat(64)), number: 0, satpoint: `${FUNDING}:0`, sat: null };
    const info = [nb('The new inscription is inscribed on the sat of Cat #0. Cat #0 is not lost: it stays yours and now also carries the new inscription.')];
    const o = new InscribeMintOrchestrator(deps([cat0, inscriptionAt(funding.value - 1)]));
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the genesis cat'), recipient: ordTr.address! });
    o.setFeeRate(10);
    const told = (s: InscribeSnapshot) => ({ given: s.assetConsentGiven, requests: s.assetConsentRequests.length, info: s.landingInfo, details: s.landingInfoDetails.map((d) => d.text) });
    const refused = await settled(o);
    expect(told(refused)).toEqual({ given: false, requests: 1, info, details: info });
    await expect(o.mint()).rejects.toBeInstanceOf(InscribeInputError);
    expect(told(o.getSnapshot())).toEqual({ given: false, requests: 1, info, details: info });
    o.setAssetConsents(refused.assetConsentRequests.map((r) => ({ token: r.token })));
    expect(told(await waitFor(o, (x) => x.assetConsentGiven && decided(x)))).toEqual({ given: true, requests: 1, info, details: info });
  });

  it('single: a hard refusal of the funding coin (an asset without a position) keeps the coins and their rows, the only way out being another coin', async () => {
    const o = new InscribeMintOrchestrator(deps([{ ...inscriptionAt(0), satpoint: null }]));
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the funding coin'), recipient: FOREIGN });
    o.setFeeRate(10);
    const s = await settled(o);
    expect({
      role: s.actionInputRefusal?.role, requests: s.assetConsentRequests, status: s.resolvedFundingStatus,
      candidates: s.fundingRecommendation.candidates.map((c) => c.txid), rows: s.simulations.map((r) => r.utxo.txid),
    }).toEqual({ role: 'funding', requests: [], status: null, candidates: [funding.txid], rows: [funding.txid] });
  });

  it('single: the inscription elsewhere on the coin, nothing to confirm', async () => {
    const o = new InscribeMintOrchestrator(deps([inscriptionAt(5_000)]));
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the funding coin'), recipient: FOREIGN });
    o.setFeeRate(10);
    const s = await settled(o);
    expect({ refusal: s.actionInputRefusal, requests: s.assetConsentRequests, status: s.resolvedFundingStatus })
      .toEqual({ refusal: null, requests: [], status: 'asset-notice' });
  });

  it('single with a sat inside the funding coin: the sat at that offset is the one read', async () => {
    const at = async (assets: CatUtxoAsset[]) => {
      const o = new InscribeMintOrchestrator(deps(assets));
      await o.setWallet(wallet);
      o.setContent({ source: file('onto a chosen sat of the funding coin'), recipient: FOREIGN, satTarget: { kind: 'in-funding', offset: 1_000 } });
      o.setSelectedUtxo(funding);
      o.setFeeRate(10);
      return settled(o);
    };
    const onIt = await at([inscriptionAt(1_000)]);
    expect({ role: onIt.actionInputRefusal?.role, statements: onIt.assetConsentRequests.flatMap((r) => r.statements) })
      .toEqual({ role: 'funding', statements: [SENTENCE] });
    const onFirst = await at([inscriptionAt(0)]);
    expect({ refusal: onFirst.actionInputRefusal, requests: onFirst.assetConsentRequests }).toEqual({ refusal: null, requests: [] });
  });

  it('batch: the first inscription goes onto the first sat of the funding coin and takes what sits there to its own destination', async () => {
    const o = new InscribeMintOrchestrator(deps([inscriptionAt(0)]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({ mode: 'separate-outputs', inscriptions: [
      { source: file('first'), destination: FOREIGN },
      { source: file('second'), destination: FOREIGN_2 },
    ] });
    const refused = await settled(o);
    const [request] = refused.assetConsentRequests;
    expect({ role: refused.actionInputRefusal?.role, destination: request?.reinscription?.destination?.address, statements: request?.statements })
      .toEqual({ role: 'funding', destination: FOREIGN, statements: [SENTENCE] });
    await expect(o.mint()).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    o.setAssetConsents([{ token: request.token }]);
    const ready = await waitFor(o, (x) => x.assetConsentGiven && decided(x));
    expect({ refusal: ready.actionInputRefusal, given: ready.assetConsentGiven }).toEqual({ refusal: null, given: true });
  });

  it('batch in satpoints mode: the inscriptions sit on their own coins, and what is on the funding coin\'s first sat goes to the miner: asked about', async () => {
    const satpointCoin = { txid: 'c'.repeat(64), vout: 0, value: 20_000, scriptPubKey: ordTr.script, tapInternalKey: schnorr.getPublicKey(ordKey) };
    const o = new InscribeMintOrchestrator(deps([inscriptionAt(0)]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({ mode: 'satpoints', inscriptions: [{ source: file('on its own sat'), satpoint: satpointCoin, destination: ordTr.address! }] });
    const s = await settled(o);
    expect({ code: s.actionInputRefusal?.code, statements: s.assetConsentRequests.map((r) => r.statements) }).toEqual({
      code: 'funding-assets-leave', statements: [[nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the miner as fee and is lost.`)]],
    });
  });
});

describe('Cat21MintOrchestrator: the new cat goes onto the funding coin\'s first sat', () => {
  const cat = { kind: 'cat' as const, catId: parseCatId('d'.repeat(64)), number: 42, satpoint: `${FUNDING}:0`, sat: null };
  const mintDecided = (x: MintSnapshot) => x.assetConsentRequests.length > 0 || (x.resolvedFundingStatus !== null && x.resolvedFundingStatus !== 'scanning');
  const orchestrator = (port: CatUtxoContentPort, onFunding?: UtxoClassification) => new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(),
    catUtxoContent: port,
    getUtxos: async () => [funding],
    scan: onFunding ? { classify: async (outpoint) => (outpoint === FUNDING ? onFunding : 'clean') } : scanOf(port),
    broadcast: async () => 'broadcast-txid',
    network: Network.Mainnet,
    fundingTopology: 'derive',
  });
  const signer = () => {
    const signSingleFundingInput = jest.fn(() => { throw new Error('signed'); });
    (findSignerOrThrow as unknown as jest.Mock).mockReturnValue({ providerId: KnownOrdinalWalletType.cat21wallet, signSingleFundingInput } as never);
    return signSingleFundingInput;
  };

  it('an inscription on the first sat: told as information, the CTA stays on, and mint asks the wallet once', async () => {
    const sign = signer();
    const o = orchestrator(reading([inscriptionAt(0)]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, mintDecided);
    expect({ given: s.assetConsentGiven, status: s.resolvedFundingStatus, requests: s.assetConsentRequests, info: s.landingInfo }).toEqual({
      given: true, status: 'asset-notice', requests: [],
      info: [`The new cat is minted on the sat of Inscription ${shortenIdentifier(OTHER)}. It is not lost: it stays yours and now also carries the new cat.`],
    });
    await expect(o.mint()).rejects.toThrow('signed');
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('an inscription on the first sat that stays yours: the resolved coin needs no funding notice, the recommendation is usable', async () => {
    signer();
    const o = orchestrator(reading([inscriptionAt(0)]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, mintDecided);
    expect({
      covered: s.resolvedFundingUtxo?.landingCovered, notice: fundingNoticeView(s.resolvedFundingUtxo, { status: 'asset-notice' }),
      usable: s.recommendedUsable, landing: s.fundingRecommendation.recommended?.landingRefusal,
    }).toEqual({ covered: { inscriptionIds: [OTHER], catIds: [], rareSats: [], runeNames: [] }, notice: null, usable: true, landing: null });
  });

  it('a cat on the first sat of the only coin: the coin says it is refused outright, the recommendation is not usable as the best fit', async () => {
    signer();
    const o = orchestrator(reading([cat]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, (x) => x.resolvedFundingStatus !== 'scanning');
    const r = s.fundingRecommendation.recommended?.landingRefusal;
    expect({ recommended: s.fundingRecommendation.recommended?.txid, kind: r?.kind, code: r?.code, usable: s.recommendedUsable })
      .toEqual({ recommended: funding.txid, kind: 'hard', code: 'funding-sat-unconfirmed', usable: false });
  });

  it('a cat on the first sat: refused, the CTA off, mint asks no wallet', async () => {
    const sign = signer();
    const o = orchestrator(reading([cat]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, (x) => x.resolvedFundingStatus !== 'scanning');
    expect({ given: s.assetConsentGiven, status: s.resolvedFundingStatus, requests: s.assetConsentRequests })
      .toEqual({ given: false, status: null, requests: [] });
    // Its own sentence, never the pricing failure; the coins stay to pick another.
    expect({
      refusal: s.actionInputRefusal && { role: s.actionInputRefusal.role, code: s.actionInputRefusal.code, userMessage: s.actionInputRefusal.userMessage },
      state: s.state, failureCode: s.failureCode, candidates: s.fundingRecommendation.candidates.map((c) => c.txid),
    }).toEqual({
      refusal: { role: 'funding', code: 'funding-sat-unconfirmed', userMessage: 'The coin paying for this mint carries Cat #42\u00a0on the sat the new cat goes onto, so it is not used.' },
      state: 'ready', failureCode: null, candidates: [funding.txid],
    });
    await expect(o.mint()).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    expect(sign).not.toHaveBeenCalled();
  });

  it('a coin the scan names but whose sat could not be read: its own refusal above the checkbox, no pricing failure', async () => {
    const o = orchestrator({ inspectCatUtxo: async () => { throw new Error('ord down'); } });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, (x) => x.actionInputRefusal !== null || x.state === 'error');
    expect({ code: s.actionInputRefusal?.code, state: s.state, requests: s.assetConsentRequests.length }).toEqual({ code: 'funding-sat-position-unknown', state: 'ready', requests: 1 });
  });

  it('a coin that could not be read: the refusal with its sentence above the checkbox, the coins kept, no pricing failure', async () => {
    // A scan that names no inscription or cat: nothing says what is on the coin.
    const runesOnly: UtxoClassification = { verdict: 'has-assets', assets: { ...NOTHING, runeNames: ['UNCOMMONGOODS'] } };
    const o = orchestrator({ inspectCatUtxo: async () => { throw new Error('ord down'); } }, runesOnly);
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const s = await waitMint(o, mintDecided);
    expect({
      userMessage: s.actionInputRefusal?.userMessage, given: s.assetConsentGiven, requests: s.assetConsentRequests.length,
      state: s.state, failureCode: s.failureCode, candidates: s.fundingRecommendation.candidates.length, rows: s.simulations.length,
    }).toEqual({
      userMessage: 'The coin paying for this mint could not be checked for what sits on the sat the new cat goes onto. Confirm it below to use this coin.',
      given: false, requests: 1, state: 'ready', failureCode: null, candidates: 1, rows: 1,
    });
  });

  it('mint reads the coin again: a cat now on that sat is refused before the wallet', async () => {
    const sign = signer();
    const now: { assets: CatUtxoAsset[] } = { assets: [inscriptionAt(0)] };
    const o = orchestrator({ inspectCatUtxo: async () => ({ indexed: true, assets: now.assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    await waitMint(o, mintDecided);
    now.assets = [inscriptionAt(0), cat];
    await expect(o.mint()).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('Cat21Service: the mint reads the funding coin\'s first sat before the wallet is asked', () => {
  const config: Cat21SdkConfig = { mempoolApiUrl: 'https://mempool.test', cat21ApiUrl: '', ordApiUrl: '', cat21OrdApiUrl: '', contentScan: { network: Network.Mainnet } };
  const pub = secp256k1.getPublicKey(new Uint8Array(32).fill(0x22), true);
  const payment = btc.p2wpkh(pub, btc.NETWORK).address!;
  const coin: TxnOutput = { txid: funding.txid, vout: 0, value: 50_000, status: { confirmed: true } };
  const cat = { kind: 'cat' as const, catId: parseCatId('d'.repeat(64)), number: 42, satpoint: `${FUNDING}:0`, sat: null };
  const signer = () => {
    const signSingleFundingInput = jest.fn(() => { throw new Error('signed'); });
    (findSignerOrThrow as unknown as jest.Mock).mockReturnValue({ providerId: KnownOrdinalWalletType.cat21wallet, signSingleFundingInput } as never);
    return signSingleFundingInput;
  };
  const mint = (service: Cat21Service, consents?: { token: string }[]) => firstValueFrom(service.createCat21Transaction(
    KnownOrdinalWalletType.cat21wallet, ordTr.address!, coin, payment, pub, 1_000n, undefined, consents,
  ));

  it('an inscription on it, minted to an address the service does not know as yours: refused with the request, the signer never asked; with the token the signer is asked', async () => {
    const sign = signer();
    const service = new Cat21Service(config, Network.Mainnet, { catUtxoContent: reading([inscriptionAt(0)]) });
    const err = await mint(service).then(() => null, (e: unknown) => e) as InscribeInputError;
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-sat-unconfirmed',
      statements: [nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the recipient (${ordTr.address!}), together with the new cat on its sat.`)],
    });
    expect(sign).not.toHaveBeenCalled();
    await expect(mint(service, [{ token: request.token }])).rejects.toThrow('signed');
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('a cat on it: refused outright, the signer never asked', async () => {
    const sign = signer();
    const service = new Cat21Service(config, Network.Mainnet, { catUtxoContent: reading([cat]) });
    await expect(mint(service)).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    expect(sign).not.toHaveBeenCalled();
  });

  it('a read that fails: refused as unchecked, the signer never asked', async () => {
    const sign = signer();
    const service = new Cat21Service(config, Network.Mainnet, { catUtxoContent: { inspectCatUtxo: async () => { throw new Error('ord down'); } } });
    await expect(mint(service)).rejects.toMatchObject({ code: 'funding-sat-unconfirmed' });
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('inscribeBatchAndBroadcast checks the funding coin\'s first sat before the wallet is asked', () => {
  const PRIV = new Uint8Array(32).fill(0xab);
  const payer = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, btc.NETWORK, true);
  const signer = () => {
    const signSingleFundingInput = jest.fn(() => { throw new Error('signed'); });
    (findSignerOrThrow as unknown as jest.Mock).mockReturnValue({ providerId: KnownOrdinalWalletType.cat21wallet, signSingleFundingInput } as never);
    return signSingleFundingInput;
  };
  const run = async (consents: { token: string }[]) => {
    const fundingLeaving = await readFundingLanding({ txid: funding.txid, vout: 0, bucket: 'assets' }, 0, 'inscribe', reading([inscriptionAt(0)]));
    return firstValueFrom(inscribeBatchAndBroadcast({
      ordinalsAddress: ordTr.address!,
      actionInputs: { leavings: fundingLeaving ? [fundingLeaving] : [], assetConsents: consents },
      mode: 'separate-outputs',
      inscriptions: [
        { body: new TextEncoder().encode('first'), contentType: 'text/plain', destination: FOREIGN },
        { body: new TextEncoder().encode('second'), contentType: 'text/plain', destination: FOREIGN_2 },
      ],
      walletType: KnownOrdinalWalletType.cat21wallet,
      paymentOutput: { ...funding, value: 100_000 },
      paymentPublicKey: secp256k1.getPublicKey(PRIV, true),
      paymentAddress: payer.address!,
      recipientAddress: FOREIGN,
      feeRatePerVbyte: 5,
      network: Network.Mainnet,
      transport: recordingInscribeTransport(),
    }));
  };

  it('refused with the reinscription to the first inscription\'s destination; with its token the wallet signs', async () => {
    const sign = signer();
    const err = await run([]).then(() => null, (e: unknown) => e) as InscribeInputError;
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, destination: request.reinscription?.destination?.address }).toEqual({ code: 'funding-sat-unconfirmed', destination: FOREIGN });
    expect(sign).not.toHaveBeenCalled();
    await expect(run([{ token: request.token }])).rejects.toThrow('signed');
    expect(sign).toHaveBeenCalledTimes(1);
  });
});

describe('inscribeChildAndBroadcast checks the funding coin\'s leavings before the wallet is asked', () => {
  it('without actionInputs nothing is signed', async () => {
    const parentKey = schnorr.utils.randomPrivateKey();
    const parent = btc.p2tr(schnorr.getPublicKey(parentKey), undefined, btc.NETWORK, true);
    const prompt = jest.fn();
    const args = {
      walletType: KnownOrdinalWalletType.xpub,
      paymentOutput: { ...funding, value: 100_000 },
      paymentPublicKey: hex.decode(PAYMENT_PUB),
      paymentAddress: PAYMENT_ADDR,
      recipientAddress: FOREIGN,
      body: new TextEncoder().encode('child'),
      contentType: 'text/plain',
      feeRatePerVbyte: 3,
      parentInscriptionId: normalizeInscriptionId(`${'e'.repeat(64)}i0`),
      parentUtxo: {
        utxo: { txid: 'e'.repeat(64), vout: 0, value: 546, scriptPubKey: parent.script, tapInternalKey: schnorr.getPublicKey(parentKey) },
        returnAddress: parent.address!,
      },
      network: Network.Mainnet,
      transport: recordingInscribeTransport(),
      promptForSignedPsbt: prompt,
    } as unknown as Parameters<typeof inscribeChildAndBroadcast>[0];
    await expect(firstValueFrom(inscribeChildAndBroadcast(args))).rejects.toMatchObject({ code: 'action-input-unchecked' });
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe('an asset exchanged for another at the same count after the confirmation: the old one no longer holds', () => {
  const insc = (n: number, offset: number): CatUtxoAsset =>
    ({ kind: 'inscription', inscriptionId: normalizeInscriptionId(`${n.toString(16).padStart(64, '0')}i0`), number: n, satpoint: `${FUNDING}:${offset}`, sat: null });
  /** Twelve inscriptions, the last one `last`; at the coin's end they go to the miner, on its first sat along with what is made. */
  const twelve = (last: number, offset: number) => [...Array.from({ length: 11 }, (_, i) => insc(i + 1, offset)), insc(last, offset)];
  const LAST_SAT = funding.value - 1;
  /** The scan names one of them, which stays on the coin; a coin with several named would not be picked by itself. */
  const namesTheFirst: ContentScanPort = {
    classify: async (outpoint) => (outpoint === FUNDING ? { verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: [normalizeInscriptionId(`${'1'.padStart(64, '0')}i0`)] } } : 'clean'),
  };
  const inscribeOnto = async (read: CatUtxoContentPort) => {
    const o = new InscribeMintOrchestrator({ ...deps([]), catUtxoContent: read, scan: namesTheFirst });
    await o.setWallet(wallet);
    o.setContent({ source: file('onto the funding coin'), recipient: FOREIGN });
    o.setFeeRate(10);
    return o;
  };

  it.each([['the funding coin\'s own assets, lost as fee', LAST_SAT], ['a reinscription', 0]])('inscribe, %s: refused as stale, no wallet asked', async (_name, offset) => {
    let content = twelve(12, offset);
    const o = await inscribeOnto({ inspectCatUtxo: async (outpoint) => reading(content).inspectCatUtxo(outpoint) });
    const refused = await settled(o);
    const [request] = refused.assetConsentRequests;
    expect(request.statementDetails[0].counts.map((c) => c.items.length)).toEqual([12]);
    o.setAssetConsents([{ token: request.token }]);
    await waitFor(o, (x) => x.assetConsentGiven && decided(x));

    content = twelve(99, offset);
    await expect(o.mint()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    expect(findSignerOrThrow).not.toHaveBeenCalled();
    const after = o.getSnapshot().assetConsentRequests[0];
    expect({ statements: after.statements, sameToken: after.token === request.token }).toEqual({ statements: request.statements, sameToken: false });
  });

  it('mint, the funding coin\'s own assets, lost as fee: refused as stale, no wallet asked', async () => {
    let content = twelve(12, LAST_SAT);
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(),
      catUtxoContent: { inspectCatUtxo: async (outpoint) => reading(content).inspectCatUtxo(outpoint) },
      getUtxos: async () => [funding],
      scan: namesTheFirst,
      broadcast: async () => 'broadcast-txid',
      network: Network.Mainnet,
      fundingTopology: 'derive',
    });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const [request] = (await waitMint(o, (s) => s.assetConsentRequests.length > 0)).assetConsentRequests;
    o.setAssetConsents([{ token: request.token }]);
    await waitMint(o, (s) => s.assetConsentRequests.length > 0 && s.assetConsentGiven);

    content = twelve(99, LAST_SAT);
    await expect(o.mint()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    expect(findSignerOrThrow).not.toHaveBeenCalled();
  });
});
