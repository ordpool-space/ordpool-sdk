import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1';
import { defer, firstValueFrom, of, throwError } from 'rxjs';

// Restores the inscribe success/error coverage. The inscribe happy path runs
// through inscribeAndBroadcast (build commit+reveal, wallet-sign commit, sign
// reveal, broadcast both) — mock that so the orchestrator's minting->success/
// error state machine is unit-covered; the real signing chain is the
// inscribe-ord-parity + wallet-matrix e2e.
const mockInscribeAndBroadcast = jest.fn();
const mockInscribeBatchAndBroadcast = jest.fn();
jest.mock('./inscribe-orchestrator', () => ({
  inscribeAndBroadcast: mockInscribeAndBroadcast,
  inscribeBatchAndBroadcast: mockInscribeBatchAndBroadcast,
}));

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import {
  InscribeContent,
  InscribeMintOrchestrator,
  InscribeOrchestratorDeps,
  InscribeSnapshot,
  InscribeWalletContext,
} from './inscribe-mint-orchestrator.js';
import { scanWithParents } from '../testing/parent-scan.js';
import { nothingOnCoinPort, unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;

const wallet: InscribeWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const content: InscribeContent = {
  source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' },
};
const coin = (value: number): TxnOutput => ({ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value });

const deps = (over: Partial<InscribeOrchestratorDeps> = {}): InscribeOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: unreadCatUtxoPort,
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  transport: recordingInscribeTransport(),
  network: Network.Mainnet,
  ...over,
});

// Opaque to the orchestrator (it just stores it on success); shape-plausible.
const result = {
  commitTxId: 'commit-tx',
  revealTxId: 'reveal-tx',
  commitAddress: 'bc1pexamplecommitaddress',
  ephemeral: { privKey: new Uint8Array(32), pubKeyXonly: new Uint8Array(32) },
  fees: { commitFeeSats: 300, revealFeeSats: 200, totalFeeSats: 500 },
} as any;

function waitFor(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: InscribeMintOrchestrator): Promise<void> {
  await o.setWallet(wallet);
  o.setContent(content);
  o.setFeeRate(10);
  await waitFor(o, (s) => s.fundingRecommendation.status === 'auto');
}

describe('InscribeMintOrchestrator — sign + broadcast (inscribeAndBroadcast mocked)', () => {
  beforeEach(() => mockInscribeAndBroadcast.mockReset());

  it('mint() success: minting -> success, stores the result', async () => {
    mockInscribeAndBroadcast.mockReturnValue(of(result));
    const o = new InscribeMintOrchestrator(deps());
    await ready(o);
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.state));
    const out = await o.mint();
    expect(out).toBe(result);
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successResult).toBe(result);
    expect(seen).toContain('minting');
    // The orchestrator fed inscribeAndBroadcast the auto-picked coin + content.
    const arg = mockInscribeAndBroadcast.mock.calls[0][0] as { recipientAddress: string; body: Uint8Array };
    expect(arg.recipientAddress).toBe(ORDINALS_ADDR);
    expect(arg.body).toEqual((content.source as { body: Uint8Array }).body);
  });

  it('mint() hands every new option to the builder', async () => {
    mockInscribeAndBroadcast.mockReturnValue(of(result));
    const o = new InscribeMintOrchestrator(deps());
    await o.setWallet(wallet);
    const rich: InscribeContent = {
      ...content,
      title: 'My Piece',
      traits: [['rank', 3]],
      gallery: [`${'ab'.repeat(32)}i0`],
      postageSats: 10_000,
      commitFeeRatePerVbyte: 2,
    };
    o.setContent(rich);
    o.setFeeRate(10);
    await waitFor(o, (s) => s.fundingRecommendation.status === 'auto');
    await o.mint();
    const arg = mockInscribeAndBroadcast.mock.calls[0][0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      title: 'My Piece',
      traits: [['rank', 3]],
      gallery: [`${'ab'.repeat(32)}i0`],
      postageSats: 10_000,
      commitFeeRatePerVbyte: 2,
      feeRatePerVbyte: 10,
    });
  });

  it('a failure no rule names has the code unknown and its sentence, and keeps the raw text for the log', async () => {
    mockInscribeAndBroadcast.mockReturnValue(throwError(() => new Error('reveal broadcast failed')));
    const o = new InscribeMintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toThrow('reveal broadcast failed');
    const s = o.getSnapshot();
    expect({ errorMessage: s.errorMessage, userMessage: s.userMessage, failureCode: s.failureCode })
      .toEqual({ errorMessage: 'reveal broadcast failed', userMessage: 'Something went wrong. Check your wallet activity before you try again.', failureCode: 'unknown' });
  });

  it('mint() failure: inscribeAndBroadcast rejects -> state error', async () => {
    mockInscribeAndBroadcast.mockReturnValue(throwError(() => new Error('reveal broadcast failed')));
    const o = new InscribeMintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toThrow('reveal broadcast failed');
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().errorMessage).toBe('reveal broadcast failed');
  });
});

