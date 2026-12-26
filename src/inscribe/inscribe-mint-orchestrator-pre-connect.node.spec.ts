/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator's no-wallet preview, its compression (the
 *         real brotli wasm), envelope synthesis and simulation;
 *         estimateInscribeBeforeConnect
 * Faked:  getUtxos and scan: the pre-connect wallet's own coin, clean, for the
 *         connected comparison
 * Proves: before a wallet is connected the snapshot carries the price of the
 *         held content or batch, equal to what the same orchestrator quotes
 *         once the pre-connect wallet itself connects; it is null with a
 *         wallet, comes back after a disconnect, and gives way to userMessage
 *         for content that cannot be built
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hex } from '@scure/base';

import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { estimateInscribeBeforeConnect } from './inscribe-pre-connect-estimate.js';
import {
  InscribeBatchContent,
  InscribeContent,
  InscribeMintOrchestrator,
  InscribeOrchestratorDeps,
  InscribeSnapshot,
  InscribeWalletContext,
} from './inscribe-mint-orchestrator.js';
import { unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const WASM = new Uint8Array(readFileSync(join(__dirname, '../../wasm/brotli_wasm_bg.wasm')));
const pre = preConnectWallet(Network.Mainnet);

/** The pre-connect wallet itself, connected: its rows price exactly what the estimate assumed. */
const preWallet: InscribeWalletContext = {
  type: KnownOrdinalWalletType.unisat,
  ordinalsAddress: pre.recipientAddress,
  paymentAddress: pre.paymentAddress,
  paymentPublicKey: hex.encode(pre.paymentPublicKey),
};

const deps = (): InscribeOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: unreadCatUtxoPort,
  getUtxos: async () => [pre.fundingUtxo],
  scan: { classify: async () => 'clean' },
  transport: recordingInscribeTransport(),
  network: Network.Mainnet,
  brotliWasm: WASM,
});

const HTML = new TextEncoder().encode('<p class="cat">meow</p>\n'.repeat(100));
const html: InscribeContent = { source: { kind: 'file', body: HTML, contentType: 'text/html' } };

function waitFor(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  if (pred(o.getSnapshot())) return Promise.resolve(o.getSnapshot());
  return new Promise((resolve) => {
    const unsub = o.subscribe((s) => {
      if (pred(s)) {
        unsub();
        resolve(s);
      }
    });
  });
}

/** The pre-connect price for `set` at 10 sat/vB, without a wallet. */
async function estimated(set: (o: InscribeMintOrchestrator) => void): Promise<InscribeSnapshot> {
  const o = new InscribeMintOrchestrator(deps());
  set(o);
  o.setFeeRate(10);
  return waitFor(o, (s) => s.previewUpToDate && (s.preConnectEstimate !== null || s.userMessage !== null));
}

/** What the same orchestrator quotes once the pre-connect wallet connects. */
async function connectedRequirement(set: (o: InscribeMintOrchestrator) => void): Promise<number | null> {
  const o = new InscribeMintOrchestrator(deps());
  await o.setWallet(preWallet);
  set(o);
  o.setFeeRate(10);
  const s = await waitFor(o, (x) => x.previewUpToDate && x.simulations.length > 0);
  return s.simulations[0].simulation?.fundingRequirementSats ?? null;
}

