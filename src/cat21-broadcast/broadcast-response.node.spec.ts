import { describe, expect, it } from '@jest/globals';

import { historyTx } from '../history/history-tx.fixtures.js';
import {
  BROADCAST_BUSY_BODY,
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  broadcastVia,
  txidFromBroadcastResponse,
} from './broadcast-response.js';
import { describeTxFailure, isSurelyUnsent, sendFailure } from './tx-failure-message.js';

// Response shapes from the ordpool backend's electrs proxy
// (ordpool backend/src/electrs-proxy-middleware.ts, the no-free-slot branch:
// `Retry-After: <s>`, 503, text/plain `busy, retry shortly`) and from electrs'
// POST /tx (200 with the bare txid; 400 with the node's reject reason).
const TXID = 'a'.repeat(56) + '0123abcd';
const SENT = historyTx(1);
const busy = (retryAfter?: string): Response =>
  new Response(BROADCAST_BUSY_BODY, {
    status: 503,
    headers: { 'content-type': 'text/plain', ...(retryAfter === undefined ? {} : { 'Retry-After': retryAfter }) },
  });

async function rejection(response: Response): Promise<unknown> {
  try {
    await txidFromBroadcastResponse(response);
  } catch (err) {
    return err;
  }
  throw new Error('txidFromBroadcastResponse resolved, expected a rejection');
}

