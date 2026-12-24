/**
 * @test-kind unit
 * Real:   errorMessage, toWalletRequestError, WalletRequestError
 * Faked:  nothing
 * Proves: every shape a wallet rejects with reads as the wallet's own message,
 *         never "[object Object]": a JSON-RPC response object (Leather,
 *         cat21-wallet), a `{ code, message }` object (Unisat-style), an Error,
 *         a string; an object with no message reads as its JSON; and the
 *         conversion to an Error keeps the wallet's code, tells its words from
 *         ours and says whether the person declined
 */
import { describe, expect, it } from '@jest/globals';

import { describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';
import { WalletRequestError, errorMessage, toWalletRequestError } from './wallet-error.js';

// Captured in cat21-wallet tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts.
const JSON_RPC_REJECTION = { jsonrpc: '2.0', id: 'abc', error: { code: 4001, message: 'User rejected request' } };

describe('errorMessage', () => {
  it.each([
    ['a JSON-RPC rejection object', JSON_RPC_REJECTION, 'User rejected request'],
    ['a { code, message } object', { code: 4001, message: 'User rejected the request.' }, 'User rejected the request.'],
    ['an Error', new Error('broadcast failed'), 'broadcast failed'],
    ['a string', 'denied', 'denied'],
    ['an object with no message', { status: 'cancelled' }, '{"status":"cancelled"}'],
    ['an empty object', {}, 'Unknown error'],
    ['a number', 42, '42'],
    ['undefined', undefined, 'undefined'],
  ])('%s', (_label, err, text) => {
    expect(errorMessage(err)).toBe(text);
  });

  it('a cyclic object has no JSON form and still is not [object Object]', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(errorMessage(cyclic)).toBe('Unknown error');
  });
});

describe('toWalletRequestError', () => {
  it('a JSON-RPC rejection becomes a WalletRequestError with its message and code', () => {
    const err = toWalletRequestError(JSON_RPC_REJECTION);
    expect(err).toBeInstanceOf(WalletRequestError);
    expect({ name: err.name, message: err.message, code: (err as WalletRequestError).code })
      .toEqual({ name: 'WalletRequestError', message: 'User rejected request', code: 4001 });
  });

  it('a { code, message } object keeps its top-level code', () => {
    const err = toWalletRequestError({ code: 'USER_CANCEL', message: 'Cancelled' }) as WalletRequestError;
    expect({ message: err.message, code: err.code }).toEqual({ message: 'Cancelled', code: 'USER_CANCEL' });
  });

  it.each([
    ['words and the code of a rejection', JSON_RPC_REJECTION, { message: 'User rejected request', walletMessage: 'User rejected request', code: 4001, declined: true }],
    ['words of a rejection alone', 'User rejected request', { message: 'User rejected request', walletMessage: 'User rejected request', code: null, declined: true }],
    ['other words', { code: -32603, message: 'Wallet is locked' }, { message: 'Wallet is locked', walletMessage: 'Wallet is locked', code: -32603, declined: false }],
    ['the code of a rejection alone', { code: 4001 }, { message: 'User rejected the request, without a message from the wallet', walletMessage: null, code: 4001, declined: true }],
    ['the same inside a JSON-RPC answer', { error: { code: 4001, message: ' ' } }, { message: 'User rejected the request, without a message from the wallet', walletMessage: null, code: 4001, declined: true }],
    ['another code alone', { code: -32000 }, { message: '{"code":-32000}', walletMessage: null, code: -32000, declined: false }],
    ['nothing at all', undefined, { message: 'undefined', walletMessage: null, code: null, declined: false }],
    ['an Error without a message', new Error(''), { message: 'Error', walletMessage: null, code: null, declined: false }],
  ])('%s', (_label, answer, expected) => {
    const err = toWalletRequestError(answer) as WalletRequestError;
    const { message, walletMessage, code, declined } = err;
    expect({ message, walletMessage, code, declined }).toEqual(expected);
    expect(err.cause).toBe(answer);
  });

  it('a rejection without words is told as declined on every page', () => {
    expect(describeTxFailure(toWalletRequestError({ code: 4001 }).message).code).toBe('wallet-declined');
  });

  it('an Error passes through as the same object', () => {
    const original = new TypeError('bad psbt');
    expect(toWalletRequestError(original)).toBe(original);
  });
});