describe('InscribeMintOrchestrator — a batch with parents announces both signatures', () => {
  beforeEach(() => mockInscribeBatchAndBroadcast.mockReset());

  it('says "commit" first, then the reveal\'s parent inputs once the commit is signed', async () => {
    const parentKey = new Uint8Array(32).fill(0xef);
    const p2tr = btc.p2tr(schnorr.getPublicKey(parentKey), undefined, btc.NETWORK, true);
    // The real flow calls beforeNextRequest between the two requests; mimic that.
    mockInscribeBatchAndBroadcast.mockImplementation((args: {
      beforeNextRequest?: () => void;
    }) => defer(async () => {
      args.beforeNextRequest?.();
      return result;
    }));

    const o = new InscribeMintOrchestrator(deps({ catUtxoContent: nothingOnCoinPort, scan: scanWithParents([{ id: `${'ab'.repeat(32)}i0`, utxo: { txid: 'ab'.repeat(32), vout: 0 } }]) }));
    await o.setWallet(wallet);
    o.setBatch({
      mode: 'separate-outputs',
      inscriptions: [{ source: { kind: 'file', body: new TextEncoder().encode('child'), contentType: 'text/plain' } }],
      parents: [{
        id: `${'ab'.repeat(32)}i0`,
        utxo: { txid: 'ab'.repeat(32), vout: 0, value: 10_000, scriptPubKey: p2tr.script, tapInternalKey: schnorr.getPublicKey(parentKey) },
        returnAddress: p2tr.address!,
      }],
    });
    o.setFeeRate(10);
    await waitFor(o, (s) => s.fundingRecommendation.status === 'auto');

    const steps: string[] = [];
    o.subscribe((s) => { if (s.signing) steps.push(`${s.signing.step}/${s.signing.of} ${s.signing.what}`); });
    await o.mint();
    expect(steps).toEqual(['1/2 commit', '2/2 parent-inputs']);
    expect(o.getSnapshot().signing).toBeNull();
    expect(o.getSnapshot().state).toBe('success');
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('mint() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockInscribeAndBroadcast.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new InscribeMintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });
});

// Many small files stay far under the 350 KB batch cap in bytes, yet each
// inscription adds a P2TR output at four weight units per byte: the reveal
// crosses Core's MAX_STANDARD_TX_WEIGHT. The snapshot says so before any
// click, the cost grid stays empty, and mint() signs nothing.
describe('InscribeMintOrchestrator — a batch too heavy to relay', () => {
  beforeEach(() => mockInscribeBatchAndBroadcast.mockReset());

  it('reports reveal-too-heavy in the snapshot, offers no coin, and mint() never reaches the signer', async () => {
    const o = new InscribeMintOrchestrator(deps({ getUtxos: async () => [coin(50_000_000)] }));
    await o.setWallet(wallet);
    o.setBatch({
      mode: 'separate-outputs',
      inscriptions: Array.from({ length: 3_000 }, (_, i) => ({
        source: { kind: 'file' as const, body: new TextEncoder().encode(String(i % 10)), contentType: 'text/plain' },
      })),
    });
    o.setFeeRate(1);
    const s = await waitFor(o, (snap) => snap.userMessage !== null);
    expect({ limit: s.revealWeight?.limit, tooHeavy: s.revealWeight?.tooHeavy, over: (s.revealWeight?.revealWeight ?? 0) > 400_000 })
      .toEqual({ limit: 400_000, tooHeavy: true, over: true });
    expect({
      userMessage: s.userMessage,
      simulations: s.simulations.length,
      resolvedFundingUtxo: s.resolvedFundingUtxo,
    }).toEqual({
      userMessage: 'This inscription is too large for Bitcoin nodes to pass on (over\u00a0400\u00a0000\u00a0weight units). Use a smaller file, or compress it.',
      simulations: 0,
      resolvedFundingUtxo: null,
    });

    const outcome = await o.mint().then(() => 'minted', () => 'refused');
    expect({ outcome, signerCalls: mockInscribeBatchAndBroadcast.mock.calls.length }).toEqual({ outcome: 'refused', signerCalls: 0 });
  });
});

// A body just under the 350 KB cap fits; the same body with 60 KB of metadata
// takes the reveal over Core's MAX_STANDARD_TX_WEIGHT. The body cap alone
// cannot see that, so the snapshot says it before any click.
describe('InscribeMintOrchestrator — a single inscription too heavy to relay', () => {
  beforeEach(() => mockInscribeAndBroadcast.mockReset());

  const withBody = (metadata?: Uint8Array): InscribeContent => ({
    source: { kind: 'file', body: new Uint8Array(349_000).fill(0x61), contentType: 'text/plain' },
    ...(metadata ? { metadata } : {}),
  });
  const settle = async (c: InscribeContent) => {
    const o = new InscribeMintOrchestrator(deps({ getUtxos: async () => [coin(5_000_000)] }));
    await o.setWallet(wallet);
    o.setContent(c);
    o.setFeeRate(1);
    const s = await waitFor(o, (snap) => snap.userMessage !== null || snap.fundingRecommendation.status === 'auto');
    return { o, s };
  };

  it('a 349,000-byte body alone is priced and offered', async () => {
    const { s } = await settle(withBody());
    expect({ userMessage: s.userMessage, simulations: s.simulations.length, bid: s.resolvedFundingUtxo !== null })
      .toEqual({ userMessage: null, simulations: 1, bid: true });
    // The verdict and the preview carry the same measured weight, under the limit.
    const weight = s.revealWeight?.revealWeight ?? 0;
    expect({ verdict: s.revealWeight, preview: s.simulations[0].preview?.revealWeight })
      .toEqual({ verdict: { revealWeight: weight, limit: 400_000, tooHeavy: false }, preview: weight });
    expect(weight).toBeGreaterThan(349_000);
  });

  it('the same body with 60 KB of metadata reports reveal-too-heavy, offers no coin, and mint() never reaches the signer', async () => {
    const { o, s } = await settle(withBody(new Uint8Array(60_000).fill(0x62)));
    expect({ limit: s.revealWeight?.limit, tooHeavy: s.revealWeight?.tooHeavy, over: (s.revealWeight?.revealWeight ?? 0) > 400_000 })
      .toEqual({ limit: 400_000, tooHeavy: true, over: true });
    expect({ userMessage: s.userMessage, simulations: s.simulations.length, resolvedFundingUtxo: s.resolvedFundingUtxo }).toEqual({
      userMessage: 'This inscription is too large for Bitcoin nodes to pass on (over\u00a0400\u00a0000\u00a0weight units). Use a smaller file, or compress it.',
      simulations: 0,
      resolvedFundingUtxo: null,
    });
    const outcome = await o.mint().then(() => 'minted', () => 'refused');
    expect({ outcome, signerCalls: mockInscribeAndBroadcast.mock.calls.length }).toEqual({ outcome: 'refused', signerCalls: 0 });
  });
});

// Change and tip on the preview, so a page lists them without subtracting.
// The coin spent splits exactly into change + tip + postage + fees, also at
// the payment address's dust floor (294 sats for this P2WPKH payer), where the
// leftover stops coming back and goes to the miners.
describe('InscribeMintOrchestrator — the preview names change and tip', () => {
  const withTip: InscribeContent = { ...content, tip: { address: ORDINALS_ADDR, value: 1_000 } };
  const previewFor = async (value: number, c: InscribeContent = withTip) => {
    const o = new InscribeMintOrchestrator(deps({ getUtxos: async () => [coin(value)] }));
    await o.setWallet(wallet);
    o.setContent(c);
    o.setFeeRate(10);
    const s = await waitFor(o, (snap) => snap.simulations.length > 0);
    const preview = s.simulations[0].preview;
    if (!preview) throw new Error('no preview');
    return preview;
  };
  const split = (p: { changeSats: number | null; tipSats: number | null; postageSats: number; totalFeeSats: number }) =>
    (p.changeSats ?? 0) + (p.tipSats ?? 0) + p.postageSats + p.totalFeeSats;

  it('a coin with room: change and tip are named, and they, postage and fees add up to the coin', async () => {
    const p = await previewFor(100_000);
    expect({ tipSats: p.tipSats, absorbed: p.absorbedSubDustSats, split: split(p), hasChange: (p.changeSats ?? 0) > 0 })
      .toEqual({ tipSats: 1_000, absorbed: 0, split: 100_000, hasChange: true });
  });

  it('at the dust floor change comes back; one sat under it goes to the miners and the split still adds up', async () => {
    const roomy = await previewFor(100_000);
    const spentWithoutChange = 100_000 - (roomy.changeSats ?? 0);
    const atFloor = await previewFor(spentWithoutChange + 294);
    const underFloor = await previewFor(spentWithoutChange + 293);
    expect({
      atFloor: { changeSats: atFloor.changeSats, absorbed: atFloor.absorbedSubDustSats, split: split(atFloor) },
      underFloor: { changeSats: underFloor.changeSats, absorbedPositive: underFloor.absorbedSubDustSats > 0, split: split(underFloor) },
    }).toEqual({
      atFloor: { changeSats: 294, absorbed: 0, split: spentWithoutChange + 294 },
      underFloor: { changeSats: null, absorbedPositive: true, split: spentWithoutChange + 293 },
    });
  });

  it('the preview carries the reveal breakdown; its sats add up to the reveal fee', async () => {
    const p = await previewFor(100_000);
    const b = p.revealBreakdown;
    const partSats = b.inscriptions.flatMap((i) => Object.values(i)).reduce((sum, part) => sum + part.feeSats, b.rest.feeSats);
    expect({ inscriptions: b.inscriptions.length, partSats, bodyBytes: b.inscriptions[0].body.envelopeBytes })
      .toEqual({ inscriptions: 1, partSats: p.revealFeeSats, bodyBytes: 11 }); // 'hello cat': OP_0 + push of 9 bytes
  });

  it('no tip set: tipSats is null', async () => {
    expect((await previewFor(100_000, content)).tipSats).toBeNull();
  });
});
