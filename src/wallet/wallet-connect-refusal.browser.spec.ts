/**
 * @test-kind unit
 * Real:   WalletService.connectWallet, every connector it dispatches to
 * Faked:  the injected providers. Shapes: Leather and CAT-21 wallet reject with the JSON-RPC response object
 *         (`packages/provider/src/index.ts:73`), UniSat, Wizz and OKX with a plain `{ code, message }`
 * Proves: whatever a wallet refuses the connect with, the page gets an Error it can show and read `declined` from,
 *         and no wallet counts as connected
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Network } from '../network.js';
import { WalletRequestError } from './wallet-error.js';
import { WalletService } from './wallet.service.js';
import { KnownOrdinalWalletType } from './wallet.service.types.js';

const installed: string[] = [];
function install(key: string, value: unknown): void {
  (window as unknown as Record<string, unknown>)[key] = value;
  installed.push(key);
}
afterEach(() => {
  for (const key of installed.splice(0)) delete (window as unknown as Record<string, unknown>)[key];
});

const storage = { getValue: () => null, setValue: () => undefined, removeItem: () => undefined };
const makeService = () => new WalletService({ storage, network: Network.Mainnet });

const RPC = { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected request' } };
const PLAIN = { code: 4001, message: 'User rejected the request.' };
const rejecting = (answer: unknown) => () => Promise.reject(answer);

describe('a connect the wallet refuses', () => {
  it.each<[string, KnownOrdinalWalletType, () => void, string]>([
    ['Leather', KnownOrdinalWalletType.leather, () => install('LeatherProvider', { request: rejecting(RPC) }), RPC.error.message],
    ['CAT-21 wallet', KnownOrdinalWalletType.cat21wallet, () => install('Cat21Provider', { isCat21: true, request: rejecting(RPC) }), RPC.error.message],
    ['UniSat', KnownOrdinalWalletType.unisat, () => install('unisat', { requestAccounts: rejecting(PLAIN) }), PLAIN.message],
    ['Wizz', KnownOrdinalWalletType.wizz, () => install('wizz', { requestAccounts: rejecting(PLAIN) }), PLAIN.message],
    ['OKX', KnownOrdinalWalletType.okx, () => install('okxwallet', { bitcoin: { requestAccounts: rejecting(PLAIN), connect: rejecting(PLAIN) } }), PLAIN.message],
  ])('a refusal of %s reaches the page as an Error in the words of the wallet', async (_name, type, put, words) => {
    put();
    const service = makeService();
    const err = await firstValueFrom(service.connectWallet(type)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRequestError);
    const { message, walletMessage, declined, code } = err as WalletRequestError;
    expect({ message, walletMessage, declined, code }).toEqual({ message: words, walletMessage: words, declined: true, code: 4001 });
    expect(service.connectedWallet$.getValue()).toBeNull();
  });

  it('an Error of the wallet keeps its text and is the cause', async () => {
    const own = new Error('Request timed out');
    install('LeatherProvider', { request: rejecting(own) });
    await expect(firstValueFrom(makeService().connectWallet(KnownOrdinalWalletType.leather))).rejects.toMatchObject({
      name: 'WalletRequestError', message: 'Request timed out', walletMessage: 'Request timed out', declined: false, cause: own,
    });
  });

  it('CAT-21 wallet without its provider ends in an error of the Observable', async () => {
    const connecting = makeService().connectWallet(KnownOrdinalWalletType.cat21wallet);
    await expect(firstValueFrom(connecting)).rejects.toThrow('CAT-21 wallet provider not present');
  });
});