describe('txidFromBroadcastResponse', () => {

  it('returns the trimmed txid of a 200', async () => {
    await expect(txidFromBroadcastResponse(new Response(`${TXID}\n`, { status: 200 }))).resolves.toBe(TXID);
  });

  it('reads the busy 503 as not sent, with the Retry-After seconds and the wait in the sentence', async () => {
    const err = await rejection(busy('10'));
    expect(err).toBeInstanceOf(BroadcastNotSentError);
    expect({ seconds: (err as BroadcastNotSentError).retryAfterSeconds, message: (err as Error).message, name: (err as Error).name }).toEqual({
      seconds: 10,
      message: 'The network is busy and did not take the transaction. Nothing was sent. Try again in 10 seconds.',
      name: 'BroadcastNotSentError',
    });
  });

  it('says "1 second" for a one-second wait', async () => {
    expect(((await rejection(busy('1'))) as Error).message).toMatch(/Try again in 1 second\.$/);
  });

  it.each([
    ['absent', undefined],
    ['an HTTP-date', 'Wed, 21 Oct 2026 07:28:00 GMT'],
    ['a fraction', '1.5'],
    ['negative', '-5'],
    ['empty', ''],
  ])('reads a busy 503 with Retry-After %s as not sent, waiting "shortly"', async (_label, header) => {
    const err = await rejection(busy(header));
    expect(err).toBeInstanceOf(BroadcastNotSentError);
    expect({ seconds: (err as BroadcastNotSentError).retryAfterSeconds, message: (err as Error).message }).toEqual({
      seconds: null,
      message: 'The network is busy and did not take the transaction. Nothing was sent. Try again shortly.',
    });
  });

  it('reads a 503 with any other body as maybe sent, because it may come after the node took the transaction', async () => {
    const err = await rejection(new Response('electrs unavailable', { status: 503, headers: { 'Retry-After': '10' } }));
    expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect({ message: (err as Error).message, detail: (err as BroadcastOutcomeUnknownError).detail, name: (err as Error).name }).toEqual({
      message: 'The transaction may have been sent. Check your wallet activity before you try again. (broadcast HTTP 503: electrs unavailable)',
      detail: 'broadcast HTTP 503: electrs unavailable',
      name: 'BroadcastOutcomeUnknownError',
    });
  });

  it.each([
    ['the busy body on 502', BROADCAST_BUSY_BODY, 502, 'broadcast HTTP 502: busy, retry shortly'],
    ['an empty 500', '', 500, 'broadcast HTTP 500: (empty body)'],
    ['an edge 504 page', '<html>gateway timeout</html>', 504, 'broadcast HTTP 504: <html>gateway timeout</html>'],
  ])('reads %s as maybe sent', async (_label, body, status, detail) => {
    const err = await rejection(new Response(body, { status }));
    expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect((err as BroadcastOutcomeUnknownError).detail).toBe(detail);
  });

  it('cuts a long 5xx body to 200 characters', async () => {
    const err = (await rejection(new Response('y'.repeat(500), { status: 502 }))) as BroadcastOutcomeUnknownError;
    expect(err.detail).toBe(`broadcast HTTP 502: ${'y'.repeat(200)}`);
  });

  it('names the status and the node\'s reject reason of a 400 as a plain error, so describeTxFailure still reads it', async () => {
    const reason = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    const err = (await rejection(new Response(reason, { status: 400 }))) as Error;
    expect({
      outcomeUnknown: err instanceof BroadcastOutcomeUnknownError,
      notSent: err instanceof BroadcastNotSentError,
      message: err.message,
      code: describeTxFailure(err.message).code,
    }).toEqual({
      outcomeUnknown: false,
      notSent: false,
      message: `broadcast HTTP 400: ${reason}`,
      code: 'fee-below-relay-minimum',
    });
  });

  it.each([
    [403, '', 'broadcast HTTP 403: (empty body)'],
    [499, 'client closed', 'broadcast HTTP 499: client closed'],
  ])('keeps a %i a plain error (a refusal, nothing went out)', async (status, body, message) => {
    const err = (await rejection(new Response(body, { status }))) as Error;
    expect({ outcomeUnknown: err instanceof BroadcastOutcomeUnknownError, message: err.message }).toEqual({ outcomeUnknown: false, message });
  });

  it.each([
    ['an HTML page', '<!doctype html><html><body>app</body></html>'],
    ['an empty body', ''],
    ['a short hex string', 'abcd'],
    ['a 64-character non-hex string', 'z'.repeat(64)],
  ])('reads a 200 carrying %s instead of a txid as maybe sent', async (_label, body) => {
    const err = await rejection(new Response(body, { status: 200 }));
    expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect((err as BroadcastOutcomeUnknownError).detail).toBe(`broadcast HTTP 200 without a txid: ${body || '(empty body)'}`);
  });

  it('cuts a long non-txid 200 body to 200 characters', async () => {
    const err = (await rejection(new Response('x'.repeat(500), { status: 200 }))) as BroadcastOutcomeUnknownError;
    expect(err.detail).toBe(`broadcast HTTP 200 without a txid: ${'x'.repeat(200)}`);
  });
});

describe('a BroadcastNotSentError read back from its text', () => {

  it.each([['with a wait', 10], ['without a wait', null]] as const)(
    'is the broadcast-busy failure %s, and the person reads that nothing was sent',
    (_label, seconds) => {
      const raw = new BroadcastNotSentError(seconds).message;
      expect(sendFailure(raw)).toEqual({
        errorMessage: raw,
        failureCode: 'broadcast-busy',
        userMessage: 'The network is busy and did not take the transaction. Nothing was sent. Try again shortly.',
        userMessageCounts: [],
      });
    },
  );

  it('keeps a plain 503 text out of broadcast-busy', () => {
    expect(describeTxFailure('broadcast HTTP 503: electrs unavailable').code).toBe('unknown');
  });
});

describe('an answer whose body breaks off while it is read', () => {
  const lost = new TypeError('terminated');
  const broken = (status: number) => new Response(new ReadableStream({ start: (c) => { c.error(lost); } }), { status });

  it.each([200, 400, 502, 503])('HTTP %s: the transaction may have been sent', async (status) => {
    const err = await rejection(broken(status));
    expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect((err as BroadcastOutcomeUnknownError).detail).toBe(`broadcast HTTP ${status}, answer not readable: terminated`);
    expect((err as Error).cause).toBe(lost);
  });
});

