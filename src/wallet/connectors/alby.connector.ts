import { from, map, Observable } from 'rxjs';

import { Network } from '../../network.js';
import { isAlbyInstalled } from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, WalletConnector, WalletInfo, WindowLike } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { askWallet, WalletConnectError } from '../connect-failure.js';


interface WebBtcApi {
  enable?(): Promise<void>;
  getAddress(): Promise<{ address: string; publicKey: string } | string>;
}

/**
 * The page-level `window.webbtc` instance (Alby v3.14.2
 * `src/extension/inpage-script/index.js:14`). Alby's content script emits
 * `accountChanged` on THIS instance only (`webbtc.js:30-37`, inpage
 * `index.js:24-27,136-139`), not on `window.alby.webbtc`, and `on`/`off`
 * throw until this instance has been enabled (`providerBase.ts:17-21,33-41`).
 */
interface WebBtcEvents {
  enable(): Promise<void>;
  on(event: 'accountChanged', handler: () => void): void;
  off(event: 'accountChanged', handler: () => void): void;
}

interface AlbyApi {
  enable(): Promise<void>;
  webbtc?: WebBtcApi;
}


/**
 * Alby — `window.alby.enable()` + WebBTC sub-provider at
 * `alby.webbtc.getAddress()`.
 *
 * Verified against background.bundle.js v3.14.2: alby's sub-providers are
 * `webbtc` / `webln` / `nostr` / `liquid`. Methods live on the prototype:
 * webbtc has `getInfo`, `signPsbt`, `getAddress`, `sendTransaction`,
 * `request`. There is no `alby.getBitcoin()` and no top-level
 * `alby.getInfo()`.
 *
 * The address is Alby's on-chain Taproot address (m/86'/0'/0'/0/0 on
 * mainnet, m/86'/1'/0'/0/0 on regtest/testnet) from the user's BIP-39
 * mnemonic. When `getAddress` fails (the user declined the prompt, or the
 * account has no on-chain backend) connect fails with Alby's own error: a
 * Lightning address or node alias is not a Bitcoin address and is never
 * published as one.
 *
 * Detection needs `window.alby` itself: `window.webln` is the WebLN
 * standard every Lightning wallet injects, and connect calls `window.alby`.
 */
export const albyConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.alby,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.alby],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isAlbyInstalled(win);
  },

  connect(_network: Network): Observable<WalletInfo> {
    const alby = (window as unknown as { alby: AlbyApi }).alby;
    const p = (async () => {
      await askWallet(() => alby.enable());
      if (!alby.webbtc) {
        throw new Error('Alby has no Bitcoin provider (window.alby.webbtc)');
      }
      const { webbtc } = alby;
      const res = await askWallet(async () => {
        await webbtc.enable?.();
        return webbtc.getAddress();
      });
      const address = typeof res === 'string' ? res : res?.address ?? '';
      const publicKey = typeof res === 'string' ? '' : res?.publicKey ?? '';
      if (!address) {
        throw new WalletConnectError('Alby returned no Bitcoin address');
      }
      return {
        type: KnownOrdinalWalletType.alby,
        ordinalsAddress:   address,
        ordinalsPublicKey: publicKey,
        paymentAddress:    address,
        paymentPublicKey:  publicKey,
        signingSupported:  true,
      };
    })();
    return from(p).pipe(map(info => info as WalletInfo));
  },

  onAccountChange(handler: () => void): () => void {
    const webbtc = (window as unknown as { webbtc?: WebBtcEvents }).webbtc;
    if (!webbtc?.enable || !webbtc.on || !webbtc.off) return () => undefined;
    let subscribed = false;
    let cancelled = false;
    webbtc.enable().then(() => {
      if (cancelled) return;
      webbtc.on('accountChanged', handler);
      subscribed = true;
    }).catch((err: unknown) => {
      console.error('Alby: account-change events unavailable, window.webbtc.enable() failed', err);
    });
    return () => {
      cancelled = true;
      if (subscribed) webbtc.off('accountChanged', handler);
    };
  },
};
