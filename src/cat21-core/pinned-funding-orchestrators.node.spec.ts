/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator, Cat21MintOrchestrator, Cat21TransferOrchestrator,
 *         Cat21CreateBidOrchestrator, the cores, selectFunding, recommendFunding, describeFundingPick,
 *         assertPinnedFundingResolved, FundingSelectionChangedError
 * Faked:  the orchestrators' getUtxos / scan / broadcast deps, answering in the ports' own declared types
 *         (`TxnOutput`, `UtxoClassification`); the inscribe transport is recordingInscribeTransport
 * Proves: every orchestrator's execute method refuses to spend the fallback when the user's pinned coin no
 *         longer covers after a fee change: it throws FundingSelectionChangedError (reason
 *         `below-requirement`, the fallback named in the recommendation) before any signer or prompt runs,
 *         even though the snapshot would let the CTA proceed on the asset-notice fallback; transfer and
 *         create-bid, which spend the previewed coin, refuse a preview that predates a new pin with a
 *         typed FundingPreviewStaleError that its guard tells apart from a changed selection; mint and
 *         inscribe clear a preview-stale refusal also when the next recompute ends in its early return;
 *         a coin check that fails at the click refuses as `scan-failed`, and a replaced recompute starts
 *         no further checks, nor does one whose form is closed or whose wallet is disconnected; while checks
 *         are open the snapshot reads `scanning`.
 */
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import {
  FundingPreviewStaleError,
  FundingPreviewStaleErrorJson,
  FundingSelectionChangedError,
  isFundingPreviewStaleError,
  isFundingSelectionChangedError,
} from '../cat21-fee/funding-selection-changed-error.js';
import * as mainEntry from '../index.js';
import * as coreEntry from '../core.js';
import { ContentScanPort, UtxoClassification } from './ports.js';
import { COIN_CHECKS_AT_ONCE } from './slots.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { normalizeInscriptionId, type CatUtxoContentPort } from './cat-utxo-content.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const SELLER_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;

/** Clean, covers every action at 1 sat/vB and none at 300 sat/vB. */
const PIN: TxnOutput = { txid: 'a'.repeat(64), vout: 0, status: { confirmed: true }, value: 25_000 };
/** Covers every action at both rates and carries a named inscription: the asset-notice fallback. */
const FALLBACK: TxnOutput = { txid: 'b'.repeat(64), vout: 1, status: { confirmed: true }, value: 1_000_000 };
const LOW = 1;
const HIGH = 300;

