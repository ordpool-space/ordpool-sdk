import { describe, expect, it } from '@jest/globals';

import {
  BROADCAST_BUSY_BODY,
  BroadcastNotSentError,
  txidFromBroadcastResponse,
} from './broadcast-response.js';
import { describeTxFailure, sendFailure } from './tx-failure-message.js';

// Response shapes from the ordpool backend's electrs proxy
// (ordpool backend/src/electrs-proxy-middleware.ts, the no-free-slot branch:
// `Retry-After: <s>`, 503, text/plain `busy, retry shortly`) and from electrs'
// POST /tx (200 with the bare txid; 400 with the node's reject reason).
const TXID = 'a'.repeat(56) + '0123abcd';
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

  it('keeps a 503 with any other body a plain error, because the node may have seen the transaction', async () => {
    const err = await rejection(new Response('electrs unavailable', { status: 503, headers: { 'Retry-After': '10' } }));
    expect(err).not.toBeInstanceOf(BroadcastNotSentError);
    expect((err as Error).message).toBe('broadcast HTTP 503: electrs unavailable');
  });

  it('keeps the busy body on another status a plain error', async () => {
    const err = await rejection(new Response(BROADCAST_BUSY_BODY, { status: 502 }));
    expect(err).not.toBeInstanceOf(BroadcastNotSentError);
    expect((err as Error).message).toBe('broadcast HTTP 502: busy, retry shortly');
  });

  it('names the status and the node\'s reject reason of a 400, so describeTxFailure still reads it', async () => {
    const reason = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    const err = (await rejection(new Response(reason, { status: 400 }))) as Error;
    expect({ message: err.message, code: describeTxFailure(err.message).code }).toEqual({
      message: `broadcast HTTP 400: ${reason}`,
      code: 'fee-below-relay-minimum',
    });
  });

  it('says "(empty body)" for an error without a body', async () => {
    expect(((await rejection(new Response('', { status: 500 }))) as Error).message).toBe('broadcast HTTP 500: (empty body)');
  });

  it.each([
    ['an HTML page', '<!doctype html><html><body>app</body></html>'],
    ['an empty body', ''],
    ['a short hex string', 'abcd'],
    ['a 64-character non-hex string', 'z'.repeat(64)],
  ])('refuses a 200 carrying %s instead of a txid', async (_label, body) => {
    const err = (await rejection(new Response(body, { status: 200 }))) as Error;
    expect(err).not.toBeInstanceOf(BroadcastNotSentError);
    expect(err.message).toBe(`broadcast HTTP 200 without a txid: ${body || '(empty body)'}`);
  });

  it('cuts a long non-txid 200 body to 200 characters in the message', async () => {
    const err = (await rejection(new Response('x'.repeat(500), { status: 200 }))) as Error;
    expect(err.message).toBe(`broadcast HTTP 200 without a txid: ${'x'.repeat(200)}`);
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
      });
    },
  );

  it('keeps a plain 503 out of broadcast-busy', () => {
    expect(describeTxFailure('broadcast HTTP 503: electrs unavailable').code).toBe('unknown');
  });
});
