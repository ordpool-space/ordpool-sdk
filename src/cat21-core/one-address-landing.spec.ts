/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, recommendAvoidingConfirmation, the
 *         mint and inscribe builds and their landing checks
 * Faked:  the content scan and the coin read (ports)
 * Proves: on a one-address wallet a coin whose only assets sit on the landing
 *         sat and stay the wallet's own (output 0, its own address) is taken
 *         with the information line and the CTA enabled ('asset-notice');
 *         anything elsewhere on the coin, an asset leaving, or an unchecked
 *         coin keeps the block ('expert-required', no coin resolved). A coin
 *         with many assets keeps the block on every wallet layout, also when
 *         all of them stay on the landing sat, until the person picks it. While
 *         a coin still has to be picked, the notice says of its named assets
 *         what the build does with them, and claims nothing it did not follow.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';
import { expertRequiredListDetails, expertRequiredListLine, shortenIdentifier } from '../cat21-fee/coin-card.js';
import { fundingNoticeView } from '../cat21-fee/funding-notice-view.js';
import { expertRequiredCause } from '../cat21-fee/funding-safety.js';
import type { ContentScanPort, UtxoAssetDetail } from './ports.js';
import { previewMint, type MintCoreParams } from './mint.core.js';
import { previewInscribe, type InscribeCoreParams } from './inscribe.core.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintAddress = btc.p2wpkh(PUB, scure).address!;
const inscribeAddress = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;

const X = 'a'.repeat(64);
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const INSC_2 = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

/** One coin, the only one that covers; the scan names the inscriptions the read places. */
const utxos = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
const scanOf = (ids: string[]): ContentScanPort => ({ classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: ids } }) });
const at = (id: typeof INSC, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: id, number: 1, satpoint: `${X}:0:${offset}`, sat: null });
const reading = (assets: CatUtxoAsset[] | Error): CatUtxoContentPort => ({
  inspectCatUtxo: async () => {
    if (assets instanceof Error) throw assets;
    return { indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };
  },
});

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.unisat, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintAddress,
  recipientAddress: mintAddress, ownAddresses: [mintAddress], feeRatePerVbyte: 10, fundingTopology: 'one-address-for-everything', ...over,
});
const inscribeParams = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.unisat, paymentPublicKey: PUB, paymentAddress: inscribeAddress, recipientAddress: inscribeAddress,
  ownAddresses: [inscribeAddress], body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3,
  network: NETWORK, fundingTopology: 'one-address-for-everything', ...over,
});

const outcome = async (run: () => Promise<{ simulation: { status: string; fundingUtxo: { txid: string } | null; landingInfo: string[]; recommendation: { status: string } }; refusal: unknown }>) => {
  const { simulation, refusal } = await run();
  return {
    status: simulation.status,
    recommendation: simulation.recommendation.status,
    picked: simulation.fundingUtxo?.txid ?? null,
    info: simulation.landingInfo.length,
    refused: refusal !== null,
  };
};

describe('one address for everything: a coin whose assets all stay on the landing sat is taken with the information line', () => {
  it.each([
    ['mint', () => previewMint(mintParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading([at(INSC, 0)]) })],
    ['inscribe', () => previewInscribe(inscribeParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading([at(INSC, 0)]) })],
  ])('%s: the inscription on the landing sat stays the wallet\'s own, so the coin is used, CTA enabled', async (_name, run) => {
    expect(await outcome(run)).toEqual({ status: 'asset-notice', recommendation: 'asset-notice', picked: X, info: 1, refused: false });
  });

  it.each([
    ['mint, a second inscription elsewhere on the coin (home as change)', () => previewMint(mintParams(), { utxos, scan: scanOf([INSC, INSC_2]), catUtxoContent: reading([at(INSC, 0), at(INSC_2, 5_000)]) })],
    ['inscribe, a second inscription elsewhere on the coin', () => previewInscribe(inscribeParams(), { utxos, scan: scanOf([INSC, INSC_2]), catUtxoContent: reading([at(INSC, 0), at(INSC_2, 50_000)]) })],
    ['mint, the inscription on the landing sat goes to someone else', () => previewMint(mintParams({ recipientAddress: FOREIGN }), { utxos, scan: scanOf([INSC]), catUtxoContent: reading([at(INSC, 0)]) })],
    ['mint, the coin could not be read', () => previewMint(mintParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading(new Error('ord down')) })],
    ['inscribe, the coin could not be read', () => previewInscribe(inscribeParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading(new Error('ord down')) })],
  ])('%s: the block stays, no coin is resolved', async (_name, run) => {
    expect(await outcome(run)).toEqual({ status: 'expert-required', recommendation: 'expert-required', picked: null, info: 0, refused: false });
  });
});