const scan: ContentScanPort = {
  classify: async (outpoint): Promise<UtxoClassification> =>
    outpoint === `${FALLBACK.txid}:1`
      ? { verdict: 'has-assets', assets: { inscriptionIds: ['c'.repeat(64) + 'i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false} }
      : 'clean',
};
const getUtxos = async (): Promise<TxnOutput[]> => [PIN, FALLBACK];
/**
 * The fallback's inscription where it returns home as change at both rates:
 * in the middle of the 1 000 000-sat coin, past the commit output even at
 * 300 sat/vB. The spec is about the pin, not about where the asset goes.
 */
const portNaming = (ids: () => string[]): CatUtxoContentPort => ({
  inspectCatUtxo: async (outpoint) => ({
    indexed: true,
    assets: ids().map((id) => ({ kind: 'inscription', inscriptionId: normalizeInscriptionId(id), number: 7, satpoint: `${outpoint}:500000`, sat: null })),
    runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
  }),
});
/** The coin read beside a scan: it names what the scan names at that moment. */
const readOf = (scan: ContentScanPort): CatUtxoContentPort => ({
  inspectCatUtxo: async (outpoint) => {
    const answer = await scan.classify(outpoint);
    return portNaming(() => (typeof answer === 'object' ? answer.assets?.inscriptionIds ?? [] : [])).inspectCatUtxo(outpoint);
  },
});
const fallbackPort = portNaming(() => ['c'.repeat(64) + 'i0']);
const wallet = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};

interface View {
  status: string | null;
  resolvedTxid: string | null;
  dropped: string | null;
}

interface SnapLike {
  resolvedFundingStatus: string | null;
  resolvedFundingUtxo: { txid: string } | null;
  droppedSelection: { reason: string } | null;
}

interface Harness {
  name: string;
  start(): Promise<void>;
  pin(): void;
  setFeeRate(rate: number): void;
  execute(prompt: (u: { base64: string; hex: string }) => Promise<string>): Promise<unknown>;
  until(pred: (v: View) => boolean): Promise<View>;
  close(): void;
  disconnect(): Promise<void>;
  snapshot(): { previewUpToDate: boolean; failureCode: string | null; userMessage: string | null };
}

function settle(o: { subscribe(fn: (s: SnapLike) => void): () => void }, pred: (v: View) => boolean): Promise<View> {
  return new Promise((resolve) => {
    let done = false;
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => {
      const v = {
        status: s.resolvedFundingStatus,
        resolvedTxid: s.resolvedFundingUtxo?.txid ?? null,
        dropped: s.droppedSelection?.reason ?? null,
      };
      if (!done && pred(v)) {
        done = true;
        queueMicrotask(() => unsub());
        resolve(v);
      }
    });
  });
}

const HARNESSES: Array<(d?: { scan: ContentScanPort; getUtxos: () => Promise<TxnOutput[]> }) => Harness> = [
  (d = { scan, getUtxos }) => {
    let o!: Cat21MintOrchestrator;
    return {
      name: 'Cat21MintOrchestrator.mint',
      async start() {
        o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: fallbackPort, ...d, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
        await o.setWallet(wallet);
        o.setFeeRate(LOW);
      },
      pin: () => o.setSelectedUtxo(PIN),
      setFeeRate: (r) => o.setFeeRate(r),
      execute: (prompt) => o.mint(prompt),
      until: (pred) => settle(o, pred),
      snapshot: () => o.getSnapshot(),
      close: () => o.reset(),
      disconnect: () => o.setWallet(null),
    };
  },
  (d = { scan, getUtxos }) => {
    let o!: InscribeMintOrchestrator;
    return {
      name: 'InscribeMintOrchestrator.mint',
      async start() {
        o = new InscribeMintOrchestrator({
          openSends: openSendsWithoutNode(),
          catUtxoContent: fallbackPort,
          ...d, transport: recordingInscribeTransport(), network: Network.Mainnet, fundingTopology: 'derive',
        });
        await o.setWallet(wallet);
        o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
        o.setFeeRate(LOW);
      },
      pin: () => o.setSelectedUtxo(PIN),
      setFeeRate: (r) => o.setFeeRate(r),
      execute: (prompt) => o.mint(prompt),
      until: (pred) => settle(o, pred),
      snapshot: () => o.getSnapshot(),
      close: () => o.reset(),
      disconnect: () => o.setWallet(null),
    };
  },
  (d = { scan, getUtxos }) => {
    let o!: Cat21TransferOrchestrator;
    return {
      name: 'Cat21TransferOrchestrator.transfer',
      async start() {
        o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...d, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
        await o.setWallet({ ...wallet, ordinalsPublicKey: ORDINALS_XONLY });
        o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
        o.setRecipientAddress(ORDINALS_ADDR);
        o.setFeeRate(LOW);
      },
      pin: () => o.setSelectedFundingUtxo(PIN),
      setFeeRate: (r) => o.setFeeRate(r),
      execute: (prompt) => o.transfer(prompt),
      until: (pred) => settle(o, pred),
      snapshot: () => o.getSnapshot(),
      close: () => o.reset(),
      disconnect: () => o.setWallet(null),
    };
  },
  (d = { scan, getUtxos }) => {
    let o!: Cat21CreateBidOrchestrator;
    return {
      name: 'Cat21CreateBidOrchestrator.createBid',
      async start() {
        o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...d, network: Network.Mainnet, fundingTopology: 'derive' });
        await o.setWallet(wallet);
        o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
        o.setTargetCat({
          catNumber: 42,
          txid: 'f'.repeat(64),
          vout: 0,
          value: 546,
          scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script,
        });
        o.setSellerPaymentAddress(PAYMENT_ADDR);
        o.setPriceSats(21_000);
        o.setFeeRate(LOW);
      },
      pin: () => o.setSelectedFundingUtxo(PIN),
      setFeeRate: (r) => o.setFeeRate(r),
      execute: (prompt) => o.createBid(prompt),
      until: (pred) => settle(o, pred),
      snapshot: () => o.getSnapshot(),
      close: () => o.reset(),
      disconnect: () => o.setWallet(null),
    };
  },
];

