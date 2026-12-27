/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, InscribeMintOrchestrator (one file and a batch),
 *         recommendAvoidingConfirmation, selectFunding, UtxoContentScanner with its scan and its coin read
 * Faked:  `fetch`: the indexes keep every request open, refuse it, or answer the captured clean output;
 *         the clock; the wallet's coins
 * Proves: with a silent index the choice of the paying coin ends after one wait and one last try for the
 *         scan and one last try for the choice, however many coins cover; the answer is `expert-required`,
 *         no coin is told as clean, and the coin shown says that it could not be checked; a coin that hangs
 *         does not keep the next one from being chosen; a refusal is an answer, so every coin is asked about
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { UtxoContentScanner } from '../cat21-mint/utxo-content-scanner.service.js';
import { InscribeMintOrchestrator, type InscribeSnapshot } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { inscriptionOffFirstSat } from './cat-utxo-content.fixtures.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { previewInscribe } from './inscribe.core.js';
import { previewMint } from './mint.core.js';
import type { ContentScanPort } from './ports.js';
import { READ_TIMEOUT_MS } from './request-limit.js';
import { LAST_TRY_MS } from './slots.js';

const PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const paymentAddress = btc.p2wpkh(PUB, btc.NETWORK).address!;
const recipientAddress = btc.p2tr(PUB.slice(1), undefined, btc.NETWORK).address!;
const COINS = Array.from({ length: 12 }, (_, i) => ({ txid: 'e'.repeat(64), vout: i, value: 20_000 + i, status: { confirmed: true } }));

const common = { walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress, recipientAddress, fundingTopology: 'separate-payment-address' as const };
const file = { body: new TextEncoder().encode('x'), contentType: 'text/plain' };
type Ports = { scan: ContentScanPort; catUtxoContent: CatUtxoContentPort };
interface Choice { status: string; shown: number | undefined; buckets: string[]; refusal: string | undefined }

const chosen = (rec: { status: string; recommended: { vout: number; landingRefusal?: { code: string } | null } | null; candidates: ReadonlyArray<{ bucket: string }> }): Choice =>
  ({ status: rec.status, shown: rec.recommended?.vout, buckets: [...new Set(rec.candidates.map((c) => c.bucket))], refusal: rec.recommended?.landingRefusal?.code });

async function onPage(ports: Ports, fill: (o: InscribeMintOrchestrator) => void): Promise<Choice> {
  const page = new InscribeMintOrchestrator({ ...ports, openSends: openSendsWithoutNode(), fundingTopology: 'derive', getUtxos: async () => COINS, transport: recordingInscribeTransport(), network: Network.Mainnet });
  await page.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: recipientAddress, paymentAddress, paymentPublicKey: hex.encode(PUB) });
  fill(page);
  page.setFeeRate(3);
  const done = await new Promise<InscribeSnapshot>((resolve) => {
    page.subscribe((s) => { if (s.fundingRecommendation.status !== 'scanning' && s.fundingRecommendation.candidates.length > 0) resolve(s); });
  });
  return chosen(done.fundingRecommendation);
}

const utxos = { spendableUtxos: async () => COINS };
const source = { kind: 'file' as const, ...file };
const PATHS: Array<[string, (ports: Ports) => Promise<Choice>]> = [
  ['a mint', async (ports) => chosen((await previewMint({ ...common, feeRatePerVbyte: 3 }, { utxos, ...ports })).simulation.recommendation)],
  ['an inscribe', async (ports) => chosen((await previewInscribe({ ...common, ...file, postageSats: 600, feeRatePerVbyte: 3 }, { utxos, ...ports })).simulation.recommendation)],
  ['the inscribe page', (ports) => onPage(ports, (o) => o.setContent({ source }))],
  ['the inscribe page with a batch', (ports) => onPage(ports, (o) => o.setBatch({ mode: 'shared-output', inscriptions: [{ source }, { source }] }))],
];