describe('a coin with many assets is never picked on its own, also when every one of them stays on the landing sat', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => normalizeInscriptionId(`${'c'.repeat(64)}i${i}`));
  const detail = (n: number, over: Partial<UtxoAssetDetail> = {}): UtxoAssetDetail => ({ ...NOTHING, inscriptionIds: ids(n), ...over });
  const ports = (assets: UtxoAssetDetail) => ({
    utxos,
    scan: { classify: async () => ({ verdict: 'has-assets' as const, assets }) },
    catUtxoContent: reading(assets.inscriptionIds.map((id) => at(normalizeInscriptionId(id), 0))),
  });
  const pin = (assets: UtxoAssetDetail) => ({ txid: X, vout: 0, value: 60_000, bucket: 'assets' as const, assets });
  const separate = { fundingTopology: 'separate-payment-address' as const, ownAddresses: [mintAddress, inscribeAddress] };
  const FLOWS = [
    ['mint, one address', (assets: UtxoAssetDetail, picked: boolean) => previewMint(mintParams(picked ? { selectedFundingUtxo: pin(assets) } : {}), ports(assets))],
    ['mint, separate payment address', (assets: UtxoAssetDetail, picked: boolean) => previewMint(mintParams({ ...separate, recipientAddress: inscribeAddress, ...(picked ? { selectedFundingUtxo: pin(assets) } : {}) }), ports(assets))],
    ['inscribe, one address', (assets: UtxoAssetDetail, picked: boolean) => previewInscribe(inscribeParams(picked ? { selectedFundingUtxo: pin(assets) } : {}), ports(assets))],
    ['inscribe, separate payment address', (assets: UtxoAssetDetail, picked: boolean) => previewInscribe(inscribeParams({ ...separate, paymentAddress: mintAddress, walletType: KnownOrdinalWalletType.xpub, ...(picked ? { selectedFundingUtxo: pin(assets) } : {}) }), ports(assets))],
  ] as const;

  it.each(FLOWS)('%s: ten of a kind are taken with the information line', async (_name, run) => {
    expect(await outcome(() => run(detail(10), false))).toEqual({ status: 'asset-notice', recommendation: 'asset-notice', picked: X, info: 1, refused: false });
  });

  it.each(FLOWS)('%s: eleven of a kind wait for a pick, and the coin stays in the list to be picked', async (_name, run) => {
    const assets = detail(11);
    expect(await outcome(() => run(assets, false))).toEqual({ status: 'expert-required', recommendation: 'expert-required', picked: null, info: 0, refused: false });
    const { recommendation } = (await run(assets, false)).simulation;
    expect(expertRequiredCause(recommendation)).toBe('many-assets');
    expect(recommendation.candidates.map((c) => ({ txid: c.txid, refusal: c.landingRefusal ?? null }))).toEqual([{ txid: X, refusal: null }]);
  });

  it.each(FLOWS)('%s: once picked, the coin is spent with the information line and its full list, without a checkbox', async (_name, run) => {
    const assets = detail(11);
    const { simulation, refusal } = await run(assets, true);
    expect({ refusal, requests: simulation.assetConsentRequests, picked: simulation.fundingUtxo?.txid }).toEqual({ refusal: null, requests: [], picked: X });
    expect(simulation.landingInfoDetails.flatMap((d) => d.counts).map((c) => ({ label: c.label, ids: c.items.map((i) => i.id), complete: c.complete })))
      .toEqual([{ label: '11\u00a0inscriptions', ids: assets.inscriptionIds, complete: true }]);
  });

  it.each(FLOWS)('%s: more rare sats than the scan lists wait for a pick too', async (_name, run) => {
    expect(await outcome(() => run(detail(1, { moreRareSats: true }), false))).toEqual({ status: 'expert-required', recommendation: 'expert-required', picked: null, info: 0, refused: false });
  });
});

