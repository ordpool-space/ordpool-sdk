import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of, throwError } from 'rxjs';

import { Network } from '../../network.js';

jest.mock('../psbt-extract', () => ({
  broadcastSignedPsbt: jest.fn(() => of({ txId: 'TXID-FROM-BROADCAST' })),
}));
import { broadcastSignedPsbt } from '../psbt-extract.js';

import { unisatSigner } from './unisat.signer.js';


describe('unisatSigner.signSingleFundingInput', () => {

  let signPsbtMock: jest.Mock;
  const broadcastSignedPsbtMock = broadcastSignedPsbt as unknown as jest.Mock;

  beforeEach(() => {
    signPsbtMock = jest.fn();
    (window as unknown as { unisat: { signPsbt: jest.Mock } }).unisat = {
      signPsbt: signPsbtMock,
    };
    broadcastSignedPsbtMock.mockReset();
    broadcastSignedPsbtMock.mockReturnValue(of({ txId: 'TXID-FROM-BROADCAST' }));
  });

  afterEach(() => {
    delete (window as unknown as { unisat?: unknown }).unisat;
  });

  it('asks unisat.signPsbt with autoFinalized:false and hands the decoded PSBT to the shared broadcast helper', async () => {
    const unsignedBytes = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01]);
    signPsbtMock.mockResolvedValue('70736274ff01' as never);

    const input = {
      psbtBytes: unsignedBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: ((_rawTxHex: string) => of('UNUSED')) as never,
    };
    const result = await firstValueFrom(unisatSigner.signSingleFundingInput(input));

    expect(signPsbtMock).toHaveBeenCalledTimes(1);
    // toSignInputs is now always passed (address filter tells Unisat
    // exactly which input+key to sign — required so cross-network
    // regtest PSBTs surface the sign popup). Without paymentPublicKey
    // in the input, walletSidePaymentAddress returns paymentAddress
    // unchanged (backwards-compat).
    expect(signPsbtMock).toHaveBeenCalledWith(hex.encode(unsignedBytes), {
      autoFinalized: false,
      toSignInputs: [{ index: 0, address: 'bc1qpayment' }],
    });

    expect(broadcastSignedPsbtMock).toHaveBeenCalledTimes(1);
    expect(broadcastSignedPsbtMock).toHaveBeenCalledWith(input, hex.decode('70736274ff01'));

    expect(result).toEqual({ txId: 'TXID-FROM-BROADCAST' });
  });

  it('signTransfer: cat input at ordinalsAddress (index 0) + N funding inputs at paymentAddress (indexes 1..N), all SIGHASH_ALL', async () => {
    const unsignedBytes = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01]);
    signPsbtMock.mockResolvedValue('70736274ff01' as never);

    const input = {
      psbtBytes: unsignedBytes,
      ordinalsAddress: 'bc1pordinals',
      paymentAddress: 'bc1qpayment',
      fundingInputCount: 2,
      network: Network.Mainnet,
      broadcast: ((_rawTxHex: string) => of('UNUSED')) as never,
    };
    await firstValueFrom(unisatSigner.signTransfer(input));

    expect(signPsbtMock).toHaveBeenCalledWith(hex.encode(unsignedBytes), {
      autoFinalized: false,
      toSignInputs: [
        // Taproot ordinals input: whitelist DEFAULT (0x00) + ALL (0x01), since
        // a Taproot key-path input is commonly encoded SIGHASH_DEFAULT.
        { index: 0, address: 'bc1pordinals', sighashTypes: [btc.SigHash.DEFAULT, btc.SigHash.ALL] },
        // P2WPKH payment inputs: exactly ALL (0x00 is Taproot-only).
        { index: 1, address: 'bc1qpayment', sighashTypes: [btc.SigHash.ALL] },
        { index: 2, address: 'bc1qpayment', sighashTypes: [btc.SigHash.ALL] },
      ],
    });
  });

  it('signPaddedSatCommit with a satSource: payment inputs 0 and 2, the ordinals input 1', async () => {
    const unsignedBytes = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01]);
    signPsbtMock.mockResolvedValue('70736274ff01' as never);
    await firstValueFrom(unisatSigner.signPaddedSatCommit({
      psbtBytes: unsignedBytes,
      paymentAddress: 'bc1qpayment',
      ordinalsAddress: 'bc1pordinals',
      network: Network.Mainnet,
      broadcast: ((_rawTxHex: string) => of('UNUSED')) as never,
    }));
    expect(signPsbtMock).toHaveBeenCalledWith(hex.encode(unsignedBytes), {
      autoFinalized: false,
      toSignInputs: [
        { index: 0, address: 'bc1qpayment', sighashTypes: [btc.SigHash.ALL] },
        { index: 2, address: 'bc1qpayment', sighashTypes: [btc.SigHash.ALL] },
        { index: 1, address: 'bc1pordinals', sighashTypes: [btc.SigHash.DEFAULT, btc.SigHash.ALL] },
      ],
    });
  });

  it('when signPsbt rejects, propagates the error and never reaches the broadcast helper', async () => {
    signPsbtMock.mockRejectedValue(new Error('user rejected') as never);

    const result$ = unisatSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow('user rejected');
    expect(broadcastSignedPsbtMock).toHaveBeenCalledTimes(0);
  });

  // The one resend of a refusal faster than a person can react belongs to the
  // Wizz adapter alone (wizz.signer.browser.spec.ts). On UniSat a refusal at
  // once is UniSat's answer, so it reaches the caller after a single request.
  it('a refusal that arrives at once is not sent again: one request, the refusal reaches the caller', async () => {
    signPsbtMock
      .mockImplementationOnce(() => Promise.reject({ code: 4001, message: 'User rejected the request.' }))
      .mockImplementationOnce(() => Promise.resolve('70736274ff01'));

    const err = await firstValueFrom(unisatSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    })).then(() => null, (e: unknown) => e);

    expect([(err as Error).message, signPsbtMock.mock.calls.length]).toEqual(['User rejected the request.', 1]);
  });

  it('when broadcastSignedPsbt errors (mempool rejected), the adapter propagates the error', async () => {
    signPsbtMock.mockResolvedValue('70736274ff01' as never);
    broadcastSignedPsbtMock.mockReturnValue(throwError(() => new Error('txn-mempool-conflict')));

    const result$ = unisatSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow('txn-mempool-conflict');
  });
});

describe('unisatSigner.signMessage', () => {

  afterEach(() => {
    delete (window as unknown as { unisat?: unknown }).unisat;
  });

  it("signs via unisat.signMessage(msg, 'bip322-simple') — the positional type string, NOT ecdsa — and returns the witness verbatim", async () => {
    const signMessageMock = jest.fn(async (_message: string, _type: string) => 'BASE64_BIP322_WITNESS');
    (window as unknown as { unisat: unknown }).unisat = { signMessage: signMessageMock };

    const result = await firstValueFrom(unisatSigner.signMessage({
      address: 'bc1pordinals',
      message: 'ordpool sign-message',
      network: Network.Mainnet,
    }));

    expect(signMessageMock).toHaveBeenCalledTimes(1);
    expect(signMessageMock).toHaveBeenCalledWith('ordpool sign-message', 'bip322-simple');
    expect(result).toEqual({ signature: 'BASE64_BIP322_WITNESS' });
  });
});
