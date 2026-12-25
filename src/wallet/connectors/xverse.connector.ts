import { Observable } from 'rxjs';
import { addListener, AddressPurpose, getAddress } from 'sats-connect';

import { Network, toBitcoinNetworkType } from '../../network.js';
import {
  isXverseInstalled,
  parseXverseAddressResponse,
} from '../wallet.service.helper.js';
import { KnownOrdinalWalletType, WalletConnector, WalletInfo, WindowLike, XverseAddressResponse } from '../wallet.service.types.js';
import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { captureXverseFailure } from '../xverse-legacy-failure.js';


/**
 * Xverse — sats-connect v1 transport.
 *
 * Namespace: `window.XverseProviders.BitcoinProvider`. We invoke it
 * through sats-connect's `getAddress`, which resolves the provider as
 * `getProvider?.() || window.XverseProviders?.BitcoinProvider ||
 * window.BitcoinProvider` (`@sats-connect/core` 0.10.0
 * `getProviderOrThrow`); it never reads `window.btc_providers[]`.
 * `captureXverseFailure` hands it the same provider.
 *
 * sats-connect marks `getAddress` `@deprecated Use request() instead`;
 * connect still uses it, the signer uses `request` for every operation
 * except the single-funding-input mint.
 */
export const xverseConnector: WalletConnector = {
  providerId: KnownOrdinalWalletType.xverse,
  wallet: KnownOrdinalWallets[KnownOrdinalWalletType.xverse],
  signingSupported: true,

  detect(win: WindowLike | undefined): boolean {
    return isXverseInstalled(win);
  },

  connect(network: Network): Observable<WalletInfo> {
    return new Observable<WalletInfo>((observer) => {
      const capture = captureXverseFailure();
      getAddress({
        getProvider: capture.getProvider as Parameters<typeof getAddress>[0]['getProvider'],
        payload: {
          purposes: [AddressPurpose.Ordinals, AddressPurpose.Payment],
          message: 'Please share your address for receiving Ordinals and payments.',
          network: {
            // sats-connect's BitcoinNetworkType is structurally identical
            // to ours (the same wire-protocol strings), but TS 5.7+ treats
            // them as distinct types because they're declared in different
            // modules. Our `network.ts` deliberately doesn't import from
            // sats-connect (it would drag axios into the /core bundle); the
            // runtime strings agree exactly. Cast at the boundary.
            type: toBitcoinNetworkType(network) as unknown as Parameters<typeof getAddress>[0]['payload']['network']['type'],
          },
        },
        onFinish: (response) => {
          try {
            observer.next(parseXverseAddressResponse(response as XverseAddressResponse));
            observer.complete();
          } catch (error) {
            observer.error(error);
          }
        },
        onCancel: () => {
          observer.error(capture.failure());
        },
        // Rejects without a callback when no Xverse provider is on the page.
      }).catch((error: unknown) => observer.error(error));
    });
  },

  /**
   * sats-connect v4+ exposes three event types: `accountChange`,
   * `networkChange`, `disconnect`. All three indicate "the cached
   * WalletInfo is no longer authoritative" — fan into one callback.
   *
   * `addListener` returns an unsubscribe `() => void` directly per
   * sats-connect's API. For a provider without the listener API it logs
   * and returns a no-op itself; it throws only when no provider is
   * present at all, which the catch below turns into a no-op.
   */
  onAccountChange(handler: () => void): () => void {
    const unsubscribes: Array<() => void> = [];
    try {
      unsubscribes.push(addListener('accountChange', () => handler()));
      unsubscribes.push(addListener('networkChange', () => handler()));
      unsubscribes.push(addListener('disconnect', () => handler()));
    } catch {
      // Older sats-connect or pre-v4 wallet build: no event surface.
      // Consumers should re-call connect() at sign-time as the fallback.
      return () => undefined;
    }
    return () => unsubscribes.forEach(u => u());
  },
};
