import { KnownOrdinalWalletType, WalletSigner, WindowLike } from '../wallet.service.types.js';
import { findWizzProvider } from '../wallet.service.helper.js';
import { retryFastRejectionOnce } from './fast-rejection-retry.js';
import { makeUnisatFamilySigner, UnisatFamilyRpc } from './unisat-family-signer.helper.js';
import { unsupportedSignMessage } from './unsupported-sign-message.js';


/**
 * Wizz: `window.wizz.signPsbt(hex, {autoFinalized: false})`.
 *
 * Wizz is a fork of UniSat (formerly Atom Wallet) and exposes the same
 * provider contract, so it rides the shared UniSat-family signer. Per the
 * SDK-wide "WE broadcast" convention we SKIP `pushPsbt` (Wizz's vendor
 * backend) and broadcast via the caller's callback.
 *
 * Wizz also injects itself as `window.atom` (legacy Atom namespace) for
 * backwards compatibility; both bindings reference the same provider via
 * Proxy. `findWizzProvider` resolves it, as detection does.
 *
 * A refusal that arrives faster than a person can react is sent once more
 * (`retryFastRejectionOnce`): Wizz can close its own approval window for the
 * second of two back-to-back requests and report that as a user rejection.
 * Only Wizz gets this; on any other wallet a fast refusal is the wallet's
 * answer and stays visible.
 */
export const wizzSigner: WalletSigner = makeUnisatFamilySigner({
  walletType: KnownOrdinalWalletType.wizz,
  getProvider: () => {
    const wizz = findWizzProvider<UnisatFamilyRpc>(window as unknown as WindowLike);
    if (!wizz) throw new Error('Wizz provider not present (window.wizz / window.atom undefined)');
    return {
      signPsbt: (psbtHex, options) =>
        retryFastRejectionOnce(() => wizz.signPsbt(psbtHex, options), { walletName: 'wizz.signer' }),
    };
  },
  shimWalletAddress: true,
  signMessage: unsupportedSignMessage('Wizz'),
});
