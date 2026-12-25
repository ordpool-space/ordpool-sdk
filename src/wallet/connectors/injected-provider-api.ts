import { WalletConnectError } from '../connect-failure.js';

/**
 * The EIP-1193-ish account / network change events every injected Bitcoin
 * provider in the UniSat family exposes. Both axes fan into the single
 * `onAccountChange` callback, so a connector listens to both and cares about
 * neither individually.
 */
export interface InjectedProviderEvents {
  on?(event: 'accountsChanged' | 'networkChanged', handler: () => void): void;
  removeListener?(event: 'accountsChanged' | 'networkChanged', handler: () => void): void;
}

/**
 * The UniSat-family provider RPC. UniSat and its fork Wizz expose it
 * identically; Binance exposes a near-variant (see its connector) and so keeps
 * its own declaration extending `InjectedProviderEvents`.
 */
export interface UnisatFamilyProviderApi extends InjectedProviderEvents {
  requestAccounts(): Promise<unknown>;
  getAccounts(): Promise<string[]>;
  getPublicKey(): Promise<string>;
}

/**
 * The first account of a UniSat-family `getAccounts()` answer. UniSat answers
 * `[]` without a permission (`controller.ts:47-54`), OKX without a selected
 * account; a connect must fail then instead of building a `WalletInfo` with
 * undefined addresses.
 */
export function firstAccountOrThrow(accounts: readonly string[] | undefined, walletLabel: string): string {
  const [address] = accounts ?? [];
  if (!address) {
    throw new WalletConnectError(`${walletLabel} returned no accounts (wallet locked or request declined)`);
  }
  return address;
}
