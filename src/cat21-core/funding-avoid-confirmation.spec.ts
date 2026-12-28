/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, recommendAvoidingConfirmation,
 *         readOncePerOutpoint, the mint and inscribe builds and checks
 * Faked:  the content scan and the coin read (ports)
 * Proves: a refusal of the funding coin comes back beside the priced coins
 *         (recommendation, candidates, fees, targets; no coin resolved), for
 *         a mint and an inscribe; the automatic pick never takes a coin that
 *         would need a checkbox or be refused while another coin needs
 *         nothing, only a deliberate pick does; with no such coin left the
 *         original recommendation stands with its request; each coin is read
 *         once per call, and a failed read counts as unchecked. A pick that no
 *         longer holds shows the coin that needs nothing and says the pick was
 *         dropped; executing with it signs and sends nothing.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from './cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from './ports.js';
import { executeMint, previewMint, type MintCoreParams } from './mint.core.js';
import { executeInscribe, previewInscribe, type InscribeCoreParams } from './inscribe.core.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import * as core from '../core.js';
import * as main from '../index.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintPayment = btc.p2wpkh(PUB, scure).address!;
const inscribePayment = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;

const X = 'a'.repeat(64);
const Y = 'b'.repeat(64);
const INSC_X = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const INSC_Y = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

/** X as a person picks it: with what its card showed, and as a card showed it while it was clean. */
const SHOWN_X = { txid: X, vout: 0, value: 60_000, bucket: 'assets' as const, assets: { ...NOTHING, inscriptionIds: [INSC_X] } };
const SHOWN_CLEAN_X = { txid: X, vout: 0, value: 60_000, bucket: 'clean' as const };

/** Two named-asset coins: X the better fit, Y larger. Each carries one inscription (where, the read says). */
const utxos = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }, { txid: Y, vout: 0, value: 90_000 }] };
const scan: ContentScanPort = {
  classify: async (o) => ({ verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: [o.startsWith(X) ? INSC_X : INSC_Y] } }),
};
const reading = (answers: Record<string, CatUtxoAsset[] | Error>): CatUtxoContentPort & { reads: string[] } => {
  const reads: string[] = [];
  return {
    reads,
    inspectCatUtxo: async (outpoint) => {
      reads.push(outpoint);
      const a = answers[outpoint];
      if (a instanceof Error) throw a;
      return { indexed: true, assets: a ?? [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false};
    },
  };
};
const inscription = (txid: string, id: typeof INSC_X, offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: id, number: 1, satpoint: `${txid}:0:${offset}`, sat: null });
const catAt0 = (txid: string): CatUtxoAsset => ({ kind: 'cat', catId: CAT, number: 9, satpoint: `${txid}:0:0`, sat: null });

const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: FOREIGN, feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});
const inscribeParams = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: inscribePayment, recipientAddress: FOREIGN,
  body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK,
  fundingTopology: 'separate-payment-address', ...over,
});
/** Y's inscription where it returns home as change: past a mint's 546-sat output and an inscribe's commit output. */
const yElsewhere = { [`${Y}:0`]: [inscription(Y, INSC_Y, 5_000)] };

