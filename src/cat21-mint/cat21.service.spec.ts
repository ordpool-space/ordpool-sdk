import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { firstValueFrom, of } from 'rxjs';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { BroadcastOutcomeUnknownError } from '../cat21-broadcast/broadcast-response.js';
import { READ_TIMEOUT_MS } from '../cat21-core/request-limit.js';
import { historyTx } from '../history/history-tx.fixtures.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { Cat21Service } from './cat21.service.js';
import { MempoolTx, PENDING_MINTS_INCOMPLETE_SENTENCE, RecommendedFees, TxnOutput } from './cat21.service.types.js';
import { nothingOnCoinPort } from '../cat21-core/cat-utxo-content.fixtures.js';


const mempoolApiUrl = 'https://mempool.test';
const cat21ApiUrl = 'https://api.cat21.test';
const config: Cat21SdkConfig = { mempoolApiUrl, cat21ApiUrl, ordApiUrl: '', cat21OrdApiUrl: '', contentScan: { network: Network.Mainnet } };

// Response factories for the mocked `fetch`. `http-fetch.helper` reads
// `res.ok`, then `res.json()` (fetchJson) or `res.text()` (fetchText/postTxHex);
// a non-ok response makes the helper throw with the body text (electrs's
// rejection reason), which the callers' `catchError` chains read.
const jsonOk = (data: unknown) => ({
  ok: true, status: 200,
  json: () => Promise.resolve(data),
  text: () => Promise.resolve(typeof data === 'string' ? data : JSON.stringify(data)),
}) as unknown as Response;
const textOk = (t: string) => ({
  ok: true, status: 200,
  json: () => Promise.resolve(t),
  text: () => Promise.resolve(t),
}) as unknown as Response;
const httpFail = (message: string) => ({
  ok: false, status: 500,
  json: () => Promise.resolve(message),
  text: () => Promise.resolve(message),
}) as unknown as Response;

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

/** URLs the mocked `fetch` was called with, in order. */
const calledUrls = (m: jest.MockedFunction<typeof fetch>): string[] =>
  m.mock.calls.map((c) => String(c[0]));

const buildService = (): {
  service: Cat21Service;
  fetchMock: jest.MockedFunction<typeof fetch>;
} => {
  const fetchMock = jest.fn() as jest.MockedFunction<typeof fetch>;
  // Harmless default so an unrelated call (e.g. a broadcast reached after the
  // assertion under test) resolves instead of rejecting unhandled.
  fetchMock.mockResolvedValue(textOk(''));
  globalThis.fetch = fetchMock;

  // The mint reads its funding coin's first sat before the wallet is asked:
  // a plain coin here, so the mint tests reach the signer.
  const service = new Cat21Service(config, Network.Mainnet, { catUtxoContent: nothingOnCoinPort });
  return { service, fetchMock };
};


