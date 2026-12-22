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
 *         all of them stay on the landing sat, until the person picks it.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';
import { expertRequiredListDetails, expertRequiredListLine } from '../cat21-fee/coin-card.js';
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
    return { indexed: true, assets, runeNames: [], runeBalances: null, spent: false };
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
