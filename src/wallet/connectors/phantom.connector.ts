import { from, map, Observable } from 'rxjs';

import { Network } from '../../network.js';
import {
  isPhantomInstalled,
  parsePhantomAddressResponse,
  PhantomBtcAddress,
} from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, WalletConnector, WalletInfo, WindowLike } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { askWallet } from '../connect-failure.js';


interface PhantomBtcApi {
  requestAccounts(): Promise<PhantomBtcAddress[]>;
  on?(event: 'accountsChanged' | 'networkChanged', handler: () => void): void;
  removeListener?(event: 'accountsChanged' | 'networkChanged', handler: () => void): void;
}


/**
 * Phantom — `window.phantom.bitcoin.requestAccounts()` returns an
 * array of `{address, publicKey, addressType, purpose}` entries.
 * `addressType` values are p2tr / p2wpkh / p2sh / p2pkh (the
 * `bip122_` prefix is stripped by the in-page provider).
 *
 * Disassembly of v26.14.0 + v26.16.0 (iters 47-83) confirmed the
 * current Chrome Web Store extension ships btc.js dormant: the SW
 * has zero `btc_*` handlers and the conditional content-script
 * registrar lacks a Bitcoin case. So `window.phantom.bitcoin` is
 * absent on the desktop extension and `isPhantomInstalled` returns
 * false there — the connector simply doesn't surface as installed,
 * no special-casing required.
 *
 * Phantom's docs mark the provider deprecated ("The window.phantom.bitcoin
 * provider has been deprecated.", docs.phantom.com/bitcoin/sending-a-
 * transaction). Where `window.phantom.bitcoin` is still injected (the
 * mobile in-app browser), this connector picks the wallet up like any
 * other. Detect-by-signature is the single source of truth: we don't
 * pre-judge platforms.
 */
export const phantomConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.phantom,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.phantom],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isPhantomInstalled(win);
  },

  connect(_network: Network): Observable<WalletInfo> {
    return from(askWallet(async () => (window as unknown as { phantom: { bitcoin: PhantomBtcApi } }).phantom.bitcoin.requestAccounts())).pipe(
      map(addresses => parsePhantomAddressResponse(addresses)),
    );
  },

  /**
   * Phantom 26.16.0's `btc.js` emits `accountsChanged` and no network event
   * (the string `networkChanged` does not occur in it), so the
   * `networkChanged` subscription is kept for a build that adds it and does
   * not fire today. Desktop ships btc.js dormant, so detect returns false
   * there and this never runs. Safe no-op when `.on` is absent.
   */
  onAccountChange(handler: () => void): () => void {
    const phantomBtc = (window as unknown as { phantom?: { bitcoin?: PhantomBtcApi } }).phantom?.bitcoin;
    if (!phantomBtc?.on || !phantomBtc.removeListener) return () => undefined;
    phantomBtc.on('accountsChanged', handler);
    phantomBtc.on('networkChanged', handler);
    return () => {
      phantomBtc.removeListener!('accountsChanged', handler);
      phantomBtc.removeListener!('networkChanged', handler);
    };
  },
};