describe('Cat21Service.getUtxos', () => {

  it('passes through the UTXO list unchanged for a SegWit address (no hex fan-out)', async () => {
    const { service, fetchMock } = buildService();
    const utxos = [
      { txid: 'a'.repeat(64), vout: 0, value: 10000, status: { confirmed: true } },
      { txid: 'b'.repeat(64), vout: 1, value: 5000,  status: { confirmed: true } },
    ];
    fetchMock.mockResolvedValue(jsonOk(utxos));

    const result = await firstValueFrom(service.getUtxos('bc1qexample'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calledUrls(fetchMock)).toContain(`${mempoolApiUrl}/api/address/bc1qexample/utxo`);
    expect(result).toEqual(utxos);
  });

  it('a coin without a value fails the reading', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(jsonOk([{ txid: 'a'.repeat(64), vout: 0, status: { confirmed: true } }]));
    await expect(firstValueFrom(service.getUtxos('bc1qexample'))).rejects.toThrow(`the coin ${'a'.repeat(64)}:0 has no valid value`);
  });

  it('a legacy address: each coin comes with its previous transaction, read once per transaction', async () => {
    const { service, fetchMock } = buildService();
    const [first, second] = [historyTx(1), historyTx(2)];
    const utxos = [first, first, second].map(({ txid }, vout) => ({ txid, vout, value: 10_000, status: { confirmed: true } }));
    fetchMock.mockImplementation(async (input) => String(input).endsWith('/utxo') ? jsonOk(utxos)
      : textOk([first, second].find((tx) => String(input).endsWith(`/tx/${tx.txid}/hex`))!.hex));

    const result = await firstValueFrom(service.getUtxos('1LegacyAddress'));

    expect(result).toEqual(utxos.map((u, i) => ({ ...u, transactionHex: [first, first, second][i].hex })));
    expect(calledUrls(fetchMock).slice(1)).toEqual([first, second].map((tx) => `${mempoolApiUrl}/api/tx/${tx.txid}/hex`));
  });

  it('a legacy address: a transaction that cannot be read leaves its coin without one and the others whole', async () => {
    const { service, fetchMock } = buildService();
    const [first, second] = [historyTx(1), historyTx(2)];
    const utxos = [first, second].map(({ txid }) => ({ txid, vout: 0, value: 10_000, status: { confirmed: true } }));
    fetchMock.mockImplementation(async (input) => String(input).endsWith('/utxo') ? jsonOk(utxos)
      : String(input).includes(first.txid) ? httpFail('unavailable') : textOk(second.hex));

    expect(await firstValueFrom(service.getUtxos('1LegacyAddress'))).toEqual([utxos[0], { ...utxos[1], transactionHex: second.hex }]);
  });

  it('a legacy address: an answer that is not the transaction asked for is not kept, the next reading asks again', async () => {
    const { service, fetchMock } = buildService();
    const [first, second] = [historyTx(1), historyTx(2)];
    const utxos = [{ txid: first.txid, vout: 0, value: 10_000, status: { confirmed: true } }];
    let answer = second.hex;
    fetchMock.mockImplementation(async (input) => String(input).endsWith('/utxo') ? jsonOk(utxos) : textOk(answer));

    const read = async () => (await firstValueFrom(service.getUtxos('1LegacyAddress')))[0].transactionHex;
    const before = await read();
    answer = first.hex;
    expect([before, await read(), await read()]).toEqual([second.hex, first.hex, first.hex]);
    expect(calledUrls(fetchMock).filter((url) => url.endsWith('/hex'))).toHaveLength(2);
  });

  it('emits an observable-error when address is empty (never throws synchronously)', async () => {
    const { service } = buildService();
    // Must NOT throw at call time — orchestrator pipes catchError on
    // the returned Observable and can't recover from a synchronous
    // throw here. Assert the failure is delivered as an error
    // notification instead.
    const obs = service.getUtxos('');
    await expect(new Promise((resolve, reject) => obs.subscribe({ next: resolve, error: reject })))
      .rejects.toThrow('No wallet connected');
  });
});


describe('Cat21Service.getTransactionHex', () => {

  it('GETs /api/tx/<id>/hex and returns the hex string', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(textOk('0200000001abcdef'));

    const result = await firstValueFrom(service.getTransactionHex('deadbeef'));

    expect(calledUrls(fetchMock)).toContain(`${mempoolApiUrl}/api/tx/deadbeef/hex`);
    expect(result).toBe('0200000001abcdef');
  });

  it('caches the hex by txid — second call does not re-fetch', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(textOk('cached-hex'));

    const first = await firstValueFrom(service.getTransactionHex('cafe'));
    const second = await firstValueFrom(service.getTransactionHex('cafe'));

    expect(first).toBe('cached-hex');
    expect(second).toBe('cached-hex');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches per-txid independently', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/tx/aaa/')) return Promise.resolve(textOk('hex-a'));
      if (url.includes('/tx/bbb/')) return Promise.resolve(textOk('hex-b'));
      return Promise.resolve(httpFail('unexpected'));
    });

    expect(await firstValueFrom(service.getTransactionHex('aaa'))).toBe('hex-a');
    expect(await firstValueFrom(service.getTransactionHex('bbb'))).toBe('hex-b');
    expect(await firstValueFrom(service.getTransactionHex('aaa'))).toBe('hex-a');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});


