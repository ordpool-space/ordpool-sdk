/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, Cat21MintOrchestrator, assertInscribeConsented, the statements and tokens
 * Faked:  the content scan and the coin read (ports)
 * Proves: a confirmation given for a request that has since changed is refused as 'asset-consent-stale',
 *         with a sentence that names no cause, the current requests attached; a request never confirmed
 *         keeps its own code; a mint carries at most one request, whatever sits on its funding coin.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { previewInscribe } from '../cat21-core/inscribe.core.js';
import type { InscribeInputError } from './inscribe-errors.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintPayment = btc.p2wpkh(PUB, scure).address!;
const tr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const ORDINALS = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;
const X = 'a'.repeat(64);
const A = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const B = normalizeInscriptionId(`${'e'.repeat(64)}i0`);
const CAT = parseCatId('f'.repeat(64));
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
const scanNaming = (detail: Partial<UtxoAssetDetail>): ContentScanPort => ({ classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, ...detail } }) });
const reading = (assets: CatUtxoAsset[]): CatUtxoContentPort => ({ inspectCatUtxo: async () => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) });
const insc = (id: typeof A, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: id, number: 1, satpoint: `${X}:0:${offset}`, sat: null });
const cat = (offset: number): CatUtxoAsset => ({ kind: 'cat', catId: CAT, number: 9, satpoint: `${X}:0:${offset}`, sat: null });

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: FOREIGN, ownAddresses: [], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});

describe('a confirmation for a request that has since changed', () => {
  it('mint: what sits on the first sat changed after the confirmation; refused as stale, no cause named, the new request attached', async () => {
    const before = await previewMint(mintParams(), { utxos: lone, scan: scanNaming({ inscriptionIds: [A] }), catUtxoContent: reading([insc(A, 0)]) });
    const token = before.simulation.assetConsentRequests[0].token;
    const after = await previewMint(mintParams({ assetConsents: [{ token }] }), { utxos: lone, scan: scanNaming({ inscriptionIds: [B] }), catUtxoContent: reading([insc(B, 0)]) });
    expect({
      code: after.refusal?.code,
      userMessage: after.refusal?.userMessage,
      requests: after.simulation.assetConsentRequests.map((r) => r.token !== token),
    }).toEqual({
      code: 'asset-consent-stale',
      userMessage: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.',
      requests: [true],
    });
  });

  it('inscribe: the same', async () => {
    const params = {
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: FOREIGN, ownAddresses: [],
      body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK, fundingTopology: 'separate-payment-address' as const,
    };
    const before = await previewInscribe(params, { utxos: lone, scan: scanNaming({ inscriptionIds: [A] }), catUtxoContent: reading([insc(A, 0)]) });
    const token = before.simulation.assetConsentRequests[0].token;
    const after = await previewInscribe({ ...params, assetConsents: [{ token }] }, { utxos: lone, scan: scanNaming({ inscriptionIds: [B] }), catUtxoContent: reading([insc(B, 0)]) });
    expect(after.refusal?.code).toBe('asset-consent-stale');
  });

  it('inscribe: it carries the code the request has without the confirmation, on the landing sat and in the fee', async () => {
    const params = {
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: FOREIGN, ownAddresses: [],
      body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK, fundingTopology: 'separate-payment-address' as const,
    };
    const refusalOf = async (offset: number, token?: string) => (await previewInscribe({ ...params, ...(token ? { assetConsents: [{ token }] } : {}) },
      { utxos: lone, scan: scanNaming({ inscriptionIds: [B] }), catUtxoContent: reading([insc(B, offset)]) })).refusal as InscribeInputError | null;
    const codes = await Promise.all([0, 59_999].map(async (offset) => {
      const [fresh, stale] = [await refusalOf(offset), await refusalOf(offset, 'of an earlier request')];
      return [fresh?.code, stale?.code, stale?.details.refusedCode];
    }));
    expect(codes).toEqual([
      ['funding-sat-unconfirmed', 'asset-consent-stale', 'funding-sat-unconfirmed'],
      ['funding-assets-leave', 'asset-consent-stale', 'funding-assets-leave'],
    ]);
  });

  it('a request never confirmed keeps its own code', async () => {
    const r = await previewMint(mintParams(), { utxos: lone, scan: scanNaming({ inscriptionIds: [A] }), catUtxoContent: reading([insc(A, 0)]) });
    expect(r.refusal?.code).toBe('funding-sat-unconfirmed');
  });
});

describe('a mint carries at most one request', () => {
  const cases: Array<[string, CatUtxoAsset[], Partial<UtxoAssetDetail>, Partial<MintCoreParams>]> = [
    ['an inscription on the first sat, to someone else', [insc(A, 0)], { inscriptionIds: [A] }, {}],
    ['an inscription on the first sat, home', [insc(A, 0)], { inscriptionIds: [A] }, { recipientAddress: ORDINALS, ownAddresses: [ORDINALS] }],
    ['two inscriptions on the first sat and one elsewhere, to someone else', [insc(A, 0), insc(B, 0), insc(A, 9_000)], { inscriptionIds: [A, B] }, {}],
    ['a cat elsewhere and an inscription on the first sat', [cat(9_000), insc(A, 0)], { inscriptionIds: [A], catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] }, {}],
    ['assets elsewhere only', [insc(A, 9_000), cat(20_000)], { inscriptionIds: [A], catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }] }, {}],
  ];
  it.each(cases)('%s', async (_name, assets, scanned, over) => {
    const r = await previewMint(mintParams(over), { utxos: lone, scan: scanNaming(scanned), catUtxoContent: reading(assets) });
    expect(r.simulation.assetConsentRequests.length).toBeLessThanOrEqual(1);
  });

  it('a coin that could not be read, with the scan naming it: one request', async () => {
    const r = await previewMint(mintParams(), { utxos: lone, scan: scanNaming({ inscriptionIds: [A, B] }), catUtxoContent: { inspectCatUtxo: async () => { throw new Error('read failed'); } } });
    expect(r.simulation.assetConsentRequests.length).toBe(1);
  });
});