describe('the automatic pick never takes a coin that would need a checkbox or be refused', () => {
  it.each([
    ['mint, a cat on X\'s first sat (refused outright)', () => previewMint(mintParams(), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt0(X)], ...yElsewhere }) })],
    ['mint, an inscription on X\'s first sat leaving for someone else (a checkbox)', () => previewMint(mintParams(), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [inscription(X, INSC_X, 0)], ...yElsewhere }) })],
    ['mint, X could not be read (unchecked)', () => previewMint(mintParams(), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: new Error('ord down'), ...yElsewhere }) })],
    ['inscribe, an inscription on X\'s first sat leaving for someone else', () => previewInscribe(inscribeParams(), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [inscription(X, INSC_X, 0)], ...yElsewhere }) })],
    ['inscribe, an asset on X without a position (refused outright)', () => previewInscribe(inscribeParams(), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [{ ...inscription(X, INSC_X, 0), satpoint: null }], ...yElsewhere }) })],
  ])('%s: Y is picked, X stays in the list', async (_name, run) => {
    const { simulation, refusal } = await run();
    expect({
      refusal, picked: simulation.fundingUtxo?.txid, recommended: simulation.recommendation.recommended?.txid,
      candidates: simulation.recommendation.candidates.map((c) => c.txid).sort(),
    }).toEqual({ refusal: null, picked: Y, recommended: Y, candidates: [X, Y] });
  });

  it('with X as the only fit after Y needs a checkbox too, the original pick stands with its request', async () => {
    const both = reading({ [`${X}:0`]: [inscription(X, INSC_X, 0)], [`${Y}:0`]: [inscription(Y, INSC_Y, 0)] });
    const { simulation, refusal } = await previewMint(mintParams(), { utxos, scan, catUtxoContent: both });
    expect({ code: refusal?.code, outpoint: (refusal?.details as { outpoint?: string } | undefined)?.outpoint, recommended: simulation.recommendation.recommended?.txid, requests: simulation.assetConsentRequests.length })
      .toEqual({ code: 'funding-sat-unconfirmed', outpoint: `${X}:0`, recommended: X, requests: 1 });
  });

  it('a deliberate pick of X stays X, with its refusal', async () => {
    const port = reading({ [`${X}:0`]: [catAt0(X)], ...yElsewhere });
    const { simulation, refusal } = await previewMint(mintParams({ selectedFundingUtxo: SHOWN_X }), { utxos, scan, catUtxoContent: port });
    expect({ code: refusal?.code, fundingUtxo: simulation.fundingUtxo, dropped: simulation.droppedSelection, candidates: simulation.recommendation.candidates.length })
      .toEqual({ code: 'funding-sat-unconfirmed', fundingUtxo: null, dropped: null, candidates: 2 });
  });

  // X was shown clean when it was picked; its scan now names an inscription.
  const dropped = { txid: X, vout: 0, reason: 'contents-changed' };
  it.each([
    ['mint', () => previewMint(mintParams({ selectedFundingUtxo: SHOWN_CLEAN_X }), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt0(X)], ...yElsewhere }) })],
    ['inscribe', () => previewInscribe(inscribeParams({ selectedFundingUtxo: SHOWN_CLEAN_X }), { utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [{ ...inscription(X, INSC_X, 0), satpoint: null }], ...yElsewhere }) })],
  ])('%s, a pick of X that no longer holds: the preview shows Y and says X was dropped, and why', async (_name, run) => {
    const { simulation, refusal } = await run();
    expect({ refusal, shown: simulation.fundingUtxo?.txid, dropped: simulation.droppedSelection }).toEqual({ refusal: null, shown: Y, dropped });
  });

  it('executing with that same pick stops with funding-selection-changed, nothing signed, nothing sent, for a mint and an inscribe', async () => {
    const calls: string[] = [];
    const transport = recordingInscribeTransport();
    const codeOf = (run: Promise<unknown>) => run.then(() => 'executed', (err: unknown) => (err as { code?: string }).code ?? String(err));
    const mint = await codeOf(executeMint(mintParams({ selectedFundingUtxo: SHOWN_CLEAN_X }), {
      utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt0(X)], ...yElsewhere }),
      sign: { sign: async () => { calls.push('mint signed'); return { hex: '00', weight: 600 }; } },
      broadcast: { broadcast: async () => { calls.push('mint sent'); return { txid: 't', channel: 'mempool' as const }; } },
    }, { assetSpend: 'after-notice' }));
    const inscribe = await codeOf(executeInscribe({ ...inscribeParams({ selectedFundingUtxo: SHOWN_CLEAN_X }), ordinalsAddress: FOREIGN }, {
      utxos, scan, catUtxoContent: reading({ [`${X}:0`]: [{ ...inscription(X, INSC_X, 0), satpoint: null }], ...yElsewhere }),
      transport, promptForSignedPsbt: async () => { calls.push('inscribe signed'); return 'signed'; },
    }, { assetSpend: 'after-notice' }));
    expect({ mint, inscribe, calls: [...calls, ...transport.calls] }).toEqual({ mint: 'funding-selection-changed', inscribe: 'funding-selection-changed', calls: [] });
  });

  it('each coin is read once per call, though X is checked for the pick and again for the preview', async () => {
    const port = reading({ [`${X}:0`]: [inscription(X, INSC_X, 0)], [`${Y}:0`]: [inscription(Y, INSC_Y, 0)] });
    await previewMint(mintParams(), { utxos, scan, catUtxoContent: port });
    expect([...port.reads].sort()).toEqual([`${X}:0`, `${Y}:0`]);
  });
});

describe('a refusal comes back beside the priced coins', () => {
  it('mint refused outright: recommendation, candidates, fees and targets stay, no coin resolved', async () => {
    const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
    const { simulation, refusal } = await previewMint(mintParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt0(X)] }) });
    expect({
      code: refusal?.code, fundingUtxo: simulation.fundingUtxo, candidates: simulation.recommendation.candidates.map((c) => c.txid),
      fees: simulation.candidateFees.length, targets: simulation.fundingRequirementSats > 0 && simulation.fundingPreferredSats > 0,
    }).toEqual({ code: 'funding-sat-unconfirmed', fundingUtxo: null, candidates: [X], fees: 1, targets: true });
  });

  it('inscribe refused outright: the same', async () => {
    const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
    const { simulation, refusal } = await previewInscribe(inscribeParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [{ ...inscription(X, INSC_X, 0), satpoint: null }] }) });
    expect({ code: refusal?.code, fundingUtxo: simulation.fundingUtxo, candidates: simulation.recommendation.candidates.map((c) => c.txid), fees: simulation.candidateFees.length })
      .toEqual({ code: 'funding-sat-unconfirmed', fundingUtxo: null, candidates: [X], fees: 1 });
  });
});

describe('previewMint and previewInscribe are public, on the main entry and on ordpool-sdk/core', () => {
  it.each([['main entry', main], ['core', core]] as const)('%s: both preview a refused coin with the coins kept', async (_name, entry) => {
    const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
    const mint = await entry.previewMint(mintParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [catAt0(X)] }) });
    const inscribe = await entry.previewInscribe(inscribeParams(), { utxos: lone, scan, catUtxoContent: reading({ [`${X}:0`]: [{ ...inscription(X, INSC_X, 0), satpoint: null }] }) });
    expect([mint, inscribe].map((r) => ({ code: r.refusal?.code, candidates: r.simulation.recommendation.candidates.length })))
      .toEqual([{ code: 'funding-sat-unconfirmed', candidates: 1 }, { code: 'funding-sat-unconfirmed', candidates: 1 }]);
  });
});