describe('Cat21Service.postTransaction', () => {
  const SIGNED = historyTx(1);

  it('POSTs to /api/tx with the raw hex payload', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(textOk(SIGNED.txid));

    const result = await firstValueFrom(service.postTransaction(SIGNED.hex));

    expect(fetchMock).toHaveBeenCalledWith(
      `${mempoolApiUrl}/api/tx`,
      expect.objectContaining({ method: 'POST', body: SIGNED.hex }),
    );
    expect(result).toBe(SIGNED.txid);
  });

  it.each([
    ['a server that never answers', neverAnswers],
    ['a server that breaks off', async () => { throw new TypeError('Failed to fetch'); }],
    ['an edge error page', async () => httpFail('upstream timed out')],
    ['a page instead of a txid', async () => textOk('<!doctype html>')],
  ])('%s: the transaction may have been sent, and the error names it', async (_name, answer) => {
    jest.useFakeTimers();
    try {
      const { service, fetchMock } = buildService();
      fetchMock.mockImplementation(answer);
      const sent = firstValueFrom(service.postTransaction(SIGNED.hex)).catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
      const err = await sent as BroadcastOutcomeUnknownError;
      expect([err instanceof BroadcastOutcomeUnknownError, err.signedTx]).toEqual([true, SIGNED]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a server that never answers is waited for until the limit, then the request ends', async () => {
    jest.useFakeTimers();
    try {
      const { service, fetchMock } = buildService();
      fetchMock.mockImplementation(neverAnswers);
      let outcome = 'open';
      service.postTransaction('0200beef').subscribe({ error: (e: Error) => { outcome = e.message; } });
      await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
      const before = outcome;
      await jest.advanceTimersByTimeAsync(1);
      expect([before, outcome]).toEqual(['open', expect.stringContaining(`no complete answer within ${READ_TIMEOUT_MS} ms`)]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a refusal keeps the reason of the node and is not called unknown', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue({ ...httpFail('sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}'), status: 400 } as Response);
    const err = await firstValueFrom(service.postTransaction('0200beef')).catch((e: unknown) => e) as Error;
    expect([err.message, err instanceof BroadcastOutcomeUnknownError]).toEqual([expect.stringContaining('min relay fee not met'), false]);
  });
});


it('the sentence of an incomplete reading names what failed and that the list may be old', () => {
  expect(PENDING_MINTS_INCOMPLETE_SENTENCE)
    .toBe('We could not check your waiting mints just now, so this list may be out of date. We will ask again.');
});

describe('Cat21Service.pendingMints$', () => {

  // The polling chain uses RxJS `interval(30_000)`. Fake timers let us
  // advance through poll cycles without sleeping 30s per tick; the async
  // variant (`advanceTimersByTimeAsync`) also drains the `fetch` promises
  // each poll fires before we assert on the emitted value.
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  const ORDINALS = 'bc1ptrrx4duc8afs4ye63xgcyf6d7kg29a4myay4nqxmd04zx8j9jers899d0x';
  const PAYMENT  = 'bc1qexample';

  const sampleMint = (overrides: Partial<MempoolTx> = {}): MempoolTx => ({
    txid: 'a'.repeat(64),
    locktime: 21,
    weight: 704,
    fee: 880,
    vout: [
      { scriptpubkey_address: ORDINALS, value: 546 },
      { scriptpubkey_address: PAYMENT,  value: 9000 },
    ],
    ...overrides,
  });

  it('is one complete, empty reading without polling when given an empty address list', async () => {
    const { service, fetchMock } = buildService();
    const value = await firstValueFrom(service.pendingMints$([]));
    expect(value).toEqual({ mints: [], complete: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('polls electrs mempool for each supplied address on subscribe and emits the filtered union', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(jsonOk([sampleMint()]));
    fetchMock.mockResolvedValueOnce(jsonOk([])); // payment-address mempool empty

    const promise = firstValueFrom(service.pendingMints$([ORDINALS, PAYMENT]));
    await jest.advanceTimersByTimeAsync(0); // drain the startWith(0) poll's fetches
    const value = await promise;

    expect(calledUrls(fetchMock)).toContain(`${mempoolApiUrl}/api/address/${ORDINALS}/txs/mempool`);
    expect(calledUrls(fetchMock)).toContain(`${mempoolApiUrl}/api/address/${PAYMENT}/txs/mempool`);
    expect(value).toMatchObject({ complete: true, mints: [expect.anything()] });
    expect(value.mints[0]).toMatchObject({
      txid: 'a'.repeat(64),
      vsize: 176,
      fee: 880,
      feeRate: 5,
      recipientAddress: ORDINALS,
    });
  });

  it('keeps polling every 30 seconds while subscribed (cross-device mint scenario)', async () => {
    const { service, fetchMock } = buildService();
    // Three polling cycles' worth of responses: empty, empty, then a mint
    // shows up (e.g. user minted from another device).
    fetchMock
      .mockResolvedValueOnce(jsonOk([])) // poll 1, addr 1
      .mockResolvedValueOnce(jsonOk([])) // poll 1, addr 2
      .mockResolvedValueOnce(jsonOk([])) // poll 2, addr 1
      .mockResolvedValueOnce(jsonOk([])) // poll 2, addr 2
      .mockResolvedValueOnce(jsonOk([sampleMint({ txid: 'b'.repeat(64) })])) // poll 3, addr 1
      .mockResolvedValueOnce(jsonOk([])); // poll 3, addr 2

    const emissions: number[] = [];
    const sub = service.pendingMints$([ORDINALS, PAYMENT]).subscribe(({ mints }) => {
      emissions.push(mints.length);
    });

    // Poll 1 fires via startWith(0); drain its fetches.
    await jest.advanceTimersByTimeAsync(0);
    expect(emissions).toEqual([0]);

    // Advance to poll 2.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([0, 0]);

    // Advance to poll 3 — the new mint surfaces.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([0, 0, 1]);

    sub.unsubscribe();
  });

  it('stamps seenAt with the first-sight time, not the most-recent poll time', async () => {
    const { service, fetchMock } = buildService();
    const tx = sampleMint({ txid: 'c'.repeat(64) });
    // Same tx returned across three poll cycles.
    fetchMock.mockResolvedValue(jsonOk([tx]));

    // Pin Date.now so the ISO timestamp is deterministic.
    const start = new Date('2026-06-08T12:00:00.000Z').getTime();
    jest.setSystemTime(start);

    const emissions: string[] = [];
    const sub = service.pendingMints$([ORDINALS]).subscribe(({ mints }) => {
      if (mints.length) emissions.push(mints[0].seenAt);
    });

    await jest.advanceTimersByTimeAsync(0);
    expect(emissions).toEqual(['2026-06-08T12:00:00.000Z']);

    jest.setSystemTime(start + 30_000);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([
      '2026-06-08T12:00:00.000Z',
      '2026-06-08T12:00:00.000Z', // still first-sight time
    ]);

    jest.setSystemTime(start + 60_000);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([
      '2026-06-08T12:00:00.000Z',
      '2026-06-08T12:00:00.000Z',
      '2026-06-08T12:00:00.000Z',
    ]);

    sub.unsubscribe();
  });

  it('an address that cannot be read makes the reading incomplete, and the other one still counts', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(httpFail('electrs down')).mockResolvedValueOnce(jsonOk([sampleMint({ vout: [{ scriptpubkey_address: PAYMENT, value: 546 }] })]));
    const promise = firstValueFrom(service.pendingMints$([ORDINALS, PAYMENT]));
    await jest.advanceTimersByTimeAsync(0);
    expect(await promise).toMatchObject({ complete: false, mints: [{ recipientAddress: PAYMENT }] });
  });

  it('the very first reading fails: an empty list that says it is not read, not that nothing waits', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(httpFail('electrs down')).mockResolvedValueOnce(jsonOk([]));
    const readings: unknown[] = [];
    const sub = service.pendingMints$([ORDINALS]).subscribe((r) => readings.push(r));
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30_000);
    sub.unsubscribe();
    expect(readings).toEqual([{ mints: [], complete: false }, { mints: [], complete: true }]);
  });

  it('a waiting mint stays while its address cannot be read, and goes once a reading without it succeeds', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(jsonOk([sampleMint()])).mockResolvedValueOnce(httpFail('electrs down')).mockResolvedValueOnce(jsonOk([]));
    const readings: Array<[number, boolean]> = [];
    const sub = service.pendingMints$([ORDINALS]).subscribe(({ mints, complete }) => readings.push([mints.length, complete]));
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30_000);
    await jest.advanceTimersByTimeAsync(30_000);
    sub.unsubscribe();
    expect(readings).toEqual([[1, true], [1, false], [0, true]]);
  });

  it('a server that stops answering: every turn says so well before the next one starts, and the mint stays', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(jsonOk([sampleMint()])).mockImplementation(neverAnswers);
    const start = Date.now();
    const readings: Array<[number, number, boolean]> = [];
    const sub = service.pendingMints$([ORDINALS]).subscribe(({ mints, complete }) => readings.push([(Date.now() - start) / 1000, mints.length, complete]));
    await jest.advanceTimersByTimeAsync(119_000);
    sub.unsubscribe();
    expect(readings).toEqual([[0, 1, true], [50, 1, false], [80, 1, false], [110, 1, false]]);
  });
});


