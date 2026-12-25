import { from, map, Observable, throwError } from 'rxjs';

import { Network, toLeatherNetworkString } from '../../network.js';
import {
  findCat21WalletProvider,
  isCat21WalletInstalled,
  parseLeatherAddressResponse,
} from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, LeatherAddressResponse, WalletConnector, WalletInfo, WindowLike } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { askWallet } from '../connect-failure.js';


/**
 * CAT-21 wallet — `window.Cat21Provider.request('getAddresses')`.
 *
 * CAT-21 wallet is our own Bitcoin-L1 wallet, forked from Leather.
 * The wire protocol for the Bitcoin RPC subset (`getAddresses`,
 * `signPsbt`, `signMessage`, `sendTransfer`, `getInfo`,
 * `supportedMethods`, `open`) is identical to Leather's, so the
 * response parser is shared.
 *
 * Discovery rules per the wallet's INTEGRATION-ORDPOOL-SDK.md
 * contract:
 *   - `window.Cat21Provider` is ALWAYS present when CAT-21 wallet
 *     is installed.
 *   - The provider self-identifies with `isCat21: true`. Branch
 *     on this for positive identification, NOT on `isLeather`
 *     (which would also match real Leather).
 *   - The wallet politely backfills `window.LeatherProvider` only
 *     when real Leather is NOT installed; `isLeatherInstalled`
 *     filters out `isCat21` providers so the picker shows each
 *     wallet exactly once.
 *   - WBIP004 backup discovery: `window.btc_providers[]` carries a
 *     `{ id: 'Cat21Provider' }` entry.
 *
 * Stacks methods (`stx_*`) are not registered by the wallet — they
 * return `METHOD_NOT_FOUND`, not a hang. CAT-21 wallet is BTC L1
 * mainnet only per the wallet's ADR-7.
 */
export const cat21walletConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.cat21wallet,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.cat21wallet],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isCat21WalletInstalled(win);
  },

  connect(network: Network): Observable<WalletInfo> {
    const provider = findCat21WalletProvider(window as unknown as WindowLike);
    if (!provider) {
      return throwError(() => new Error('CAT-21 wallet provider not present (window.Cat21Provider undefined or missing isCat21:true marker)'));
    }
    // CAT-21 wallet's `getAddresses` honors a `network` parameter
    // (handler at `apps/extension/src/background/messaging/rpc-methods/
    // get-addresses.ts:22-24` forwards it as a URL param to the
    // confirmation popup, which then derives addresses for the
    // requested network). Without it, the popup defaults to whatever
    // the wallet is currently set to in its UI (typically mainnet),
    // which means a dapp on regtest can't drive a cleanly-signed
    // PSBT against bcrt1q addresses. Passing the network here closes
    // that gap so the consumer mint flow works on regtest without a
    // separate `deriveRegtestAddresses` step in the harness.
    const walletNetwork = toLeatherNetworkString(network);
    return from(
      askWallet(() => provider.request('getAddresses', { network: walletNetwork }) as Promise<LeatherAddressResponse>),
    ).pipe(
      map(resp => {
        const info = parseLeatherAddressResponse(resp);
        // Stamp our own wallet type so consumers branch on CAT-21
        // wallet rather than mistaking us for Leather (the parser
        // sets `type: leather` because it's shared with the
        // Leather connector).
        return { ...info, type: KnownOrdinalWalletType.cat21wallet };
      }),
    );
  },
};