describe('InscribeMintOrchestrator: the price before a wallet connects', () => {
  it.each<[string, InscribeContent]>([
    ['a plain file', html],
    ['a compressed file', { ...html, compressBody: true }],
    ['a file with title, traits and metaprotocol', { ...html, title: 'Cube 21', traits: [['edges', 12n]], metaprotocol: 'cubes' }],
    ['a file with a tip and a postage of 1000', { ...html, tip: { address: pre.recipientAddress, value: 1_000 }, postageSats: 1_000 }],
  ])('%s: the price the connected rows show for the same wallet', async (_name, content) => {
    const before = await estimated((o) => o.setContent(content));
    const after = await connectedRequirement((o) => o.setContent(content));
    expect([before.preConnectEstimate?.isEstimate, before.preConnectEstimate?.totalSats, before.userMessage])
      .toEqual([true, after, null]);
  });

  it('a plain file is the price estimateInscribeBeforeConnect quotes for it', async () => {
    const s = await estimated((o) => o.setContent(html));
    const direct = estimateInscribeBeforeConnect({ feeRatePerVbyte: 10, body: HTML, contentType: 'text/html', network: Network.Mainnet });
    expect(s.preConnectEstimate?.totalSats).toBe(direct.totalSats);
  });

  it('compressing the body lowers the estimate by what the smaller reveal saves', async () => {
    const plain = await estimated((o) => o.setContent(html));
    const packed = await estimated((o) => o.setContent({ ...html, compressBody: true }));
    const fee = (x: InscribeSnapshot) => x.preConnectEstimate?.simulation.revealFeeSats ?? 0;
    expect(plain.preConnectEstimate!.totalSats - packed.preConnectEstimate!.totalSats).toBe(fee(plain) - fee(packed));
    expect(packed.compression?.contentEncoding).toBe('br');
  });

  it('a batch: the price the connected batch rows show', async () => {
    const entry = (text: string) => ({ source: { kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain' } });
    const batch: InscribeBatchContent = { mode: 'separate-outputs', inscriptions: [entry('a'), entry('b')], postageSats: 700 };
    const before = await estimated((o) => o.setBatch(batch));
    const after = await connectedRequirement((o) => o.setBatch(batch));
    expect([before.preConnectEstimate?.totalSats, before.preConnectEstimate?.simulation.commitOutputValueSats])
      .toEqual([after, 1_400 + before.preConnectEstimate!.simulation.revealFeeSats]);
  });

  it('a batch naming parents spends wallet coins and has no estimate', async () => {
    const o = new InscribeMintOrchestrator(deps());
    o.setBatch({ mode: 'separate-outputs', inscriptions: [{ source: html.source }], parentIds: ['a'.repeat(64) + 'i0'] });
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.previewUpToDate);
    expect([s.preConnectEstimate, s.userMessage]).toEqual([null, null]);
  });

  it('content that cannot be built shows why instead of a number', async () => {
    const s = await estimated((o) => o.setContent({ ...html, traits: [['edges', 12n], ['edges', 6n]] }));
    expect([s.preConnectEstimate, s.userMessage]).toEqual([
      null,
      'The trait "edges" is listed twice. ord keeps only one value per trait name, and refuses the whole properties field when a name repeats.',
    ]);
  });

  it('fixing that content brings the price back and clears the message', async () => {
    const o = new InscribeMintOrchestrator(deps());
    o.setContent({ ...html, traits: [['edges', 12n], ['edges', 6n]] });
    o.setFeeRate(10);
    await waitFor(o, (x) => x.userMessage !== null);
    o.setContent(html);
    const s = await waitFor(o, (x) => x.preConnectEstimate !== null);
    expect(s.userMessage).toBeNull();
  });

  it('without a fee rate there is no price', async () => {
    const o = new InscribeMintOrchestrator(deps());
    o.setContent(html);
    const s = await waitFor(o, (x) => x.previewUpToDate);
    expect(s.preConnectEstimate).toBeNull();
  });

  it('connecting clears the estimate, disconnecting brings it back', async () => {
    const o = new InscribeMintOrchestrator(deps());
    o.setContent(html);
    o.setFeeRate(10);
    const before = await waitFor(o, (x) => x.preConnectEstimate !== null);
    await o.setWallet(preWallet);
    const connected = await waitFor(o, (x) => x.previewUpToDate && x.simulations.length > 0);
    await o.setWallet(null);
    const after = await waitFor(o, (x) => x.previewUpToDate);
    expect([connected.preConnectEstimate, after.preConnectEstimate?.totalSats])
      .toEqual([null, before.preConnectEstimate!.totalSats]);
  });
});
