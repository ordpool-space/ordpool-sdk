/**
 * @test-kind unit
 * Real:   the four core actions, InscribeMintOrchestrator (one file and a batch), UtxoContentScanner with its background scan, the shared places for coin checks
 * Faked:  `fetch`: both indexes keep every request open, or answer the captured clean output; the clock;
 *         the wallet's coins
 * Proves: with a silent index a coin picked by hand is asked about before the rest of the list, however many
 *         other coins the page checks in the background; the background scan stops asking a silent index,
 *         and takes the rest up again once a check is answered; picking a coin changes the order of the
 *         requests in every action, and not which coin is recommended; its own read runs beside the choice,
 *         once, with its full time, and only after a scan without an answer
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { UtxoContentScanner } from '../cat21-mint/utxo-content-scanner.service.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { simulateCreateBid } from './create-bid.core.js';
import { simulateInscribe } from './inscribe.core.js';
import { simulateMint } from './mint.core.js';
import { NoAnswerError, READ_TIMEOUT_MS } from './request-limit.js';
import { BACKGROUND_CHECKS_AT_ONCE, backgroundChecks, LAST_TRY_MS } from './slots.js';
import { simulateTransfer } from './transfer.core.js';

const PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const paymentAddress = btc.p2wpkh(PUB, btc.NETWORK).address!;
const ordinalsAddress = btc.p2tr(PUB.slice(1), undefined, btc.NETWORK).address!;
const COINS = Array.from({ length: 30 }, (_, i) => ({ txid: 'e'.repeat(64), vout: i, value: 30_000 + i, status: { confirmed: true } }));
const CHOICE_SECONDS = (READ_TIMEOUT_MS + 2 * LAST_TRY_MS) / 1_000;

const originalFetch = globalThis.fetch;
let asked: Array<{ outpoint: string; second: number }>;
beforeEach(() => {
  jest.useFakeTimers();
  asked = [];
  const from = Date.now();
  globalThis.fetch = ((input: string, init: RequestInit) => {
    if (input.startsWith('https://ord.test/output/')) asked.push({ outpoint: input.split('/').pop()!, second: (Date.now() - from) / 1_000 });
    return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await jest.advanceTimersByTimeAsync(30 * READ_TIMEOUT_MS);
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

const scannerOf = () => new UtxoContentScanner({ ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', mempoolApiUrl: 'https://esplora.test', cat21ApiUrl: '', contentScan: SCAN_WITHOUT_PALINDROMES });
const CLEAN = cleanOutputFixture();

/** Runs the clock until `isDone`, in seconds. */
async function secondsUntil(isDone: () => boolean): Promise<number> {
  for (let second = 0; second <= 30 * 60; second++) {
    if (isDone()) return second;
    await jest.advanceTimersByTimeAsync(1_000);
  }
  throw new Error('nothing within half an hour');
}

it.each([
  // The background scan starts at the click here, so the coin's own read waits for a place once more.
  ['once', false, 2 * CHOICE_SECONDS],
  // A place becomes free, then the coin's scan and its own read, each with its full time.
  ['again with every change of a scan state', true, (LAST_TRY_MS + 2 * READ_TIMEOUT_MS) / 1_000],
])('a coin picked while the page scans the whole list %s', async (_name, onEveryChange, atMost) => {
  const scanner = scannerOf();
  const page = new InscribeMintOrchestrator({ scan: scanner, catUtxoContent: scanner, openSends: openSendsWithoutNode(), fundingTopology: 'derive', getUtxos: async () => COINS, transport: recordingInscribeTransport(), network: Network.Mainnet });
  await page.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress, paymentAddress, paymentPublicKey: hex.encode(PUB) });
  page.setContent({ source: { kind: 'file', body: new TextEncoder().encode('x'), contentType: 'text/plain' } });
  page.setFeeRate(3);
  if (onEveryChange) scanner.states$.subscribe(() => scanner.autoScan(COINS));
  const isDecided = () => page.getSnapshot().previewUpToDate && page.getSnapshot().resolvedFundingStatus !== 'scanning';
  const warning = await secondsUntil(isDecided);
  if (!onEveryChange) scanner.autoScan(COINS);
  const picked = COINS[29];
  page.setSelectedUtxo(picked);
  const decision = await secondsUntil(isDecided);
  // Asked about at the click, or as soon as the first choice gives back its places.
  expect(asked.find((a) => a.outpoint.endsWith(':29') && a.second >= warning)!.second).toBeLessThanOrEqual(2 * READ_TIMEOUT_MS / 1_000);
  expect({ warning, decision: decision <= atMost }).toEqual({ warning: CHOICE_SECONDS, decision: true });
});

