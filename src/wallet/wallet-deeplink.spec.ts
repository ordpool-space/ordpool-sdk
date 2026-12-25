import { describe, expect, it } from '@jest/globals';

import { KnownOrdinalWalletType } from './wallet.service.types.js';
import { walletInAppBrowserDeepLink } from './wallet-deeplink.js';

describe('walletInAppBrowserDeepLink', () => {

  it('Xverse: verified Universal/App Link with the browser param', () => {
    expect(walletInAppBrowserDeepLink(KnownOrdinalWalletType.xverse, 'https://cat21.space/cat/0'))
      .toBe('https://connect.xverse.app/browser?url=https%3A%2F%2Fcat21.space%2Fcat%2F0');
  });

  it.each(['https://cat21.space/cat/0', 'https://cat21.space/?a=1&url=https://other.example/x', 'https://cat21.space/a%20b?q=ä#part'])(
    'Xverse: %s arrives whole, as the only value', (target) => {
      const link = new URL(walletInAppBrowserDeepLink(KnownOrdinalWalletType.xverse, target)!);
      expect({ page: link.origin + link.pathname, params: [...link.searchParams], hash: link.hash })
        .toEqual({ page: 'https://connect.xverse.app/browser', params: [['url', target]], hash: '' });
    });

  it('returns null for every wallet without a docs-verified scheme', () => {
    for (const w of [
      KnownOrdinalWalletType.okx,
      KnownOrdinalWalletType.binance,
      KnownOrdinalWalletType.phantom,
      KnownOrdinalWalletType.unisat,
      KnownOrdinalWalletType.leather,
      KnownOrdinalWalletType.wizz,
      KnownOrdinalWalletType.alby,
      KnownOrdinalWalletType.cat21wallet,
      KnownOrdinalWalletType.xpub,
    ]) {
      expect(walletInAppBrowserDeepLink(w, 'https://cat21.space/cat/0')).toBeNull();
    }
  });
});