describe('the line above the coin list, from the real preview', () => {
  const unplaced = { ...at(INSC, 0), satpoint: null } as CatUtxoAsset;
  it.each([
    ['mint', (assets: CatUtxoAsset[]) => previewMint(mintParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading(assets) })],
    ['inscribe', (assets: CatUtxoAsset[]) => previewInscribe(inscribeParams(), { utxos, scan: scanOf([INSC]), catUtxoContent: reading(assets) })],
  ])('%s: "pick one" while a pick leads on; with the only coin refused outright, the reason instead', async (_name, run) => {
    // Elsewhere on the coin the inscription comes home as change: a pick spends it.
    const open = (await run([at(INSC, 5_000)])).simulation.recommendation;
    expect(expertRequiredListLine(open)).toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
    const refused = (await run([unplaced])).simulation.recommendation;
    const refusal = refused.recommended?.landingRefusal;
    expect(refusal?.kind).toBe('hard');
    expect(expertRequiredListDetails(refused)).toEqual({ text: `${refusal?.userMessage} Send plain bitcoin to your payment address.`, counts: refusal?.userMessageCounts });
  });
});

describe('the line above the coin list, for a page without a checkbox for "more than 1 000 rare sats"', () => {
  const Y = 'b'.repeat(64);
  const PICK = 'Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.';
  const RARE = 'some of which can leave your wallet with this transaction. Send plain bitcoin to your payment address.';
  const items = Array.from({ length: 1_000 }, (_, i) => ({ sat: String(450_000_000 + i), offset: 20_000 + i, block: 9, kind: 'uncommon' as const }));
  const rare: UtxoAssetDetail = { ...NOTHING, rareSats: items, moreRareSats: true };
  const inscribed: UtxoAssetDetail = { ...NOTHING, inscriptionIds: [INSC] };
  /** `coins`: what the scan names on each covering coin, X first; the inscription of a coin sits in its fee. */
  const ports = (coins: UtxoAssetDetail[], port?: CatUtxoContentPort) => ({
    utxos: { spendableUtxos: async () => coins.map((_, i) => ({ txid: [X, Y][i], vout: 0, value: 60_000 + i })) },
    scan: { classify: async (outpoint: string) => ({ verdict: 'has-assets' as const, assets: coins[outpoint.startsWith(X) ? 0 : 1] }) },
    catUtxoContent: port ?? { inspectCatUtxo: async (outpoint: string) => {
      const { inscriptionIds, rareSats, moreRareSats } = coins[outpoint.startsWith(X) ? 0 : 1];
      return { indexed: true, assets: inscriptionIds.map((id) => ({ ...at(normalizeInscriptionId(id), 59_990), satpoint: `${outpoint}:59990` })), runeNames: [], runeBalances: null, rareSats, moreRareSats, spent: false };
    } },
  });
  const FLOWS = [
    ['mint', 'mint', (p: ReturnType<typeof ports>) => previewMint(mintParams(), p)],
    ['inscribe', 'inscription', (p: ReturnType<typeof ports>) => previewInscribe(inscribeParams(), p)],
  ] as const;

  it.each(FLOWS)('%s: the only covering coin counts them: what it carries, never "pick one" and never "confirm"', async (_name, paying, run) => {
    const rec = (await run(ports([rare]))).simulation.recommendation;
    expect(rec.recommended?.landingRefusal?.kind).toBe('confirm');
    const line = expertRequiredListDetails(rec, { wholeListsOnly: true });
    expect(line?.text.replace(/\u00a0/g, ' ')).toBe(`The coin paying for this ${paying} carries more than 1 000 rare sats, ${RARE}`);
    expect(line?.counts.map((c) => ({ listed: c.items.length, complete: c.complete }))).toEqual([{ listed: 1_000, complete: false }]);
    expect(expertRequiredListLine(rec, { wholeListsOnly: true })).toBe(line?.text);
    // A page that offers the checkbox goes on as before.
    expect(expertRequiredListLine(rec)).toBe(PICK);
  });

  it.each(FLOWS)('%s: another covering coin can be confirmed: pick one', async (_name, _paying, run) => {
    const rec = (await run(ports([rare, inscribed]))).simulation.recommendation;
    expect(rec.candidates.map((c) => [c.landingRefusal?.kind, c.landingRefusal?.openCount !== undefined])).toEqual([['confirm', true], ['confirm', false]]);
    expect(expertRequiredListLine(rec, { wholeListsOnly: true })).toBe(PICK);
  });

  it.each(FLOWS)('%s: the coin could not be read: check again or pick it, as the page has a checkbox for that', async (_name, _paying, run) => {
    const rec = (await run(ports([{ ...NOTHING, incomplete: true }], reading(new Error('ord down'))))).simulation.recommendation;
    expect(rec.recommended?.landingRefusal).toMatchObject({ kind: 'confirm' });
    expect(rec.recommended?.landingRefusal).not.toHaveProperty('openCount');
    expect(expertRequiredListLine(rec, { wholeListsOnly: true })).toBe('What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.');
  });
});

