import { from, map, Observable } from 'rxjs';

import { Network } from '../../network.js';
import { toRegtestWalletInfo } from '../network-address-shim.js';
import {
  findWizzProvider,
  isWizzInstalled,
  wizzBasicInfoToWalletInfo,
} from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, WalletConnector, WalletInfo, WindowLike } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { firstAccountOrThrow, UnisatFamilyProviderApi } from './injected-provider-api.js';
import { askWallet } from '../connect-failure.js';


async function getBasicWizzInfo(): Promise<{ address: string; publicKey: string }> {
  const wizz = findWizzProvider<UnisatFamilyProviderApi>(window as unknown as WindowLike);
  if (!wizz) throw new Error('Wizz provider not present (window.wizz / window.atom undefined)');
  await askWallet(() => wizz.requestAccounts());
  const address = firstAccountOrThrow(await askWallet(() => wizz.getAccounts()), 'Wizz');
  const publicKey = await askWallet(() => wizz.getPublicKey());
  return { address, publicKey };
}


/**
 * Wizz — `window.wizz.*` (also injected as `window.atom` for legacy
 * Atom Wallet compatibility; both reference the same provider).
 *
 * Wizz is a Unisat fork: same getAccounts/getPublicKey/signPsbt
 * shape, same single-address constraint, same EIP-1193-ish event
 * surface (accountsChanged / networkChanged). The "Unisat is NOT
 * safe for cat sats" warning applies here too — one address for
 * both payments and ordinals.
 */
export const wizzConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.wizz,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.wizz],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isWizzInstalled(win);
  },

  connect(network: Network): Observable<WalletInfo> {
    return from(getBasicWizzInfo()).pipe(
      map(({ address, publicKey }) => wizzBasicInfoToWalletInfo(address, publicKey)),
      map(info => network === Network.Regtest ? toRegtestWalletInfo(info) : info),
    );
  },

  onAccountChange(handler: () => void): () => void {
    const wizz = findWizzProvider<UnisatFamilyProviderApi>(window as unknown as WindowLike);
    if (!wizz?.on || !wizz.removeListener) return () => undefined;
    wizz.on('accountsChanged', handler);
    wizz.on('networkChanged', handler);
    return () => {
      wizz.removeListener!('accountsChanged', handler);
      wizz.removeListener!('networkChanged', handler);
    };
  },
};
