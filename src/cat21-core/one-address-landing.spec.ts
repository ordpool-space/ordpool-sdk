/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, recommendAvoidingConfirmation, the
 *         mint and inscribe builds and their landing checks
 * Faked:  the content scan and the coin read (ports)
 * Proves: on a one-address wallet a coin whose only assets sit on the landing
 *         sat and stay the wallet's own (output 0, its own address) is taken
 *         with the information line and the CTA enabled ('asset-notice');
 *         anything elsewhere on the coin, an asset leaving, or an unchecked
 *         coin keeps the block ('expert-required', no coin resolved).
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';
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