describe.each(HARNESSES.map((make) => [make().name, make] as const))('%s with a pin the fee outgrew', (_name, make) => {
  it('throws FundingSelectionChangedError before any prompt, instead of spending the asset-notice fallback', async () => {
    const h = make();
    await h.start();
    h.pin();
    await h.until((v) => v.status === 'ready' && v.resolvedTxid === PIN.txid);

    h.setFeeRate(HIGH);
    const after = await h.until((v) => v.dropped !== null);
    // The snapshot alone would let the CTA proceed: the fallback is an enabled asset-notice.
    expect(after).toEqual({ status: 'asset-notice', resolvedTxid: FALLBACK.txid, dropped: 'below-requirement' });

    const prompts: string[] = [];
    let err: unknown = null;
    try {
      await h.execute(async (u) => { prompts.push(u.hex); return 'signed'; });
    } catch (e) {
      err = e;
    }

    expect(err).toBeInstanceOf(FundingSelectionChangedError);
    expect(isFundingPreviewStaleError(err)).toBe(false);
    if (!(err instanceof FundingSelectionChangedError)) throw new Error(`expected the error, got ${String(err)}`);
    expect({
      dropped: err.droppedSelection,
      fallback: err.recommendation.recommended?.txid,
      prompts,
    }).toEqual({
      dropped: { txid: PIN.txid, vout: 0, reason: 'below-requirement' },
      fallback: FALLBACK.txid,
      prompts: [],
    });
  });
});

describe.each(HARNESSES.map((make) => [make().name, make] as const))('%s with a coin check that fails at the click', (_name, make) => {
  it('refuses as unchecked before any prompt, never as changed', async () => {
    let answers = true;
    const failing: ContentScanPort = {
      classify: async (outpoint) => {
        if (!answers && outpoint === `${PIN.txid}:0`) throw new Error('the index gave no answer');
        return scan.classify(outpoint);
      },
    };
    const h = make({ scan: failing, getUtxos });
    await h.start();
    h.pin();
    await h.until((v) => v.status === 'ready' && v.resolvedTxid === PIN.txid);
    answers = false;

    const prompts: string[] = [];
    const err: unknown = await h.execute(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);

    if (!(err instanceof FundingSelectionChangedError)) throw new Error(`expected the error, got ${String(err)}`);
    expect({ dropped: err.droppedSelection, message: err.message, prompts }).toEqual({
      dropped: { txid: PIN.txid, vout: 0, reason: 'scan-failed' },
      message: 'The selected funding UTXO aaaaaaaa…aaaaaaaa:0 could not be checked just now, so nothing was signed. Try again in a moment.',
      prompts: [],
    });
    // The recompute the refusal starts shows the same reason, and still spends nothing unchecked.
    const after = await h.until((v) => v.dropped !== null);
    expect(after).toEqual({ status: 'asset-notice', resolvedTxid: FALLBACK.txid, dropped: 'scan-failed' });

    // The other coin would be there to pay with; a second click still does not take it for the picked one.
    const second: unknown = await h.execute(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);
    if (!(second instanceof FundingSelectionChangedError)) throw new Error(`expected the error, got ${String(second)}`);
    expect({ dropped: second.droppedSelection, prompts }).toEqual({ dropped: { txid: PIN.txid, vout: 0, reason: 'scan-failed' }, prompts: [] });
  });
});

describe.each(HARNESSES.map((make) => [make().name, make] as const))('%s with a recompute that a newer one replaces', (_name, make) => {
  it('does not start the checks the first one still had waiting', async () => {
    const coins = Array.from({ length: 12 }, (_, i): TxnOutput => ({ ...PIN, txid: i.toString(16).repeat(64), value: 500_000 + i }));
    let started = 0;
    const open: Array<() => void> = [];
    let held = true;
    const slow: ContentScanPort = {
      classify: async () => {
        started++;
        if (held) await new Promise<void>((resolve) => open.push(resolve));
        return 'clean';
      },
    };
    const h = make({ scan: slow, getUtxos: async () => coins });
    await h.start();
    while (open.length < COIN_CHECKS_AT_ONCE) await new Promise((r) => setTimeout(r, 0));
    const first = started;
    h.setFeeRate(LOW + 1);
    while (open.length < 2 * COIN_CHECKS_AT_ONCE) await new Promise((r) => setTimeout(r, 0));
    held = false;
    open.forEach((go) => go());
    await h.until((v) => v.status === 'ready' && v.resolvedTxid !== null);
    // Every coin for the recompute that counts, and only the ones already on their way for the other.
    expect({ first, started }).toEqual({ first: COIN_CHECKS_AT_ONCE, started: COIN_CHECKS_AT_ONCE + coins.length });
  });
});

