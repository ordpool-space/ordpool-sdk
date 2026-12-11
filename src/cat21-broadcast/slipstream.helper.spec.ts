// Pins the Marathon Slipstream submit contract (see the slipstream.helper.ts
// header for its sources). Response bodies come from slipstream.fixtures.ts.

import { describe, expect, it, jest } from '@jest/globals';

import { BroadcastOutcomeUnknownError } from './broadcast-response.js';
import {
  SLIPSTREAM_FIXTURE_TXID,
  SLIPSTREAM_SUBMIT_REJECTED_400,
  SLIPSTREAM_SUBMIT_SUCCESS,
} from './slipstream.fixtures.js';
import {
  SLIPSTREAM_BODY_CLIENT_CODE_FIELD,
  SLIPSTREAM_BODY_TX_FIELD,
  SLIPSTREAM_DEFAULT_BASE_URL,
  SLIPSTREAM_SUBMIT_PATH,
  submitToSlipstream,
} from './slipstream.helper.js';

/**
 * Lightweight Response-shape stub. jsdom in this jest configuration does
 * not ship the WHATWG Response constructor, so we hand-roll the contract
 * surface used by submitToSlipstream: `ok`, `status`, `text()`, `json()`.
 */
function fakeResponse(body: unknown, init: { status?: number } = {}): Response {
  const status = init.status ?? 200;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
    json: () => Promise.resolve(typeof body === 'string' ? JSON.parse(body) : body),
  } as unknown as Response;
}

describe('submitToSlipstream', () => {

  it('POSTs to the verified Slipstream endpoint with tx_hex wrapped', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    // Endpoint from the OpenAPI spec and the portal bundle, see the
    // slipstream.helper.ts header.
    expect(url).toBe(`${SLIPSTREAM_DEFAULT_BASE_URL}${SLIPSTREAM_SUBMIT_PATH}`);
    expect(url).toBe('https://slipstream.mara.com/api/transactions');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual({ [SLIPSTREAM_BODY_TX_FIELD]: 'deadbeef' });
    expect(SLIPSTREAM_BODY_TX_FIELD).toBe('tx_hex');
  });

  it('sends client_code in the body when a clientCode is supplied', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy, clientCode: 'code-xyz' });
    const init = fetchSpy.mock.calls[0][1];
    expect(JSON.parse(init?.body as string)).toEqual({ tx_hex: 'deadbeef', client_code: 'code-xyz' });
    expect(SLIPSTREAM_BODY_CLIENT_CODE_FIELD).toBe('client_code');
  });

  it('sends no Authorization header, with or without a clientCode', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy });
    await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy, clientCode: 'code-xyz' });
    for (const call of fetchSpy.mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(Object.keys(headers)).toEqual(['Content-Type']);
    }
  });

  it('omits client_code from the body when no clientCode is supplied', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy, clientCode: '' });
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)).toEqual({ tx_hex: 'deadbeef' });
  });

  it('returns the txid from the success envelope\'s message', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    const result = await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy });
    expect(result).toEqual({ txid: 'abababababababababababababababababababababababababababababababab' });
  });

  it('lowercases an upper-case txid in the success message', async () => {
    const fetchSpy = jest
      .fn<typeof fetch>()
      .mockResolvedValue(fakeResponse({ status: 'success', message: SLIPSTREAM_FIXTURE_TXID.toUpperCase() }));
    const result = await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy });
    expect(result.txid).toBe(SLIPSTREAM_FIXTURE_TXID);
  });

  it('respects an overridden baseUrl (self-hosted miner relay)', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    await submitToSlipstream('deadbeef', {
      fetchImpl: fetchSpy,
      baseUrl: 'https://miner.example.com',
    });
    expect(fetchSpy.mock.calls[0][0]).toBe('https://miner.example.com/api/transactions');
  });

  it('forwards an AbortSignal to fetch so callers can cancel', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_SUCCESS));
    const controller = new AbortController();
    await submitToSlipstream('deadbeef', {
      fetchImpl: fetchSpy,
      signal: controller.signal,
    });
    expect(fetchSpy.mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it('throws on non-2xx with the HTTP status + the envelope message', async () => {
    const fetchSpy = jest
      .fn<typeof fetch>()
      .mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_REJECTED_400, { status: 400 }));
    await expect(submitToSlipstream('0100', { fetchImpl: fetchSpy })).rejects.toThrow(
      'Slipstream rejected submission with HTTP 400: Failed to deserialize transaction'
    );
  });

  it('throws on a 2xx whose status is "error"', async () => {
    const fetchSpy = jest
      .fn<typeof fetch>()
      .mockResolvedValue(fakeResponse({ status: 'error', message: 'fee rate below floor' }));
    await expect(submitToSlipstream('deadbeef', { fetchImpl: fetchSpy })).rejects.toThrow(
      'Slipstream rejected submission (status "error"): fee rate below floor'
    );
  });

  it('falls back to raw body text when the error body is not JSON', async () => {
    const fetchSpy = jest
      .fn<typeof fetch>()
      .mockResolvedValue(fakeResponse('plain text error', { status: 502 }));
    await expect(submitToSlipstream('deadbeef', { fetchImpl: fetchSpy })).rejects.toThrow(
      /HTTP 502.*plain text error/
    );
  });

  it('throws on a 2xx without the status/message envelope', async () => {
    const fetchSpy = jest.fn<typeof fetch>().mockResolvedValue(fakeResponse({ txid: SLIPSTREAM_FIXTURE_TXID }));
    await expect(submitToSlipstream('deadbeef', { fetchImpl: fetchSpy })).rejects.toThrow(
      /HTTP 200 without a status\/message envelope/
    );
  });

  it('throws on a success whose message is not a 64-hex txid', async () => {
    const fetchSpy = jest
      .fn<typeof fetch>()
      .mockResolvedValue(fakeResponse({ status: 'success', message: 'queued' }));
    await expect(submitToSlipstream('deadbeef', { fetchImpl: fetchSpy })).rejects.toThrow(
      'Slipstream reported success without a txid in "message": queued'
    );
  });

  it('throws when rawTxHex is empty', async () => {
    await expect(submitToSlipstream('')).rejects.toThrow(/rawTxHex/);
  });
});

