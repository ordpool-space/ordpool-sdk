import { describe, it, expect } from '@jest/globals';

import {
  buildCat21SessionMessage,
  buildCat21SessionMessageV1,
  checkSessionValidity,
  CAT21_SESSION_MAX_VALIDITY_MS,
  CAT21_SESSION_VALIDITY_MS,
  readCat21SessionMessage,
  readCat21SessionMessageV1,
} from './session-message.js';

describe('buildCat21SessionMessage', () => {
  it('produces the canonical single-line format', () => {
    const msg = buildCat21SessionMessage({
      address: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxq7pkrz9',
      validUntilIso: '2026-07-26T12:00:00.000Z',
    });
    expect(msg).toBe(
      'Sign in to the CAT-21 orderbook at cat21.space with bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxq7pkrz9 until 2026-07-26T12:00:00.000Z. '
      + 'Until then this site can create, change and withdraw asks and bids for this address. Only sign this on cat21.space.',
    );
    expect(msg).toMatch(/^[\x20-\x7e]+$/);
  });

  it('is deterministic — same inputs, same bytes', () => {
    const a = buildCat21SessionMessage({ address: 'bc1p-x', validUntilIso: '2026-08-01T00:00:00.000Z' });
    const b = buildCat21SessionMessage({ address: 'bc1p-x', validUntilIso: '2026-08-01T00:00:00.000Z' });
    expect(a).toBe(b);
  });

  it('differs when address differs (isolates one signer from another)', () => {
    const a = buildCat21SessionMessage({ address: 'bc1p-x', validUntilIso: '2026-08-01T00:00:00.000Z' });
    const b = buildCat21SessionMessage({ address: 'bc1p-y', validUntilIso: '2026-08-01T00:00:00.000Z' });
    expect(a).not.toBe(b);
  });

  it('differs when validUntilIso differs (a session cannot be extended by reuse)', () => {
    const a = buildCat21SessionMessage({ address: 'bc1p-x', validUntilIso: '2026-08-01T00:00:00.000Z' });
    const b = buildCat21SessionMessage({ address: 'bc1p-x', validUntilIso: '2026-08-02T00:00:00.000Z' });
    expect(a).not.toBe(b);
  });
});

describe('checkSessionValidity', () => {
  const now = Date.parse('2026-07-25T12:00:00.000Z');

  it('returns null for a future timestamp within cap', () => {
    expect(checkSessionValidity('2026-07-25T13:00:00.000Z', now)).toBeNull();
  });

  it('rejects an expired timestamp', () => {
    expect(checkSessionValidity('2026-07-25T11:00:00.000Z', now)).toBe('session-expired');
  });

  it('rejects a timestamp exactly at now (strict future)', () => {
    expect(checkSessionValidity('2026-07-25T12:00:00.000Z', now)).toBe('session-expired');
  });

  it('rejects a malformed ISO timestamp', () => {
    expect(checkSessionValidity('not-a-date', now)).toBe('malformed-timestamp');
    expect(checkSessionValidity('', now)).toBe('malformed-timestamp');
  });

  it('rejects a session token further out than the max validity cap', () => {
    const tooFar = new Date(now + CAT21_SESSION_MAX_VALIDITY_MS + 1).toISOString();
    expect(checkSessionValidity(tooFar, now)).toBe('session-too-far-in-future');
  });

  it('accepts a session exactly at the max cap', () => {
    const atCap = new Date(now + CAT21_SESSION_MAX_VALIDITY_MS).toISOString();
    expect(checkSessionValidity(atCap, now)).toBeNull();
  });
});

describe('the validity windows', () => {
  it('a client signs for 23 hours, the limit is 24 hours and 5 minutes', () => {
    expect(CAT21_SESSION_VALIDITY_MS).toBe(82_800_000);
    expect(CAT21_SESSION_MAX_VALIDITY_MS).toBe(86_700_000);
  });
});

const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const UNTIL = '2026-12-29T11:00:00.000Z';
const P2TR = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';

describe.each([
  ['readCat21SessionMessage', readCat21SessionMessage, buildCat21SessionMessage, readCat21SessionMessageV1],
  ['readCat21SessionMessageV1', readCat21SessionMessageV1, buildCat21SessionMessageV1, readCat21SessionMessage],
] as const)('%s', (_name, read, build, readOther) => {
  const text = build({ address: P2TR, validUntilIso: UNTIL });

  it.each([
    ['mainnet taproot', P2TR],
    ['mainnet segwit', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'],
    ['mainnet P2SH', '3E8ociqZa9mZUSwGdSmAEMAoAxBK3FNDcd'],
    ['mainnet P2PKH', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'],
    ['testnet taproot', 'tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv'],
    ['regtest segwit', 'bcrt1qcr8te4kr609gcawutmrza0j4xv80jy8zeqchgx'],
  ])('reads address and end from the exact text: %s', (_kind, address) => {
    expect(read(build({ address, validUntilIso: UNTIL }), NOW)).toEqual({ ok: true, address, validUntilIso: UNTIL });
  });

  it.each([
    ['a space before', ` ${text}`],
    ['a space after', `${text} `],
    ['a line break after', `${text}\n`],
    ['a sentence before', `Hello. ${text}`],
    ['a sentence after', `${text} And more.`],
    ['the text twice', `${text} ${text}`],
    ['another letter case', text.toLowerCase()],
    ['a double space', text.replace(' until ', '  until ')],
    ['a no-break space', text.replace(' until ', '\u00a0until ')],
    ['words after the time', build({ address: P2TR, validUntilIso: '29 December 2026 (tomorrow)' })],
    ['words after the address', build({ address: `${P2TR} and yours`, validUntilIso: UNTIL })],
    ['nothing', ''],
  ])('is no session text with %s', (_case, message) => {
    expect(read(message, NOW)).toEqual({ ok: false, reason: 'not-a-session-message' });
  });

  it('does not read the other text', () => {
    expect(readOther(text, NOW)).toEqual({ ok: false, reason: 'not-a-session-message' });
  });

  it.each([
    ['upper case bech32', P2TR.toUpperCase()],
    ['mixed case bech32', P2TR.replace('bc1p5', 'bc1P5')],
    ['a wrong checksum', P2TR.replace(/r$/, 'q')],
    ['base58 in lower case', '3e8ociqza9mzuswgdsmaemaoaxbk3fndcd'],
    ['no address', 'me'],
  ])('refuses an address with %s', (_case, address) => {
    expect(read(build({ address, validUntilIso: UNTIL }), NOW)).toEqual({ ok: false, reason: 'malformed-address' });
  });

  it.each([
    ['2026-12-29', 'malformed-timestamp'],
    ['2026-12-29T11:00:00Z', 'malformed-timestamp'],
    ['2026-12-29T12:00:00.000+01:00', 'malformed-timestamp'],
    ['2026-12-29T11:00:00.000z', 'malformed-timestamp'],
    ['tomorrow', 'malformed-timestamp'],
    ['2026-12-28T12:00:00.000Z', 'session-expired'],
    ['2026-12-29T12:05:00.001Z', 'session-too-far-in-future'],
  ])('refuses the end %s: %s', (validUntilIso, reason) => {
    expect(read(build({ address: P2TR, validUntilIso }), NOW)).toEqual({ ok: false, reason });
  });

  it('accepts the end exactly at the limit', () => {
    expect(read(build({ address: P2TR, validUntilIso: '2026-12-29T12:05:00.000Z' }), NOW)).toMatchObject({ ok: true });
  });
});