describe.each(HARNESSES.map((make) => [make().name, make] as const))('%s with more coins than are checked at once', (_name, make) => {
  // Four rounds show what twenty would: the wait between rounds. A real wallet of 100 coins runs on regtest (coin-checks-many-coins.spec.ts).
  const coins = Array.from({ length: 4 * COIN_CHECKS_AT_ONCE }, (_, i): TxnOutput => ({ ...PIN, txid: i.toString(16).padStart(64, '0'), value: 500_000 + i }));

  /** A scan that answers when the test says so; the check of the last coin fails. */
  function slowScan() {
    const open: Array<() => void> = [];
    const seen = { started: 0 };
    const port: ContentScanPort = {
      classify: async (outpoint) => {
        seen.started++;
        await new Promise<void>((resolve) => open.push(resolve));
        if (outpoint.startsWith(coins[coins.length - 1].txid)) throw new Error('the index gave no answer');
        return 'clean';
      },
    };
    const wave = async () => {
      while (open.length < COIN_CHECKS_AT_ONCE) await new Promise((r) => setTimeout(r, 0));
      return open.splice(0);
    };
    return { port, seen, wave };
  }

  it('reads as still running until the last answer, never as too little money or as a failed check', async () => {
    const { port, seen, wave } = slowScan();
    const h = make({ scan: port, getUtxos: async () => coins });
    const shown = new Set<string>();
    await h.start();
    for (let round = 0; round < coins.length / COIN_CHECKS_AT_ONCE; round++) {
      const answers = await wave();
      const v = await h.until(() => true);
      shown.add(`${v.status} ${v.dropped} ${h.snapshot().userMessage}`);
      answers.forEach((go) => go());
    }
    expect([...shown]).toEqual(['scanning null null']);
    await h.until((v) => v.status === 'ready' && v.resolvedTxid !== null);
    expect(seen.started).toBe(coins.length);
  });

  it.each(['close', 'disconnect'] as const)('starts no further check and shows no result after %s', async (how) => {
    const { port, seen, wave } = slowScan();
    const h = make({ scan: port, getUtxos: async () => coins });
    await h.start();
    const answers = await wave();
    await h[how]();
    answers.forEach((go) => go());
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    expect(seen.started).toBe(COIN_CHECKS_AT_ONCE);
    // Nor do the late answers fill the form that is gone.
    expect(await h.until(() => true)).toEqual({ status: 'scanning', resolvedTxid: null, dropped: null });
  });
});

