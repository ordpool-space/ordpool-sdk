import { from, map, Observable } from 'rxjs';

import { firstAccountOrThrow } from './injected-provider-api.js';
import { Network } from '../../network.js';
import { toRegtestWalletInfo } from '../network-address-shim.js';
import {
  isOkxInstalled,
  okxBasicInfoToWalletInfo,
} from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, WalletConnector, WalletInfo, WindowLike } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { askWallet } from '../connect-failure.js';


interface OkxBtcApi {
  requestAccounts(): Promise<unknown>;
  getAccounts(): Promise<string[]>;
  getPublicKey(): Promise<string>;
  on?(event: 'accountChanged' | 'networkChanged', handler: () => void): void;
  removeListener?(event: 'accountChanged' | 'networkChanged', handler: () => void): void;
}

async function getBasicOkxInfo(): Promise<{ address: string; publicKey: string }> {
  const okxBtc = (window as unknown as { okxwallet: { bitcoin: OkxBtcApi } }).okxwallet.bitcoin;
  await askWallet(() => okxBtc.requestAccounts());
  const address = firstAccountOrThrow(await askWallet(() => okxBtc.getAccounts()), 'OKX');
  const publicKey = await askWallet(() => okxBtc.getPublicKey());
  return { address, publicKey };
}


/**
 * OKX — `window.okxwallet.bitcoin.*` (the BTC sub-provider of OKX's
 * multi-chain wallet).
 *
 * Single-address contract per active type (BIP-84 / 49 / 86 / 44 —
 * user picks one in OKX settings, and that becomes the active
 * `bitcoin` provider's address). Same "NOT safe for cat sats"
 * caveat as Unisat / Wizz because both ordinals and payment lanes
 * come from the one address.
 *
 * Event surface: OKX exposes `accountChanged` (singular — different
 * from Unisat's plural) and `networkChanged` on the BTC sub-
 * provider. We fan both into the single `onAccountChange` callback.
 */
export const okxConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.okx,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.okx],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isOkxInstalled(win);
  },

  connect(network: Network): Observable<WalletInfo> {
    return from(getBasicOkxInfo()).pipe(
      map(({ address, publicKey }) => okxBasicInfoToWalletInfo(address, publicKey)),
      map(info => network === Network.Regtest ? toRegtestWalletInfo(info) : info),
    );
  },

  onAccountChange(handler: () => void): () => void {
    const okxBtc = (window as unknown as { okxwallet?: { bitcoin?: OkxBtcApi } }).okxwallet?.bitcoin;
    if (!okxBtc?.on || !okxBtc.removeListener) return () => undefined;
    okxBtc.on('accountChanged', handler);
    okxBtc.on('networkChanged', handler);
    return () => {
      okxBtc.removeListener!('accountChanged', handler);
      okxBtc.removeListener!('networkChanged', handler);
    };
  },
};