describe('the notice about a coin still to be picked says what happens to its assets', () => {
  const STAY = 'They stay yours when you pay with this coin.';
  const LEAVE = 'When you pay with this coin, they leave your wallet and go to whoever this transaction pays or to the miners. You are asked to confirm that after you pick it.';
  const SOME = 'When you pay with this coin, some of them leave your wallet and go to whoever this transaction pays or to the miners. The others stay yours. You are asked to confirm the ones that leave after you pick it.';
  const NOT_FOLLOWED = 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';
  /** The last sat of the coin: the inputs' surplus, so it is paid as fee. */
  const IN_FEE = 59_999;
  const many = (n: number, tx = 'c') => Array.from({ length: n }, (_, i) => normalizeInscriptionId(`${tx.repeat(64)}i${i}`));
  type Read = { assets?: CatUtxoAsset[]; runeNames?: string[] };
  const ports = (scanned: Partial<UtxoAssetDetail>, read: Read | Error) => ({
    utxos,
    scan: { classify: async () => ({ verdict: 'has-assets' as const, assets: { ...NOTHING, ...scanned } }) },
    catUtxoContent: { inspectCatUtxo: async () => {
      if (read instanceof Error) throw read;
      return { indexed: true as const, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, ...read };
    } },
  });
  const FLOWS = [
    ['mint', (p: ReturnType<typeof ports>, recipient?: string) => previewMint(mintParams(recipient ? { recipientAddress: recipient } : {}), p)],
    ['inscribe', (p: ReturnType<typeof ports>, recipient?: string) => previewInscribe(inscribeParams(recipient ? { recipientAddress: recipient } : {}), p)],
  ] as const;
  const noticeOf = async (preview: Promise<{ simulation: { recommendation: Awaited<ReturnType<typeof previewMint>>['simulation']['recommendation'] } }>) => {
    const { recommendation } = (await preview).simulation;
    expect(recommendation.status).toBe('expert-required');
    const view = fundingNoticeView(recommendation.recommended, { status: recommendation.status });
    return { heading: view?.heading, sentence: view?.sentence, lines: view?.assetLines.map((l) => l.text.replace(/\u00a0/g, ' ')) };
  };
  const heading = 'Choose a coin for this payment';

  describe.each(FLOWS)('%s', (_name, run) => {
    it('eleven on the landing sat: all listed, all stay', async () => {
      const ids = many(11);
      const p = ports({ inscriptionIds: ids }, { assets: ids.map((id) => at(id, 0)) });
      expect(await noticeOf(run(p))).toEqual({ heading, sentence: STAY, lines: ['11 inscriptions'] });
    });

    it('twelve on the landing sat and eleven in the fee: all listed, some leave', async () => {
      const [home, lost] = [many(12), many(11, 'd')];
      const p = ports({ inscriptionIds: [...home, ...lost] }, { assets: [...home.map((id) => at(id, 0)), ...lost.map((id) => at(id, IN_FEE))] });
      expect(await noticeOf(run(p))).toEqual({ heading, sentence: SOME, lines: ['23 inscriptions'] });
    });

    it('one that comes back as change stays; one that goes to somebody else or into the fee leaves', async () => {
      const of = (offset: number, recipient?: string) => noticeOf(run(ports({ inscriptionIds: [INSC] }, { assets: [at(INSC, offset)] }), recipient));
      expect(await of(50_000)).toEqual({ heading, sentence: STAY, lines: [`Inscription ${shortenIdentifier(INSC)}`] });
      expect(await of(IN_FEE)).toEqual({ heading, sentence: LEAVE, lines: [`Inscription ${shortenIdentifier(INSC)}`] });
      expect(await of(0, FOREIGN)).toEqual({ heading, sentence: LEAVE, lines: [`Inscription ${shortenIdentifier(INSC)}`] });
    });

    it('cats, runes and rare sats are followed too, each by its own kind', async () => {
      const catId = parseCatId('e'.repeat(64));
      const cat: CatUtxoAsset = { kind: 'cat', catId, number: 9, satpoint: `${X}:0:${IN_FEE}`, sat: null };
      const rareSat = { sat: '5000000000', offset: 50_000, block: 1, kind: 'uncommon' as const };
      const scanned = { catIds: [catId], cats: [{ catId, number: 9, sat: null }], runeNames: ['UNCOMMON•GOODS'], rareSats: [rareSat] };
      const all = ports(scanned, { assets: [cat], runeNames: ['UNCOMMON•GOODS'] });
      expect((await noticeOf(run(all))).sentence).toBe(SOME);
      const withoutCat = ports({ ...scanned, catIds: [], cats: [] }, { runeNames: ['UNCOMMON•GOODS'] });
      expect((await noticeOf(run(withoutCat))).sentence).toBe(STAY);
    });

    it('rare sats beyond the list may leave, so nothing is claimed about them', async () => {
      expect((await noticeOf(run(ports({ inscriptionIds: [INSC], moreRareSats: true }, { assets: [at(INSC, 0)] })))).sentence).toBe(NOT_FOLLOWED);
    });

    it('an asset the read does not know, and a coin that could not be read: nothing is claimed', async () => {
      expect((await noticeOf(run(ports({ inscriptionIds: [INSC, INSC_2] }, { assets: [at(INSC, 0)] })))).sentence).toBe(NOT_FOLLOWED);
      expect((await noticeOf(run(ports({ inscriptionIds: [INSC] }, new Error('ord down'))))).sentence).toBe(NOT_FOLLOWED);
    });
  });

  it('a rune or a rare sat that was not followed: nothing is claimed for the others either', () => {
    const none = { inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] };
    const sentence = (over: Partial<UtxoAssetDetail>) => fundingNoticeView(
      { bucket: 'assets', assets: { ...NOTHING, inscriptionIds: [INSC], ...over }, landingFates: { stays: { ...none, inscriptionIds: [INSC] }, leaves: none } },
      { status: 'expert-required' },
    )?.sentence;
    const rareSat = { sat: '5000000000', offset: 0, block: 1, kind: 'uncommon' as const };
    expect(sentence({})).toBe(STAY);
    expect([sentence({ runeNames: ['UNCOMMON•GOODS'] }), sentence({ rareSats: [rareSat] }), sentence({ rareSat: { sat: '5000000000', block: 1, rarity: 'uncommon' } })]).toEqual([NOT_FOLLOWED, NOT_FOLLOWED, NOT_FOLLOWED]);
  });

  it('the coin being spent keeps its own sentence', () => {
    const none = { inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] };
    const pick = { bucket: 'assets' as const, assets: { ...NOTHING, inscriptionIds: [INSC] }, landingFates: { stays: { ...none, inscriptionIds: [INSC] }, leaves: none } };
    expect(fundingNoticeView(pick, { status: 'asset-notice' })?.sentence).toBe(NOT_FOLLOWED);
  });
});