describe('an execute call that races the recompute after a new pin', () => {
  /** Clean and covering, so it is a valid pin that the previous preview did not price. */
  const OTHER: TxnOutput = { txid: 'd'.repeat(64), vout: 0, status: { confirmed: true }, value: 30_000 };

  it.each([
    ['Cat21TransferOrchestrator.transfer', async () => {
      const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort,
        getUtxos: async () => [PIN, OTHER], scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive',
      });
      await o.setWallet({ ...wallet, ordinalsPublicKey: ORDINALS_XONLY });
      o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'ready' && v.resolvedTxid === PIN.txid);
      return { pin: () => o.setSelectedFundingUtxo(OTHER), run: (p: (u: { base64: string; hex: string }) => Promise<string>) => o.transfer(p) };
    }],
    ['Cat21CreateBidOrchestrator.createBid', async () => {
      const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort,
        getUtxos: async () => [PIN, OTHER], scan, network: Network.Mainnet, fundingTopology: 'derive',
      });
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setTargetCat({
        catNumber: 42, txid: 'f'.repeat(64), vout: 0, value: 546,
        scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script,
      });
      o.setSellerPaymentAddress(PAYMENT_ADDR);
      o.setPriceSats(21_000);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'ready' && v.resolvedTxid === PIN.txid);
      return { pin: () => o.setSelectedFundingUtxo(OTHER), run: (p: (u: { base64: string; hex: string }) => Promise<string>) => o.createBid(p) };
    }],
  ] as const)('%s refuses to spend the previously priced coin, before any prompt', async (_name, make) => {
    const h = await make();
    h.pin();
    const prompts: string[] = [];

    const err: unknown = await h.run(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(FundingPreviewStaleError);
    expect({
      stale: isFundingPreviewStaleError(err),
      changed: isFundingSelectionChangedError(err),
      json: JSON.parse(JSON.stringify(err)) as FundingPreviewStaleErrorJson,
      prompts,
    }).toEqual({
      stale: true,
      changed: false,
      json: {
        name: 'FundingPreviewStaleError',
        code: 'funding-preview-stale',
        // The pin is set in the same tick as the call, so the refusal names that.
        message: 'The funding preview is still being updated for the selected UTXO. Try again in a moment.'
          + ' An input changed in the same tick as this call: do not call a setter between the click and the execute method; gate the action on previewUpToDate instead.',
        selected: { txid: OTHER.txid, vout: 0 },
      },
      prompts: [],
    });
  });
});

describe('isFundingPreviewStaleError', () => {
  it('recognises the error by name and code across a realm, and nothing else', () => {
    expect([
      isFundingPreviewStaleError({ name: 'FundingPreviewStaleError', code: 'funding-preview-stale' }),
      isFundingPreviewStaleError({ name: 'FundingSelectionChangedError', code: 'funding-selection-changed' }),
      isFundingPreviewStaleError(new Error('The funding preview is still being updated for the selected UTXO. Try again in a moment.')),
      isFundingPreviewStaleError(null),
    ]).toEqual([true, false, false, false]);
  });

  it('ships on the main and the /core entry', () => {
    expect([mainEntry.isFundingPreviewStaleError, coreEntry.FundingPreviewStaleError]).toEqual([
      isFundingPreviewStaleError,
      FundingPreviewStaleError,
    ]);
  });
});