describe('submitToSlipstream: refused versus maybe accepted', () => {
  async function rejectionOf(fetchSpy: typeof fetch): Promise<Error> {
    try {
      await submitToSlipstream('deadbeef', { fetchImpl: fetchSpy });
    } catch (err) {
      return err as Error;
    }
    throw new Error('submitToSlipstream resolved, expected a rejection');
  }
  const outcome = (err: Error) => ({ maybeAccepted: err instanceof BroadcastOutcomeUnknownError, message: err.message });

  it('keeps a 400 refusal a plain error (nothing was accepted)', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse(SLIPSTREAM_SUBMIT_REJECTED_400, { status: 400 })));
    expect(outcome(err)).toEqual({ maybeAccepted: false, message: 'Slipstream rejected submission with HTTP 400: Failed to deserialize transaction' });
  });

  it('keeps an envelope with status "error" a plain error (nothing was accepted)', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse({ status: 'error', message: 'fee rate below floor' })));
    expect(outcome(err).maybeAccepted).toBe(false);
  });

  it('reads a 5xx as maybe accepted', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse('plain text error', { status: 502 })));
    expect(outcome(err)).toEqual({
      maybeAccepted: true,
      message: 'The transaction may have been sent. Check your wallet activity before you try again. (Slipstream answered HTTP 502: plain text error)',
    });
  });

  it('reads a 2xx without the envelope as maybe accepted', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse({ txid: SLIPSTREAM_FIXTURE_TXID })));
    expect(outcome(err).maybeAccepted).toBe(true);
  });

  it('reads a success without a txid as maybe accepted', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse({ status: 'success', message: 'queued' })));
    expect((err as BroadcastOutcomeUnknownError).detail).toBe('Slipstream reported success without a txid in "message": queued');
    expect(outcome(err).maybeAccepted).toBe(true);
  });

  it('reads a rejected request (network error) as maybe accepted, naming the cause', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')));
    expect({ maybeAccepted: err instanceof BroadcastOutcomeUnknownError, detail: (err as BroadcastOutcomeUnknownError).detail })
      .toEqual({ maybeAccepted: true, detail: 'Slipstream request failed: Failed to fetch' });
  });

  it('cuts a long 5xx text body to 200 characters', async () => {
    const err = await rejectionOf(jest.fn<typeof fetch>().mockResolvedValue(fakeResponse('q'.repeat(500), { status: 503 })));
    expect((err as BroadcastOutcomeUnknownError).detail).toBe(`Slipstream answered HTTP 503: ${'q'.repeat(200)}`);
  });
});