/** A server that takes the request and never answers it; the request ends with its signal, as fetch does. */
function neverAnswers(_url: unknown, init?: unknown): Promise<never> {
  const signal = (init as RequestInit).signal!; // why: every read of the service carries one
  return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
}

describe('Cat21Service.recommendedFees$', () => {

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  const fees = (overrides: Partial<RecommendedFees> = {}): RecommendedFees => ({
    fastestFee: 12,
    halfHourFee: 8,
    hourFee: 5,
    economyFee: 2,
    minimumFee: 1,
    ...overrides,
  });

  it('hits /api/v1/fees/precise on the configured mempoolApiUrl and emits the full tier set', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(jsonOk(fees()));

    const promise = firstValueFrom(service.recommendedFees$);
    await jest.advanceTimersByTimeAsync(0);
    const value = await promise;

    expect(calledUrls(fetchMock)).toContain(`${mempoolApiUrl}/api/v1/fees/precise`);
    expect(value).toEqual({
      fastestFee: 12,
      halfHourFee: 8,
      hourFee: 5,
      economyFee: 2,
      minimumFee: 1,
    });
  });

  it('a server that stops answering: the request ends well before the next one starts', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockImplementation(neverAnswers);
    const sub = service.recommendedFees$.subscribe();
    const signal = (fetchMock.mock.calls[0] as unknown as [string, { signal: AbortSignal }])[1].signal;
    await jest.advanceTimersByTimeAsync(19_999);
    const before = signal.aborted;
    await jest.advanceTimersByTimeAsync(1);
    sub.unsubscribe();
    expect([before, signal.aborted, fetchMock.mock.calls.length]).toEqual([false, true, 1]);
  });

  it('rounds each precise tier to the two decimals every family page shows', async () => {
    const { service, fetchMock } = buildService();
    // api.ordpool.space/api/v1/fees/precise, 2026-12-08T14:13:21Z
    fetchMock.mockResolvedValue(jsonOk({ fastestFee: 3.012, halfHourFee: 1.812, hourFee: 0.861, economyFee: 0.2, minimumFee: 0.1 }));

    const promise = firstValueFrom(service.recommendedFees$);
    await jest.advanceTimersByTimeAsync(0);

    expect(await promise).toEqual({ fastestFee: 3.01, halfHourFee: 1.81, hourFee: 0.86, economyFee: 0.2, minimumFee: 0.1 });
  });

  it('re-polls every 30 seconds and emits each fresh response (fee rates change while user lingers on the form)', async () => {
    const { service, fetchMock } = buildService();
    fetchMock
      .mockResolvedValueOnce(jsonOk(fees({ hourFee: 5 })))
      .mockResolvedValueOnce(jsonOk(fees({ hourFee: 7 })))
      .mockResolvedValueOnce(jsonOk(fees({ hourFee: 6 })));

    const emissions: number[] = [];
    const sub = service.recommendedFees$.subscribe((f) => emissions.push(f.hourFee));

    await jest.advanceTimersByTimeAsync(0);
    expect(emissions).toEqual([5]);

    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([5, 7]);

    await jest.advanceTimersByTimeAsync(30_000);
    expect(emissions).toEqual([5, 7, 6]);

    sub.unsubscribe();
  });

  it('a reading that fails gives no value and ends nothing: the last one stays, the next one arrives', async () => {
    const { service, fetchMock } = buildService();
    const fees = (hourFee: number) => jsonOk({ fastestFee: 9, halfHourFee: 8, hourFee, economyFee: 2, minimumFee: 1 });
    fetchMock.mockResolvedValueOnce(httpFail('Service Unavailable')).mockResolvedValueOnce(fees(5))
      .mockResolvedValueOnce(httpFail('down')).mockResolvedValueOnce(fees(6));
    const seen: Array<number | string> = [];
    const sub = service.recommendedFees$.subscribe({ next: (f) => seen.push(f.hourFee), error: () => seen.push('ended') });
    await jest.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([]);
    for (let i = 0; i < 3; i++) await jest.advanceTimersByTimeAsync(30_000);
    sub.unsubscribe();
    expect(seen).toEqual([5, 6]);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a missing tier', { fastestFee: 9, halfHourFee: 8, economyFee: 2, minimumFee: 1 }],
    ['a tier that is a text', { fastestFee: 9, halfHourFee: 8, hourFee: '5', economyFee: 2, minimumFee: 1 }],
  ])('an answer that is %s gives no value and ends nothing', async (_name, wrong) => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce(jsonOk(wrong))
      .mockResolvedValueOnce(jsonOk({ fastestFee: 9, halfHourFee: 8, hourFee: 6, economyFee: 2, minimumFee: 1 }));
    const seen: Array<number | string> = [];
    const sub = service.recommendedFees$.subscribe({ next: (f) => seen.push(f.hourFee), error: () => seen.push('ended') });
    await jest.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([]);
    await jest.advanceTimersByTimeAsync(30_000);
    sub.unsubscribe();
    expect(seen).toEqual([6]);
  });

  it('shares one polling chain across multiple subscribers (refCount semantics)', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValue(jsonOk(fees()));

    const subA = service.recommendedFees$.subscribe();
    const subB = service.recommendedFees$.subscribe();

    // Two subscribers on the same observable — only one HTTP call.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    subA.unsubscribe();
    subB.unsubscribe();
  });
});


