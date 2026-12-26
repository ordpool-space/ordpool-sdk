/**
 * @test-kind unit
 * Real:   WalletService.connectWallet, all nine connectors, sats-connect's legacy connect
 * Faked:  the injected provider objects on the page. Refusal shapes: Leather's JSON-RPC answer (4001), EIP-1193 (UniSat, OKX), a
 *         plain Error (Alby `postMessage.ts:43-44`, Phantom `btc.js`), Xverse's bare word `cancel` (docs/wallet-providers-mapping.md)
 * Proves: what a page shows for every way a connect ends without a wallet: declined, the wallet's words, a sentence of the SDK, or
 *         only that it failed; what is meant for the log is never shown
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import * as withoutSigners from '../core-without-signers.js';
import * as main from '../index.js';
import { Network } from '../network.js';
import { connectFailureText } from './connect-failure.js';
import { WalletRequestError } from './wallet-error.js';
import { WalletService } from './wallet.service.js';
import { KnownOrdinalWalletType as W } from './wallet.service.types.js';

const page = window as unknown as Record<string, unknown>;
const KEYS = ['LeatherProvider', 'Cat21Provider', 'unisat', 'wizz', 'atom', 'okxwallet', 'binancew3w', 'phantom', 'alby', 'XverseProviders'];
afterEach(() => { for (const key of KEYS) delete page[key]; });

type Ask = () => Promise<unknown>;
const TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxq7pkrz9';
const KEY = '02' + '11'.repeat(32);
/** Puts a wallet on the page whose answer to the connect question is `ask`. */
const PUT: Record<string, (ask: Ask) => void> = {
  [W.leather]: (ask) => { page['LeatherProvider'] = { request: ask }; },
  [W.cat21wallet]: (ask) => { page['Cat21Provider'] = { isCat21: true, request: ask }; },
  [W.unisat]: (ask) => { page['unisat'] = { requestAccounts: ask, getAccounts: ask, getPublicKey: async () => KEY }; },
  [W.wizz]: (ask) => { page['wizz'] = { requestAccounts: ask, getAccounts: ask, getPublicKey: async () => KEY }; },
  [W.okx]: (ask) => { page['okxwallet'] = { bitcoin: { requestAccounts: ask, getAccounts: ask, getPublicKey: async () => KEY } }; },
  [W.binance]: (ask) => { page['binancew3w'] = { bitcoin: { requestAccounts: ask, getPublicKey: async () => KEY } }; },
  [W.phantom]: (ask) => { page['phantom'] = { bitcoin: { requestAccounts: ask } }; },
  [W.alby]: (ask) => { page['alby'] = { enable: async () => undefined, webbtc: { getAddress: ask } }; },
  [W.xverse]: (ask) => { page['XverseProviders'] = { BitcoinProvider: { connect: ask } }; },
};
const WALLETS = Object.keys(PUT) as W[];

const storage = { getValue: () => null, setValue: () => undefined, removeItem: () => undefined };
async function shown(type: W, network = Network.Mainnet): Promise<string> {
  const err = await firstValueFrom(new WalletService({ storage, network }).connectWallet(type)).then(() => { throw new Error('connected'); }, (e: unknown) => e);
  return connectFailureText(err);
}

const DECLINED = 'You declined the connection in your wallet.';
const FAILED = 'Connection failed.';