describe('a BroadcastOutcomeUnknownError read back from its text', () => {

  it('is the broadcast-outcome-unknown failure, and the person reads to check before trying again', () => {
    const raw = new BroadcastOutcomeUnknownError('broadcast HTTP 502: bad gateway').message;
    expect(sendFailure(raw)).toEqual({
      errorMessage: raw,
      failureCode: 'broadcast-outcome-unknown',
      userMessage: 'The transaction may have been sent. Check your wallet activity before you try again.',
      userMessageCounts: [],
    });
  });

  it('stays maybe-sent even when the passed-on body names a node reason', () => {
    const raw = new BroadcastOutcomeUnknownError('broadcast HTTP 502: min relay fee not met').message;
    expect(describeTxFailure(raw).code).toBe('broadcast-outcome-unknown');
  });
});

describe('broadcastVia', () => {

  it('hands the hex to the post and returns its txid', async () => {
    const seen: string[] = [];
    const send = broadcastVia(async (hex) => { seen.push(hex); return new Response(`${SENT.txid.toUpperCase()}\n`, { status: 200 }); });
    await expect(send(SENT.hex)).resolves.toBe(SENT.txid);
    expect(seen).toEqual([SENT.hex]);
  });

  it.each([['another txid', SENT.hex, SENT], ['a txid for bytes that are no transaction', '0200beef', null]])(
    'an answer with %s leaves the outcome open and names what was sent', async (_, sentHex, signedTx) => {
      const err = await broadcastVia(async () => new Response(TXID, { status: 200 }))(sentHex).catch((e: unknown) => e) as BroadcastOutcomeUnknownError;
      const { code } = describeTxFailure(err.message);
      expect([err instanceof BroadcastOutcomeUnknownError, err.signedTx, code, isSurelyUnsent(code, { sentBefore: false })])
        .toEqual([true, signedTx, 'broadcast-outcome-unknown', false]);
    });

  it('reads the answer like txidFromBroadcastResponse (busy 503 is not sent)', async () => {
    await expect(broadcastVia(async () => busy('7'))('00')).rejects.toBeInstanceOf(BroadcastNotSentError);
  });

  it('reads a rejected post as maybe sent, naming the cause', async () => {
    let err: unknown;
    try {
      await broadcastVia(async () => { throw new TypeError('Failed to fetch'); })('00');
    } catch (e) {
      err = e;
    }
    expect({ maybeSent: err instanceof BroadcastOutcomeUnknownError, detail: (err as BroadcastOutcomeUnknownError).detail })
      .toEqual({ maybeSent: true, detail: 'broadcast request failed: Failed to fetch' });
    expect(describeTxFailure((err as Error).message).code).toBe('broadcast-outcome-unknown');
  });
});

describe('only the busy answer of the family backend says that surely nothing was sent', () => {
  it.each([
    ['503 with its own text', 503, BROADCAST_BUSY_BODY, true],
    ['503 after it forwarded the transaction', 503, 'upstream timeout', false],
    ['503 with the page of a server in between', 503, '<html><body>503 Service Unavailable</body></html>', false],
    ['503 with its text inside another page', 503, `<html><body>${BROADCAST_BUSY_BODY}</body></html>`, false],
    ['502', 502, BROADCAST_BUSY_BODY, false],
    ['504', 504, BROADCAST_BUSY_BODY, false],
    ['200 with the busy text', 200, BROADCAST_BUSY_BODY, false],
  ])('%s', async (_name, status, body, sure) => {
    const err = await broadcastVia(async () => new Response(body, { status }))('00').catch((e: unknown) => e) as Error;
    const { code } = describeTxFailure(err.message);
    expect([code, isSurelyUnsent(code, { sentBefore: false }), isSurelyUnsent(code, { sentBefore: true })])
      .toEqual([sure ? 'broadcast-busy' : 'broadcast-outcome-unknown', sure, false]);
  });
});
