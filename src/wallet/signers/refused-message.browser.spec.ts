/**
 * @test-kind unit
 * Real:   the signMessage of every signer that has one, sats-connect's `request` for Xverse
 * Faked:  the provider each wallet puts on the page; it answers with a refusal
 * Proves: whichever wallet refuses to sign a message, the caller hears whether the person declined, and the
 *         wallet's own words apart from the text for the log
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Network } from '../../network.js';
import { WalletRequestError } from '../wallet-error.js';
import type { WalletSigner } from '../wallet.service.types.js';
import { cat21walletSigner } from './cat21wallet.signer.js';
import { leatherSigner } from './leather.signer.js';
import { okxSigner } from './okx.signer.js';
import { unisatSigner } from './unisat.signer.js';
import { xverseSigner } from './xverse.signer.js';

interface Refusal { code?: number; message?: string }

const rejects = (answer: unknown) => async () => { throw answer; };
const rpc = (error: Refusal) => ({ jsonrpc: '2.0', id: 'x', error });
const page = window as unknown as Record<string, unknown>;

/** How each wallet hands a refusal to the page (docs/wallet-providers-mapping.md, ERR-01, ERR-02, ERR-04), and its code for a user rejection. */
const WALLETS: Array<{ name: string; signer: WalletSigner; key: string; provider: (refusal: Refusal) => unknown; rejection: number }> = [
  { name: 'Xverse', signer: xverseSigner, key: 'BitcoinProvider', provider: (r) => ({ request: async () => rpc(r) }), rejection: -32000 },
  { name: 'Leather', signer: leatherSigner, key: 'LeatherProvider', provider: (r) => ({ request: rejects(rpc(r)) }), rejection: 4001 },
  { name: 'Cat21 Wallet', signer: cat21walletSigner, key: 'Cat21Provider', provider: (r) => ({ isCat21: true, request: rejects(rpc(r)) }), rejection: 4001 },
  { name: 'Unisat', signer: unisatSigner, key: 'unisat', provider: (r) => ({ signMessage: rejects(r) }), rejection: 4001 },
  { name: 'OKX', signer: okxSigner, key: 'okxwallet', provider: (r) => ({ bitcoin: { signMessage: rejects(r) } }), rejection: 4001 },
];

describe.each(WALLETS)('$name refuses to sign a message', ({ signer, key, provider, rejection }) => {
  afterEach(() => { delete page[key]; });

  async function refused(refusal: Refusal) {
    page[key] = provider(refusal);
    const err = await firstValueFrom(signer.signMessage({ address: 'bc1pordinals', message: 'hello', network: Network.Mainnet }))
      .then(() => null, (e: unknown) => e as WalletRequestError);
    expect(err).toBeInstanceOf(WalletRequestError);
    return { code: err!.code, declined: err!.declined, walletMessage: err!.walletMessage };
  }

  it('declined, with words', async () => {
    expect(await refused({ code: rejection, message: 'User rejected request' })).toEqual({ code: rejection, declined: true, walletMessage: 'User rejected request' });
  });

  it('declined, with its code alone', async () => {
    expect(await refused({ code: rejection, message: '' })).toEqual({ code: rejection, declined: true, walletMessage: null });
  });

  it('another reason: not called declined', async () => {
    expect(await refused({ code: -32603, message: 'Wallet is locked' })).toEqual({ code: -32603, declined: false, walletMessage: 'Wallet is locked' });
  });

  it('another code without words: not called declined, and no words are made up', async () => {
    expect(await refused({ code: -32603, message: '' })).toEqual({ code: -32603, declined: false, walletMessage: null });
  });
});
