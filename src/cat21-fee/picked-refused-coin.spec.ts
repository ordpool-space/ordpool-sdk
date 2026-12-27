/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator, previewMint, previewInscribe, recommendAvoidingConfirmation, the landing
 *         check, coinCardView
 * Faked:  the content scan and the coin read (ports), the broadcast transport
 * Proves: a coin refused outright keeps its refusal and its card carries no "Best fit", before and after the
 *         person picks it: a mint, an inscribe, and the orchestrator's single inscription and batch
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId } from '../cat21-core/cat-utxo-content.js';
import type { UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewInscribe } from '../cat21-core/inscribe.core.js';
import { previewMint } from '../cat21-core/mint.core.js';
import { coinCardView } from './coin-card.js';
import { InscribeMintOrchestrator, type InscribeSnapshot } from '../inscribe/inscribe-mint-orchestrator.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const scure = toScureNetwork(Network.Mainnet);
const PUB = secp256k1.getPublicKey(new Uint8Array(32).fill(0xab), true);
const PAYMENT = btc.p2wpkh(PUB, scure).address!;
const ORDINALS = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;
const X = 'a'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const ASSETS: UtxoAssetDetail = { inscriptionIds: [INSC], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

const COIN = { txid: X, vout: 0, value: 200_000 };
const PICK = { ...COIN, bucket: 'assets' as const, assets: ASSETS };
const scan = { classify: async () => ({ verdict: 'has-assets' as const, assets: ASSETS }) };
/** An asset without a position: refused outright. */
const catUtxoContent = { inspectCatUtxo: async () => ({ indexed: true, assets: [{ kind: 'inscription' as const, inscriptionId: INSC, number: 1, satpoint: null, sat: null }], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }) };
/** The badge of the coin's card, as a page renders it from the recommendation. */
const badge = (recommendation: Parameters<typeof coinCardView>[1]['recommendation'], picked: boolean) =>
  coinCardView(PICK as never, { recommendation, pickedOutpoint: picked ? `${X}:0` : null, feeRate: 10, fiat: null } as never).badge;

async function snapshots(batch: boolean) {
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    getUtxos: async () => [{ txid: X, vout: 0, value: 200_000, status: { confirmed: true } }],
    scan,
    catUtxoContent,
    transport: recordingInscribeTransport(), network: Network.Mainnet, fundingTopology: 'derive',
  });
  /** The snapshot once the preview answers for the inputs set, with the coin picked or not. */
  const settled = async (picked: boolean) => {
    const s = await new Promise<InscribeSnapshot>((resolve) => {
      const unsub = o.subscribe((next) => {
        if (!next.previewUpToDate || next.fundingRecommendation.recommended === null || (next.selectedUtxo !== null) !== picked) return;
        queueMicrotask(() => unsub());
        resolve(next);
      });
    });
    return { status: s.fundingRecommendation.status, code: s.actionInputRefusal?.code, kind: s.fundingRecommendation.recommended?.landingRefusal?.kind, usable: s.recommendedUsable, badge: badge(s.fundingRecommendation as never, picked) };
  };
  await o.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS, paymentAddress: PAYMENT, paymentPublicKey: hex.encode(PUB) });
  const source = { kind: 'file' as const, body: new TextEncoder().encode('x'), contentType: 'text/plain' };
  if (batch) o.setBatch({ mode: 'separate-outputs', inscriptions: [{ source }] });
  else o.setContent({ source, recipient: ORDINALS });
  o.setFeeRate(10);
  const before = await settled(false);
  o.setSelectedUtxo(PICK as never);
  return { before, after: await settled(true) };
}

describe('a picked coin that is refused outright', () => {
  it.each([['a single inscription', false], ['a batch', true]])('%s: stays refused and not usable after the pick', async (_name, batch) => {
    const { before, after } = await snapshots(batch);
    expect({ before, after }).toEqual({ before, after: before });
    expect(after).toMatchObject({ status: 'asset-notice', kind: 'hard', usable: false, badge: null });
  });

  it('on a one-address wallet (expert-required) the card has no "Best fit, not picked" for it either; one that only needs a checkbox keeps it', () => {
    const rec = (kind: 'hard' | 'confirm') => ({ status: 'expert-required', recommended: { ...PICK, landingRefusal: { code: 'funding-sat-unconfirmed', userMessage: 'x', kind } }, candidates: [] }) as never;
    expect([badge(rec('hard'), false), badge(rec('confirm'), false)]).toEqual([null, 'Best fit, not picked']);
  });

  const common = { walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress: PAYMENT, recipientAddress: ORDINALS, ownAddresses: [ORDINALS], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address' as const };
  const ports = { utxos: { spendableUtxos: async () => [COIN] }, scan, catUtxoContent };
  it.each([
    ['previewMint', (selectedFundingUtxo?: typeof PICK) => previewMint({ ...common, selectedFundingUtxo }, ports)],
    ['previewInscribe', (selectedFundingUtxo?: typeof PICK) => previewInscribe({ ...common, body: new TextEncoder().encode('x'), contentType: 'text/plain', selectedFundingUtxo }, ports)],
  ])('%s: the same answer without a pick and with it', async (_name, preview) => {
    const of = async (pick?: typeof PICK) => {
      const { simulation: s, refusal } = await preview(pick);
      return { status: s.recommendation.status, refused: refusal !== null, kind: s.recommendation.recommended?.landingRefusal?.kind, usable: s.recommendedUsable, badge: badge(s.recommendation as never, pick !== undefined) };
    };
    const refused = { status: 'asset-notice', refused: true, kind: 'hard', usable: false, badge: null };
    expect({ before: await of(), after: await of(PICK) }).toEqual({ before: refused, after: refused });
  });
});