const MANY = Array.from({ length: 200 }, (_, vout) => ({ txid: 'd'.repeat(64), vout, value: 10_000 }));
/** The indexes answer from now on: every output is clean. */
function indexesAreBack() {
  globalThis.fetch = (async (input: string) => new Response(JSON.stringify(input.startsWith('https://ord.test') ? CLEAN.ord : CLEAN.cat21Ord))) as unknown as typeof fetch;
}
const unscanned = (scanner: UtxoContentScanner) => MANY.filter((c) => scanner.getState(`${c.txid}:${c.vout}`).kind === 'not-scanned').length;

it.each([
  ['during the pause', READ_TIMEOUT_MS + LAST_TRY_MS + READ_TIMEOUT_MS],
  ['long after it', 30 * 60_000],
])('a page that scans again with every change of a scan state asks a silent index about two groups; one answered check, %s, takes the rest up again', async (_name, silentFor) => {
  const scanner = scannerOf();
  scanner.states$.subscribe(() => scanner.autoScan(MANY));
  await jest.advanceTimersByTimeAsync(silentFor);
  expect(asked).toHaveLength(2 * BACKGROUND_CHECKS_AT_ONCE);
  indexesAreBack();
  // The check a person clicks, on a coin of its own.
  void scanner.classify(`${'c'.repeat(64)}:0`);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(unscanned(scanner)).toBe(0);
});

it('a page that scans again with every change of a scan state lines each coin up once', async () => {
  const linedUp = jest.spyOn(backgroundChecks, 'run');
  indexesAreBack();
  const scanner = scannerOf();
  scanner.states$.subscribe(() => scanner.autoScan(MANY));
  await jest.advanceTimersByTimeAsync(1_000);
  expect([unscanned(scanner), linedUp.mock.calls.length]).toEqual([0, MANY.length]);
  linedUp.mockRestore();
});

describe('the picked coin is the first one asked about', () => {
  const base = { walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress, feeRatePerVbyte: 3, fundingTopology: 'separate-payment-address' as const, selectedFundingUtxo: COINS[29] };
  const cat = { txid: 'f'.repeat(64), vout: 0, value: 546 };
  const ordinals = btc.p2tr(PUB.slice(1), undefined, btc.NETWORK);
  const bid = { buyerReceiveAddress: ordinalsAddress, sellerPaymentAddress: ordinalsAddress, targetCat: { ...cat, scriptPubKey: ordinals.script }, expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 1_000 };
  const inscribed = { kind: 'file' as const, body: new Uint8Array([1]), contentType: 'text/plain' };
  type Ports = Parameters<typeof simulateMint>[1];

  async function onPage(ports: Ports, batch: boolean) {
    const page = new InscribeMintOrchestrator({ scan: ports.scan, catUtxoContent: oneCatUtxoPort, openSends: openSendsWithoutNode(), fundingTopology: 'derive', getUtxos: async () => COINS, transport: recordingInscribeTransport(), network: Network.Mainnet });
    await page.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress, paymentAddress, paymentPublicKey: hex.encode(PUB) });
    if (batch) page.setBatch({ mode: 'shared-output', inscriptions: [{ source: inscribed }, { source: inscribed }] });
    else page.setContent({ source: inscribed });
    page.setSelectedUtxo(COINS[29]);
    page.setFeeRate(3);
    await secondsUntil(() => page.getSnapshot().previewUpToDate && page.getSnapshot().fundingRecommendation.candidates.length > 0);
    return { recommendation: page.getSnapshot().fundingRecommendation };
  }

  it.each<[string, (ports: Ports) => Promise<{ recommendation: { recommended: { vout: number } | null } }>]>([
    ['mint', (ports) => simulateMint({ ...base, recipientAddress: ordinalsAddress }, ports)],
    ['inscribe', (ports) => simulateInscribe({ ...base, recipientAddress: ordinalsAddress, body: inscribed.body, contentType: 'text/plain' }, ports)],
    ['transfer', (ports) => simulateTransfer({ ...base, ordinalsPublicKey: PUB.slice(1), ordinalsAddress, catUtxo: cat, expectedCatId: 'a'.repeat(64), recipientAddress: ordinalsAddress }, ports)],
    ['bid', (ports) => simulateCreateBid({ ...base, ...bid }, ports)],
    ['the inscribe page', (ports) => onPage(ports, false)],
    ['the inscribe page with a batch', (ports) => onPage(ports, true)],
  ])('%s, and the recommendation stays the smallest coin that covers', async (_name, preview) => {
    const scanned: string[] = [];
    const { recommendation } = await preview({ utxos: { spendableUtxos: async () => COINS }, scan: { classify: async (o) => { scanned.push(o); return 'clean'; } }, catUtxoContent: oneCatUtxoPort });
    expect([scanned[0], recommendation.recommended?.vout]).toEqual([`${COINS[29].txid}:29`, 0]);
    expect(new Set(scanned).size).toBe(COINS.length);
  });
});