describe.each(PATHS)('choosing the coin for %s', (_name, choose) => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(async () => {
    // Requests still open hold places every test shares; they end at their limit.
    await jest.advanceTimersByTimeAsync(2 * READ_TIMEOUT_MS);
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  /** Both indexes and the Esplora server: every request stays open, or is refused. Returns the outputs asked about, once per request to ord. */
  function servers(how: 'silent' | 'refused'): string[] {
    const asked: string[] = [];
    globalThis.fetch = ((input: string, init: RequestInit) => {
      if (input.startsWith('https://ord.test/output/')) asked.push(input.split('/').pop()!);
      if (how === 'refused') return Promise.resolve(new Response('busy', { status: 503 }));
      return new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
    }) as unknown as typeof fetch;
    return asked;
  }
  const scanner = () => {
    const page = new UtxoContentScanner({ ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', mempoolApiUrl: 'https://esplora.test', cat21ApiUrl: '', contentScan: SCAN_WITHOUT_PALINDROMES });
    return { scan: page, catUtxoContent: page };
  };
  async function timed(work: Promise<Choice>): Promise<{ answer: Choice; seconds: number }> {
    const from = Date.now();
    let seconds: number | null = null;
    const answer = work.finally(() => { seconds = (Date.now() - from) / 1_000; });
    for (let waited = 0; seconds === null && waited < 30 * 60; waited++) await jest.advanceTimersByTimeAsync(1_000);
    if (seconds === null) throw new Error('no answer within half an hour');
    return { answer: await answer, seconds };
  }
  const SCAN = READ_TIMEOUT_MS + LAST_TRY_MS;

  it('a silent index is waited for once: the choice adds one last try and ends as not checked', async () => {
    servers('silent');
    const { answer, seconds } = await timed(choose(scanner()));
    expect(answer).toEqual({ status: 'expert-required', shown: 0, buckets: ['failed'], refusal: 'funding-sat-unconfirmed' });
    expect(seconds).toBe((SCAN + LAST_TRY_MS) / 1_000);
  });

  it('a refusal is an answer: every coin is asked about, by the scan and by the choice', async () => {
    const asked = servers('refused');
    const { answer } = await timed(choose(scanner()));
    expect(answer).toEqual({ status: 'expert-required', shown: 0, buckets: ['failed'], refusal: 'funding-sat-unconfirmed' });
    expect(COINS.map(({ txid, vout }) => asked.filter((o) => o === `${txid}:${vout}`).length)).toEqual(COINS.map(() => 2));
  });

  /** A scan that names an inscription on every coin, and a read of the coins in `hanging` that ends as the SDK's own does. */
  const named = (hanging: number[]): Ports => {
    const id = (outpoint: string) => `${Number(outpoint.split(':')[1]).toString(16).padStart(64, '0')}i0`;
    const placed = inscriptionOffFirstSat(id);
    servers('silent');
    const silent = scanner().catUtxoContent;
    return {
      scan: { classify: async (o) => ({ verdict: 'has-assets', assets: { inscriptionIds: [id(o)], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } }) },
      catUtxoContent: { inspectCatUtxo: (o) => (hanging.includes(Number(o.split(':')[1])) ? silent : placed).inspectCatUtxo(o) },
    };
  };

  it('a coin that hangs is set aside for the next one that answers', async () => {
    const { answer, seconds } = await timed(choose(named([0])));
    expect(answer).toEqual({ status: 'asset-notice', shown: 1, buckets: ['assets'], refusal: undefined });
    expect(seconds).toBe(READ_TIMEOUT_MS / 1_000);
  });

  it('coins the scan could name, none of them read: the first one stays, with its question', async () => {
    const { answer, seconds } = await timed(choose(named(COINS.map((c) => c.vout))));
    expect(answer).toEqual({ status: 'asset-notice', shown: 0, buckets: ['assets'], refusal: 'funding-sat-position-unknown' });
    expect(seconds).toBe(SCAN / 1_000);
  });
});