describe('a pin whose coin gains assets after it was picked', () => {
  /** The only covering coin; it carries inscription X, and later the scan also names Y. */
  const COIN: TxnOutput = { txid: '9'.repeat(64), vout: 2, status: { confirmed: true }, value: 1_000_000 };
  const X = 'a'.repeat(64) + 'i0';
  const Y = 'b'.repeat(64) + 'i0';
  const detail = (ids: string[]) => ({ inscriptionIds: ids, runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false});

  /** A scan whose answer for COIN is switched by the test. */
  function mutableScan() {
    let ids = [X];
    const port: ContentScanPort = {
      classify: async (): Promise<UtxoClassification> => ({ verdict: 'has-assets', assets: detail(ids) }),
    };
    return { port, reveal: (next: string[]) => { ids = next; } };
  }

  /** The coin as a picker row hands it over: the bare wallet UTXO, no scan fields. */
  const pickerRow = (): TxnOutput => ({ ...COIN });

  const ONE_ADDRESS_WALLET = { ...wallet, ordinalsAddress: PAYMENT_ADDR };

  const cases: Array<[string, (scan: ContentScanPort) => Promise<{
    pick(): void;
    refresh(): Promise<void>;
    run(p: (u: { base64: string; hex: string }) => Promise<string>): Promise<unknown>;
    view(): View;
    until(pred: (v: View) => boolean): Promise<View>;
  }>]> = [
    ['Cat21MintOrchestrator (one address)', async (scan) => {
      const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: readOf(scan), getUtxos: async () => [COIN], scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(ONE_ADDRESS_WALLET);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedUtxo(pickerRow()), refresh: () => o.refreshUtxos(), run: (p) => o.mint(p), view: () => ({ status: o.getSnapshot().resolvedFundingStatus, resolvedTxid: o.getSnapshot().resolvedFundingUtxo?.txid ?? null, dropped: o.getSnapshot().droppedSelection?.reason ?? null }), until: (pred) => settle(o, pred) };
    }],
    ['InscribeMintOrchestrator (one address)', async (scan) => {
      const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: readOf(scan),  getUtxos: async () => [COIN], scan, transport: recordingInscribeTransport(), network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(ONE_ADDRESS_WALLET);
      o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedUtxo(pickerRow()), refresh: () => o.refreshUtxos(), run: (p) => o.mint(p), view: () => ({ status: o.getSnapshot().resolvedFundingStatus, resolvedTxid: o.getSnapshot().resolvedFundingUtxo?.txid ?? null, dropped: o.getSnapshot().droppedSelection?.reason ?? null }), until: (pred) => settle(o, pred) };
    }],
    ['Cat21TransferOrchestrator (separate address)', async (scan) => {
      const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos: async () => [COIN], scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet({ ...wallet, ordinalsPublicKey: ORDINALS_XONLY });
      o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'asset-notice');
      return { pick: () => o.setSelectedFundingUtxo(pickerRow()), refresh: () => o.refreshUtxos(), run: (p) => o.transfer(p), view: () => ({ status: o.getSnapshot().resolvedFundingStatus, resolvedTxid: o.getSnapshot().resolvedFundingUtxo?.txid ?? null, dropped: o.getSnapshot().droppedSelection?.reason ?? null }), until: (pred) => settle(o, pred) };
    }],
    ['Cat21CreateBidOrchestrator (separate address)', async (scan) => {
      const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos: async () => [COIN], scan, network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setTargetCat({ catNumber: 42, txid: 'f'.repeat(64), vout: 0, value: 546, scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script });
      o.setSellerPaymentAddress(PAYMENT_ADDR);
      o.setPriceSats(21_000);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'asset-notice');
      return { pick: () => o.setSelectedFundingUtxo(pickerRow()), refresh: () => o.refreshUtxos(), run: (p) => o.createBid(p), view: () => ({ status: o.getSnapshot().resolvedFundingStatus, resolvedTxid: o.getSnapshot().resolvedFundingUtxo?.txid ?? null, dropped: o.getSnapshot().droppedSelection?.reason ?? null }), until: (pred) => settle(o, pred) };
    }],
  ];

  it.each(cases)('%s: the picked coin resolves as shown, and once the scan names more it is dropped and execute throws before any prompt', async (_name, make) => {
    const scan = mutableScan();
    const h = await make(scan.port);

    h.pick();
    const held = await h.until((v) => v.status === 'asset-notice' && v.resolvedTxid === COIN.txid);
    expect(held.dropped).toBeNull();

    scan.reveal([X, Y]);
    await h.refresh();
    const after = await h.until((v) => v.dropped !== null);
    expect(after.dropped).toBe('contents-changed');

    const prompts: string[] = [];
    const err = await h.run(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);
    expect({
      reason: err instanceof FundingSelectionChangedError ? err.droppedSelection.reason : String(err),
      prompts,
    }).toEqual({ reason: 'contents-changed', prompts: [] });
  });
});