describe('the picked coin is read beside the choice', () => {
  const PICKED = { ...COINS[29], bucket: 'failed' as const };
  const base = { walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress, recipientAddress: ordinalsAddress, feeRatePerVbyte: 3, fundingTopology: 'separate-payment-address' as const, selectedFundingUtxo: PICKED };
  const source = { kind: 'file' as const, body: new Uint8Array([1]), contentType: 'text/plain' };
  type Ports = Parameters<typeof simulateMint>[1];

  async function onPage(ports: Ports, batch: boolean) {
    const page = new InscribeMintOrchestrator({ scan: ports.scan, catUtxoContent: ports.catUtxoContent, openSends: openSendsWithoutNode(), fundingTopology: 'derive', getUtxos: async () => COINS, transport: recordingInscribeTransport(), network: Network.Mainnet });
    await page.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress, paymentAddress, paymentPublicKey: hex.encode(PUB) });
    if (batch) page.setBatch({ mode: 'shared-output', inscriptions: [{ source }, { source }] });
    else page.setContent({ source });
    page.setSelectedUtxo(PICKED);
    page.setFeeRate(3);
    await secondsUntil(() => page.getSnapshot().previewUpToDate && page.getSnapshot().fundingRecommendation.candidates.length > 0);
  }
  const ACTIONS: Array<[string, (ports: Ports) => Promise<unknown>]> = [
    ['mint', (ports) => simulateMint(base, ports)],
    ['inscribe', (ports) => simulateInscribe({ ...base, body: source.body, contentType: source.contentType }, ports)],
    ['the inscribe page', (ports) => onPage(ports, false)],
    ['the inscribe page with a batch', (ports) => onPage(ports, true)],
  ];

  /** When the picked coin was read, in seconds, with a scan of it that ends as `scanned` after its full time. */
  async function readsOfPick(preview: (ports: Ports) => Promise<unknown>, scanned: () => 'clean'): Promise<number[]> {
    const from = Date.now();
    const reads: number[] = [];
    const isPick = (outpoint: string) => outpoint.endsWith(':29');
    let isDone = false;
    void preview({
      utxos: { spendableUtxos: async () => COINS },
      scan: { classify: async (o) => {
        await new Promise((resolve) => { setTimeout(resolve, READ_TIMEOUT_MS); });
        if (isPick(o)) return scanned();
        throw new NoAnswerError(o);
      } },
      catUtxoContent: { inspectCatUtxo: async (o) => {
        if (isPick(o)) reads.push((Date.now() - from) / 1_000);
        await new Promise((resolve) => { setTimeout(resolve, READ_TIMEOUT_MS); });
        throw new NoAnswerError(o);
      } },
    }).then(() => { isDone = true; }, () => { isDone = true; });
    await secondsUntil(() => isDone);
    return reads;
  }

  it.each(ACTIONS)('%s: once, as soon as its scan ends without an answer', async (_name, preview) => {
    expect(await readsOfPick(preview, () => { throw new NoAnswerError('the picked coin'); })).toEqual([READ_TIMEOUT_MS / 1_000]);
  });

  // A scan is also refused when a newer recompute has taken over: that one asks for itself.
  it.each(ACTIONS)('%s: only after the choice when its scan was refused', async (_name, preview) => {
    const reads = await readsOfPick(preview, () => { throw new Error('refused'); });
    expect([reads.length, reads[0] > READ_TIMEOUT_MS / 1_000]).toEqual([1, true]);
  });

  it.each(ACTIONS)('%s: not at all when its scan calls it clean', async (_name, preview) => {
    expect(await readsOfPick(preview, () => 'clean')).toEqual([]);
  });
});
