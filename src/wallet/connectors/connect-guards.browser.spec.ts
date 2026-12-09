/**
 * Covers:  connect and events of the injected-provider connectors where the
 *          wallet's answer must not be turned into a wrong one
 * Faked:   the injected providers on `window`. Shapes: Alby v3.14.2
 *          (`providers/webbtc/index.ts` getAddress, `getAddressOrPrompt.ts:52-53`
 *          rejects "User rejected", `providerBase.ts` on/off after enable),
 *          UniSat `getAccounts` answering `[]` without a permission
 *          (`controller.ts:47-54`), OKX likewise without a selected account,
 *          Wizz under its documented `window.atom`, an Xverse
 *          `BitcoinProvider.connect` that throws
 * Proves:  a declined or missing on-chain address fails the connect instead
 *          of publishing a Lightning address; an empty account list fails the
 *          connect; the Wizz picker entry connects through `window.atom`;
 *          Alby's `accountChanged` reaches `onAccountChange`; an Xverse
 *          provider error reaches the caller with its own text
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Network } from '../../network.js';
import { detectInstalledWallets } from './index.js';
import { albyConnector } from './alby.connector.js';
import { unisatConnector } from './unisat.connector.js';
import { wizzConnector } from './wizz.connector.js';
import { okxConnector } from './okx.connector.js';
import { xverseConnector } from './xverse.connector.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';

const TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxq7pkrz9';
const PUBKEY = '02' + '11'.repeat(32);

const installed: string[] = [];
function install(key: string, value: unknown): void {
  (window as unknown as Record<string, unknown>)[key] = value;
  installed.push(key);
}
afterEach(() => {
  for (const key of installed.splice(0)) delete (window as unknown as Record<string, unknown>)[key];
});

describe('Alby connect', () => {
  const webln = { enable: async () => undefined, getInfo: async () => ({ alby: { lightning_address: 'satoshi@getalby.com' }, node: { alias: 'node', pubkey: PUBKEY } }) };

  it('a declined Bitcoin address prompt fails the connect with Alby\'s words, never a Lightning address', async () => {
    install('alby', {
      enable: async () => undefined,
      webbtc: { enable: async () => undefined, getAddress: async () => { throw new Error('User rejected'); } },
      webln,
    });
    await expect(firstValueFrom(albyConnector.connect(Network.Mainnet))).rejects.toThrow('User rejected');
  });

  it('an empty address fails the connect', async () => {
    install('alby', { enable: async () => undefined, webbtc: { getAddress: async () => ({ address: '', publicKey: '' }) }, webln });
    await expect(firstValueFrom(albyConnector.connect(Network.Mainnet))).rejects.toThrow('Alby returned no Bitcoin address');
  });

  it('the on-chain address becomes both addresses', async () => {
    install('alby', { enable: async () => undefined, webbtc: { getAddress: async () => ({ address: TAPROOT, publicKey: PUBKEY }) } });
    await expect(firstValueFrom(albyConnector.connect(Network.Mainnet))).resolves.toMatchObject({
      ordinalsAddress: TAPROOT, paymentAddress: TAPROOT,
    });
  });
});

describe('Alby onAccountChange', () => {
  it('subscribes to accountChanged on window.webbtc once it is enabled, and unsubscribes', async () => {
    const handlers = new Set<() => void>();
    let enabled = false;
    install('webbtc', {
      enable: async () => { enabled = true; },
      on: (event: string, h: () => void) => { if (!enabled) throw new Error('Provider must be enabled before calling on'); if (event === 'accountChanged') handlers.add(h); },
      off: (event: string, h: () => void) => { if (event === 'accountChanged') handlers.delete(h); },
    });
    let calls = 0;
    const unsubscribe = albyConnector.onAccountChange!(() => { calls++; });
    await new Promise((r) => setTimeout(r, 0));
    for (const h of handlers) h();
    expect(calls).toBe(1);
    unsubscribe();
    expect(handlers.size).toBe(0);
  });
});

describe('UniSat-family connect with no account', () => {
  const family = (getAccounts: () => Promise<string[]>) => ({
    requestAccounts: async () => [], getAccounts, getPublicKey: async () => PUBKEY,
  });

  it.each([
    ['UniSat', 'unisat', () => unisatConnector],
    ['Wizz', 'wizz', () => wizzConnector],
  ] as const)('%s answering [] fails the connect', async (label, key, connector) => {
    install(key, family(async () => []));
    await expect(firstValueFrom(connector().connect(Network.Mainnet))).rejects.toThrow(`${label} returned no accounts`);
  });

  it('OKX answering [] fails the connect', async () => {
    install('okxwallet', { bitcoin: family(async () => []) });
    await expect(firstValueFrom(okxConnector.connect(Network.Mainnet))).rejects.toThrow('OKX returned no accounts');
  });
});

describe('Wizz under its documented window.atom', () => {
  it('is listed and connects through the same provider', async () => {
    install('atom', { requestAccounts: async () => [TAPROOT], getAccounts: async () => [TAPROOT], getPublicKey: async () => PUBKEY });
    expect(detectInstalledWallets(window as never).installedWallets).toContainEqual(KnownOrdinalWallets.wizz);
    await expect(firstValueFrom(wizzConnector.connect(Network.Mainnet))).resolves.toMatchObject({ paymentAddress: TAPROOT });
  });
});

describe('Xverse connect through sats-connect', () => {
  it('a provider error reaches the caller with its own text, not "cancelled"', async () => {
    install('XverseProviders', { BitcoinProvider: { connect: async () => { throw new Error('Wallet is on testnet, the request asked for mainnet'); } } });
    await expect(firstValueFrom(xverseConnector.connect(Network.Mainnet)))
      .rejects.toThrow('Wallet is on testnet, the request asked for mainnet');
  });
});