describe('a pin made on a failed scan, after a retry scan finds an inscription', () => {
  /** The only covering coin. Its first scan fails; a retry finds inscription X. */
  const COIN: TxnOutput = { txid: '8'.repeat(64), vout: 1, status: { confirmed: true }, value: 1_000_000 };
  const X = 'e'.repeat(64) + 'i0';

  /** A scan port whose answer the test flips, the way a consumer's own retry changes the shared scanner. */
  function retryableScan() {
    let found = false;
    const port: ContentScanPort = {
      classify: async (): Promise<UtxoClassification> => {
        if (!found) throw new Error('ord unreachable');
        return { verdict: 'has-assets', assets: { inscriptionIds: [X], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false} };
      },
    };
    return { port, retryFinds: () => { found = true; } };
  }

  const pickerRow = (): TxnOutput => ({ ...COIN });

  type Driver = {
    pick(): void;
    rescan(): Promise<void>;
    run(p: (u: { base64: string; hex: string }) => Promise<string>): Promise<unknown>;
    view(): View;
    until(pred: (v: View) => boolean): Promise<View>;
  };
  const viewOf = (s: SnapLike): View => ({
    status: s.resolvedFundingStatus, resolvedTxid: s.resolvedFundingUtxo?.txid ?? null, dropped: s.droppedSelection?.reason ?? null,
  });

  const cases: Array<[string, (scan: ContentScanPort) => Promise<Driver>]> = [
    ['Cat21MintOrchestrator.mint', async (scan) => {
      const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: portNaming(() => [X]), getUtxos: async () => [COIN], scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(wallet);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedUtxo(pickerRow()), rescan: () => o.rescanFunding(), run: (p) => o.mint(p), view: () => viewOf(o.getSnapshot()), until: (pred) => settle(o, pred) };
    }],
    ['InscribeMintOrchestrator.mint', async (scan) => {
      const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: portNaming(() => [X]),  getUtxos: async () => [COIN], scan, transport: recordingInscribeTransport(), network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(wallet);
      o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedUtxo(pickerRow()), rescan: () => o.rescanFunding(), run: (p) => o.mint(p), view: () => viewOf(o.getSnapshot()), until: (pred) => settle(o, pred) };
    }],
    ['Cat21TransferOrchestrator.transfer', async (scan) => {
      const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos: async () => [COIN], scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet({ ...wallet, ordinalsPublicKey: ORDINALS_XONLY });
      o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedFundingUtxo(pickerRow()), rescan: () => o.rescanFunding(), run: (p) => o.transfer(p), view: () => viewOf(o.getSnapshot()), until: (pred) => settle(o, pred) };
    }],
    ['Cat21CreateBidOrchestrator.createBid', async (scan) => {
      const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos: async () => [COIN], scan, network: Network.Mainnet, fundingTopology: 'derive' });
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setTargetCat({ catNumber: 42, txid: 'f'.repeat(64), vout: 0, value: 546, scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script });
      o.setSellerPaymentAddress(PAYMENT_ADDR);
      o.setPriceSats(21_000);
      o.setFeeRate(LOW);
      await settle(o, (v) => v.status === 'expert-required');
      return { pick: () => o.setSelectedFundingUtxo(pickerRow()), rescan: () => o.rescanFunding(), run: (p) => o.createBid(p), view: () => viewOf(o.getSnapshot()), until: (pred) => settle(o, pred) };
    }],
  ];

  const execute = async (h: Driver) => {
    const prompts: string[] = [];
    const err = await h.run(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);
    return { reason: err instanceof FundingSelectionChangedError ? err.droppedSelection.reason : String(err), prompts };
  };

  it.each(cases)('%s: execute without a recompute re-checks the pin on a fresh scan and refuses', async (_name, make) => {
    const scan = retryableScan();
    const h = await make(scan.port);
    h.pick();
    // The pin holds, shown as unchecked, and the stale recommendation still lists the coin as failed.
    const pinned = await h.until((v) => v.resolvedTxid === COIN.txid);
    expect(pinned.dropped).toBeNull();

    scan.retryFinds();
    expect(h.view().dropped).toBeNull();

    expect(await execute(h)).toEqual({ reason: 'contents-changed', prompts: [] });
    // The refusal also started a recompute, so the snapshot names the drop.
    expect((await h.until((v) => v.dropped !== null)).dropped).toBe('contents-changed');
  });

  it.each(cases)('%s: rescanFunding brings the snapshot up to the new scan before anyone clicks', async (_name, make) => {
    const scan = retryableScan();
    const h = await make(scan.port);
    h.pick();
    await h.until((v) => v.resolvedTxid === COIN.txid);

    scan.retryFinds();
    await h.rescan();

    expect(h.view().dropped).toBe('contents-changed');
  });
});

// The fee rate is read at click time, the pick and the requirement come from
// the last finished recompute. A click between a rate change and its
// recompute landing would spend a coin priced for the old rate, so every
// execute method refuses until the preview belongs to the current inputs.
describe.each(HARNESSES.map((make) => [make().name, make] as const))('%s right after a fee-rate change', (_name, make) => {
  it('refuses with FundingPreviewStaleError before any prompt, and the refusal clears when the preview lands', async () => {
    const h = make();
    await h.start();
    await h.until((v) => v.status === 'ready');
    expect(h.snapshot().previewUpToDate).toBe(true);

    h.setFeeRate(HIGH);
    const stale = h.snapshot();
    const prompts: string[] = [];
    const err = await h.execute(async (u) => { prompts.push(u.hex); return 'signed'; }).then(() => null, (e: unknown) => e);
    const refused = h.snapshot();
    expect({
      upToDateAtClick: stale.previewUpToDate,
      isStaleError: isFundingPreviewStaleError(err),
      prompts: prompts.length,
      failureCode: refused.failureCode,
      userMessage: refused.userMessage,
    }).toEqual({
      upToDateAtClick: false,
      isStaleError: true,
      prompts: 0,
      failureCode: 'preview-stale',
      userMessage: 'The price changed while you clicked. Check the new total and try again.',
    });

    await h.until(() => h.snapshot().previewUpToDate);
    expect({ upToDate: h.snapshot().previewUpToDate, failureCode: h.snapshot().failureCode }).toEqual({ upToDate: true, failureCode: null });
  });
});