describe('declined in the wallet', () => {
  it.each<[W, unknown]>([
    [W.leather, { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected request' } }],
    [W.cat21wallet, { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected request' } }],
    [W.unisat, { code: 4001, message: 'User rejected the request.' }],
    [W.wizz, { code: 4001, message: 'User rejected the request.' }],
    [W.okx, { code: 4001, message: 'User rejected the request.' }],
    [W.binance, { code: 4001 }],
    [W.phantom, Object.assign(new Error('User rejected the request.'), { code: 4001 })],
    [W.alby, new Error('User rejected')],
    [W.xverse, 'cancel'],
  ])('%s: the one sentence, whatever words the wallet sends', async (type, answer) => {
    PUT[type](() => Promise.reject(answer));
    expect(await shown(type)).toBe(DECLINED);
  });
});

describe('the wallet names a reason', () => {
  it.each(WALLETS)('%s: its words, also when it answers with an Error', async (type) => {
    PUT[type](() => Promise.reject({ code: -32603, message: 'Wallet is locked' }));
    expect(await shown(type)).toBe('Connection failed: Wallet is locked');
    PUT[type](() => Promise.reject(new Error('Wallet is locked')));
    expect(await shown(type)).toBe('Connection failed: Wallet is locked');
  });
});

describe('a sentence of the SDK is kept', () => {
  it.each<[W, unknown, string]>([
    [W.unisat, [], 'Connection failed: UniSat returned no accounts (wallet locked or request declined)'],
    [W.wizz, [], 'Connection failed: Wizz returned no accounts (wallet locked or request declined)'],
    [W.okx, [], 'Connection failed: OKX returned no accounts (wallet locked or request declined)'],
    [W.binance, [], 'Connection failed: Binance returned no accounts (wallet locked or request declined)'],
    [W.alby, { address: '', publicKey: '' }, 'Connection failed: Alby returned no Bitcoin address'],
  ])('%s without an address', async (type, answer, text) => {
    PUT[type](async () => answer);
    expect(await shown(type)).toBe(text);
  });
});

describe('what is meant for the log is not shown', () => {
  it.each(WALLETS)('%s is not on the page', async (type) => {
    expect(await shown(type)).toBe(FAILED);
  });

  it.each<[W, unknown]>([
    [W.leather, { result: { addresses: [] } }],
    [W.cat21wallet, { result: { addresses: [] } }],
    [W.phantom, []],
    [W.xverse, { addresses: [] }],
  ])('%s answers without the two addresses', async (type, answer) => {
    PUT[type](async () => answer);
    expect(await shown(type)).toBe(FAILED);
  });

  it('Alby without its Bitcoin part', async () => {
    page['alby'] = { enable: async () => undefined };
    expect(await shown(W.alby)).toBe(FAILED);
  });

  it('an address type the regtest form does not know', async () => {
    PUT[W.unisat](async () => ['tb1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0ghnm']);
    expect(await shown(W.unisat, Network.Regtest)).toBe(FAILED);
  });

  it.each(WALLETS)('a script error inside %s', async (type) => {
    PUT[type](() => Promise.reject(new TypeError('Cannot read properties of undefined')));
    expect(await shown(type)).toBe(FAILED);
  });

  it.each<[string, unknown]>([
    ['a code alone', { code: -32603 }],
    ['an answer without words', { error: { code: -32603, data: { stack: 'x' } } }],
    ['only spaces', { code: -32603, message: ' \n\t ' }],
    ['only characters nobody sees', { code: -32603, message: '\u200b\u202e' }],
    ['nothing', undefined],
  ])('the wallet gives no reason: %s', async (_name, answer) => {
    PUT[W.leather](() => Promise.reject(answer));
    expect(await shown(W.leather)).toBe(FAILED);
  });

  it.each([['ordpool-sdk', main], ['ordpool-sdk/core-without-signers', withoutSigners]])('%s: a page makes the error of a sentence itself, as its own tests do', (_, entry) => {
    expect(entry.connectFailureText(new entry.WalletConnectError('Alby returned no Bitcoin address'))).toBe('Connection failed: Alby returned no Bitcoin address');
    expect(new entry.WalletConnectError('x')).toBeInstanceOf(Error);
  });

  it.each([new Error('window.foo undefined'), new WalletRequestError('log text', { code: null, walletMessage: null }), 'text', null, undefined])(
    'an error that is not marked for people: %s', (err) => { expect(connectFailureText(err)).toBe(FAILED); },
  );
});

describe('the words of a wallet are foreign text', () => {
  const text = (walletMessage: string) => connectFailureText(new WalletRequestError('log text', { code: null, walletMessage }));

  it('stay on one line, without control or direction characters; markup stays the characters it is', () => {
    expect(text('  first\r\nsecond\u0000\u202ethird ')).toBe('Connection failed: first second third');
    expect(text('<b>locked</b>')).toBe('Connection failed: <b>locked</b>');
  });

  it('are cut after 200 characters, never inside one', () => {
    expect(text('a'.repeat(200))).toBe(`Connection failed: ${'a'.repeat(200)}`);
    expect(text('😺'.repeat(201))).toBe(`Connection failed: ${'😺'.repeat(199)}…`);
  });
});
