/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, recommendAvoidingConfirmation, readFundingLanding
 * Faked:  the content scan and the coin read (ports); the read's `spent` is what
 *         inspectCatUtxoViaOrd answers when ord or electrs' outspend says the
 *         output is spent (OUTSPEND_ANSWERS, captured)
 * Proves: a funding coin already spent is never used: the automatic pick
 *         takes another coin, and a deliberate pick of it is refused with
 *         'outpoint-spent' and the approved sentence.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, OUTPOINT_SPENT_SENTENCES, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from './ports.js';
import { previewMint, type MintCoreParams } from './mint.core.js';
import { previewInscribe, type InscribeCoreParams } from './inscribe.core.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const payment = btc.p2wpkh(PUB, scure).address!;
const tr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;

const X = 'a'.repeat(64);
const Y = 'b'.repeat(64);
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

/** X the better fit, Y larger; both carry an inscription in their change. X is spent. */
const utxos = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }, { txid: Y, vout: 0, value: 90_000 }] };
const scan: ContentScanPort = { classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: [INSC] } }) };
const at = (txid: string, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${txid}:0:${offset}`, sat: null });
const reading: CatUtxoContentPort = {
  inspectCatUtxo: async (o) => (o.startsWith(X)
    ? { indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: true }
    : { indexed: true, assets: [at(Y, 50_000)], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }),
};

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: payment,
  recipientAddress: tr, ownAddresses: [tr], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});
const inscribeParams = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: tr, ownAddresses: [tr],
  body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK,
  fundingTopology: 'separate-payment-address', ...over,
});
const pickX = { txid: X, vout: 0, value: 60_000, bucket: 'assets' as const, assets: { ...NOTHING, inscriptionIds: [INSC] } };

describe('a funding coin already spent is never used', () => {
  it.each([
    ['mint', () => previewMint(mintParams(), { utxos, scan, catUtxoContent: reading })],
    ['inscribe', () => previewInscribe(inscribeParams(), { utxos, scan, catUtxoContent: reading })],
  ])('%s: the automatic pick takes the other coin', async (_name, run) => {
    const { simulation, refusal } = await run();
    expect({ refusal, picked: simulation.fundingUtxo?.txid }).toEqual({ refusal: null, picked: Y });
  });

  it.each([
    ['mint', () => previewMint(mintParams({ selectedFundingUtxo: pickX }), { utxos, scan, catUtxoContent: reading })],
    ['inscribe', () => previewInscribe(inscribeParams({ selectedFundingUtxo: pickX }), { utxos, scan, catUtxoContent: reading })],
  ])('%s: a deliberate pick of it is refused with its own code and sentence', async (_name, run) => {
    const { refusal } = await run();
    expect({ code: refusal?.code, userMessage: refusal?.userMessage }).toEqual({ code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.funding });
  });
});