// On mint and inscribe the result patch of a full recompute clears the
// failure fields anyway. When the inputs drop away after a stale click (the
// coins come back empty, the content is removed), the recompute ends in its
// early-return patch instead, and only `settle` clears the refusal there.
// Without it the screen keeps "The price changed while you clicked" over a
// form that has nothing left to price.
interface DropHarness {
  name: string;
  start(): Promise<void>;
  setFeeRate(rate: number): void;
  execute(): Promise<unknown>;
  dropInputs(): Promise<void>;
  until(cond: () => boolean): Promise<void>;
  snapshot(): { previewUpToDate: boolean; failureCode: string | null; userMessage: string | null; resolvedFundingStatus: string | null };
}

const DROP_HARNESSES: Array<() => DropHarness> = [
  () => {
    let coins: TxnOutput[] = [PIN, FALLBACK];
    let o!: Cat21MintOrchestrator;
    return {
      name: 'Cat21MintOrchestrator, coins refreshed to none',
      async start() {
        o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: fallbackPort, getUtxos: async () => coins, scan, broadcast: async () => 'unused', network: Network.Mainnet, fundingTopology: 'derive' });
        await o.setWallet(wallet);
        o.setFeeRate(LOW);
      },
      setFeeRate: (r) => o.setFeeRate(r),
      execute: () => o.mint(async () => 'signed'),
      async dropInputs() {
        coins = [];
        await o.refreshUtxos();
      },
      until: (cond) => snapshotWhere(o, cond),
      snapshot: () => o.getSnapshot(),
    };
  },
  () => {
    let o!: InscribeMintOrchestrator;
    return {
      name: 'InscribeMintOrchestrator, content removed',
      async start() {
        o = new InscribeMintOrchestrator({
          openSends: openSendsWithoutNode(),
          catUtxoContent: fallbackPort,
          getUtxos, scan, transport: recordingInscribeTransport(), network: Network.Mainnet, fundingTopology: 'derive',
        });
        await o.setWallet(wallet);
        o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
        o.setFeeRate(LOW);
      },
      setFeeRate: (r) => o.setFeeRate(r),
      execute: () => o.mint(async () => 'signed'),
      async dropInputs() {
        o.setContent(null);
      },
      until: (cond) => snapshotWhere(o, cond),
      snapshot: () => o.getSnapshot(),
    };
  },
];

describe.each(DROP_HARNESSES.map((make) => [make().name, make] as const))('%s after a stale click', (_name, make) => {
  it('clears the preview-stale refusal when the early-return recompute settles', async () => {
    const h = make();
    await h.start();
    await h.until(() => h.snapshot().previewUpToDate && h.snapshot().resolvedFundingStatus === 'ready');

    h.setFeeRate(HIGH);
    await h.execute().catch(() => undefined);
    expect(h.snapshot().failureCode).toBe('preview-stale');

    await h.dropInputs();
    await h.until(() => h.snapshot().previewUpToDate);
    const s = h.snapshot();
    expect({ upToDate: s.previewUpToDate, failureCode: s.failureCode, userMessage: s.userMessage })
      .toEqual({ upToDate: true, failureCode: null, userMessage: null });
  });
});

/** Resolves on the first snapshot (the current one included) for which `cond` holds. */
function snapshotWhere(o: { subscribe(fn: (s: unknown) => void): () => void }, cond: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let unsub: () => void = () => {};
    unsub = o.subscribe(() => {
      if (!done && cond()) {
        done = true;
        queueMicrotask(() => unsub());
        resolve();
      }
    });
  });
}
