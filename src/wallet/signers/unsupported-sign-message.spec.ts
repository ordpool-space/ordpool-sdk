import { describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Network } from '../../network.js';
import { albySigner } from './alby.signer.js';
import { binanceSigner } from './binance.signer.js';
import { phantomSigner } from './phantom.signer.js';
import { psbtExportSigner } from './psbt-export.signer.js';
import { unsupportedSignMessage } from './unsupported-sign-message.js';
import { wizzSigner } from './wizz.signer.js';
import { WalletCapability, walletsSupporting } from '../wallet-capabilities.js';

describe('unsupportedSignMessage — shared "wallet cannot sign a BIP-322 message yet" stub', () => {

  const args = { address: 'bc1p-x', message: 'hi', network: Network.Mainnet };

  it('emits an observable error naming the wallet in the message', async () => {
    const impl = unsupportedSignMessage('MyWallet');
    let caught: Error | null = null;
    try {
      await firstValueFrom(impl(args));
    } catch (e) {
      caught = e as Error;
    }
    expect(caught).not.toBeNull();
    expect(caught!.message).toContain('MyWallet');
    expect(caught!.message).toContain('BIP-322');
  });

  it('recommends the wallets that DO support signMessage today', async () => {
    const impl = unsupportedSignMessage('X');
    let caught: Error | null = null;
    try {
      await firstValueFrom(impl(args));
    } catch (e) {
      caught = e as Error;
    }
    // The error surfaces to the seller in a "connect a supported wallet"
    // banner; make sure it names the alternatives we actually have.
    // The list comes from the capability matrix, never a copy of it.
    const supported = walletsSupporting(WalletCapability.SignMessage).map((e) => e.label);
    expect(supported.length).toBeGreaterThan(1);
    expect(caught!.message).toContain(`Use ${supported.slice(0, -1).join(', ')} or ${supported.at(-1)} to list`);
  });

  // Every stubbed signer's signMessage errors with a wallet-name-carrying
  // message. Pins the "you can still see this wallet in the picker for
  // other cat flows, you just can't list on the orderbook yet" contract.
  it.each([
    ['alby', albySigner, 'Alby'],
    ['binance', binanceSigner, 'Binance'],
    ['phantom', phantomSigner, 'Phantom'],
    ['wizz', wizzSigner, 'Wizz'],
    ['psbt-export', psbtExportSigner, 'PSBT-export (watch-only)'],
  ])('%s signMessage errors with a wallet-named message', async (_label, signer, expectedName) => {
    let caught: Error | null = null;
    try {
      await firstValueFrom(signer.signMessage(args));
    } catch (e) {
      caught = e as Error;
    }
    expect(caught).not.toBeNull();
    expect(caught!.message).toContain(expectedName);
  });
});