describe('Cat21Service.createCat21Transaction - watch-only promptForSignedPsbt threading', () => {

  // A valid Taproot payment identity so createTransaction builds a real
  // P2TR-funded mint PSBT (the xpub/watch-only funding shape).
  const paymentPublicKey = hex.decode('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
  const xOnly = paymentPublicKey.slice(1, 33);
  const paymentAddress = btc.p2tr(xOnly, undefined, btc.NETWORK, true).address!;
  const recipientAddress = paymentAddress; // self-recipient is fine for a build test
  const paymentOutput: TxnOutput = {
    txid: 'c'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true },
  };

  it('threads promptForSignedPsbt to the watch-only signer (the callback fires)', async () => {
    const { service } = buildService();
    // The bridge: the SDK builds the PSBT and hands it here. We assert only
    // that the orchestrator reached the signer and invoked the callback;
    // returning the unsigned PSBT lets finalize fail AFTER the call, which is
    // irrelevant to the threading assertion.
    const prompt = jest.fn((unsigned: { base64: string; hex: string }) => of(unsigned.base64));

    await firstValueFrom(service.createCat21Transaction(
      KnownOrdinalWalletType.xpub,
      recipientAddress,
      paymentOutput,
      paymentAddress,
      paymentPublicKey,
      BigInt(2_000),
      prompt,
    )).catch(() => undefined); // finalize/broadcast may fail; the callback already fired

    expect(prompt).toHaveBeenCalledTimes(1);
    // It was handed the built PSBT to sign.
    const arg = prompt.mock.calls[0][0];
    expect(typeof arg.base64).toBe('string');
    expect(typeof arg.hex).toBe('string');
  });

  it('a watch-only mint WITHOUT the callback throws the load-bearing error', async () => {
    const { service } = buildService();
    await expect(firstValueFrom(service.createCat21Transaction(
      KnownOrdinalWalletType.xpub,
      recipientAddress,
      paymentOutput,
      paymentAddress,
      paymentPublicKey,
      BigInt(2_000),
      // no promptForSignedPsbt
    ))).rejects.toThrow(/promptForSignedPsbt/);
  });
});
