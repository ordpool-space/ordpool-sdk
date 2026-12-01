import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { hex } from '@scure/base';
import { firstValueFrom, of, throwError } from 'rxjs';

import { Network } from '../../network.js';

jest.mock('../psbt-extract', () => ({
  broadcastSignedPsbt: jest.fn(() => of({ txId: 'TXID-FROM-BROADCAST' })),
}));
import { broadcastSignedPsbt } from '../psbt-extract.js';

import { WalletRequestError } from '../wallet-error.js';
import { wizzSigner } from './wizz.signer.js';


describe('wizzSigner.signSingleFundingInput', () => {

  let signPsbtMock: jest.Mock;
  const broadcastSignedPsbtMock = broadcastSignedPsbt as unknown as jest.Mock;

  beforeEach(() => {
    signPsbtMock = jest.fn();
    (window as unknown as { wizz: { signPsbt: jest.Mock } }).wizz = {
      signPsbt: signPsbtMock,
    };
    broadcastSignedPsbtMock.mockReset();
    broadcastSignedPsbtMock.mockReturnValue(of({ txId: 'TXID-FROM-BROADCAST' }));
  });

  afterEach(() => {
    delete (window as unknown as { wizz?: unknown }).wizz;
  });

  it('asks wizz.signPsbt with autoFinalized:false and hands the decoded PSBT to the shared broadcast helper', async () => {
    const unsignedBytes = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01]);
    signPsbtMock.mockResolvedValue('70736274ff01' as never);

    const input = {
      psbtBytes: unsignedBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: ((_rawTxHex: string) => of('UNUSED')) as never,
    };
    const result = await firstValueFrom(wizzSigner.signSingleFundingInput(input));

    expect(signPsbtMock).toHaveBeenCalledTimes(1);
    // toSignInputs always passed — see unisat signer spec for
    // rationale (cross-network regtest sign-popup surface).
    expect(signPsbtMock).toHaveBeenCalledWith(hex.encode(unsignedBytes), {
      autoFinalized: false,
      toSignInputs: [{ index: 0, address: 'bc1qpayment' }],
    });

    expect(broadcastSignedPsbtMock).toHaveBeenCalledTimes(1);
    expect(broadcastSignedPsbtMock).toHaveBeenCalledWith(input, hex.decode('70736274ff01'));

    expect(result).toEqual({ txId: 'TXID-FROM-BROADCAST' });
  });

  it('when signPsbt rejects, propagates the error and never reaches the broadcast helper', async () => {
    signPsbtMock.mockRejectedValue(new Error('user rejected') as never);

    const result$ = wizzSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow('user rejected');
    expect(broadcastSignedPsbtMock).toHaveBeenCalledTimes(0);
  });

  // A Unisat-family provider rejects with a plain `{ code, message }` object.
  // Passed through raw, a caller sees "[object Object]" and Playwright prints
  // "Object"; the adapter hands on a WalletRequestError with both fields.
  it('when signPsbt rejects with a plain { code, message } object, the caller gets a WalletRequestError with both', async () => {
    signPsbtMock.mockRejectedValue({ code: 4001, message: 'User rejected the request.' } as never);

    const err = await firstValueFrom(wizzSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    })).then(() => null, (e: unknown) => e);

    expect({
      isWalletRequestError: err instanceof WalletRequestError,
      message: (err as Error).message,
      code: (err as WalletRequestError).code,
    }).toEqual({ isWalletRequestError: true, message: 'User rejected the request.', code: 4001 });
  });

  it('when broadcastSignedPsbt errors (mempool rejected), the adapter propagates the error', async () => {
    signPsbtMock.mockResolvedValue('70736274ff01' as never);
    broadcastSignedPsbtMock.mockReturnValue(throwError(() => new Error('txn-mempool-conflict')));

    const result$ = wizzSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array(8),
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('UNUSED'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow('txn-mempool-conflict');
  });
});

// Wizz can close its own approval window for the second of two back-to-back
// requests and report "User rejected the request." 49 to 58 ms after the
// request (wallet lane runs 46294749373, 46607983591). The adapter sends a
// refusal that fast once more; the clock below is what the adapter reads.
describe('wizzSigner: a refusal faster than a person can react is sent once more', () => {
  let clockMs: number;
  let signPsbtMock: jest.Mock;
  let warnSpy: jest.SpiedFunction<typeof console.warn>;
  const broadcastSignedPsbtMock = broadcastSignedPsbt as unknown as jest.Mock;
  const rejection = { code: 4001, message: 'User rejected the request.' };

  /** A provider answer that arrives `afterMs` after the request. */
  const answerAfter = (afterMs: number, answer: { resolve: string } | { reject: unknown }) => () => {
    clockMs += afterMs;
    return 'resolve' in answer ? Promise.resolve(answer.resolve) : Promise.reject(answer.reject);
  };

  const sign = () => firstValueFrom(wizzSigner.signSingleFundingInput({
    psbtBytes: new Uint8Array(8),
    paymentAddress: 'bc1qpayment',
    network: Network.Mainnet,
    broadcast: () => of('UNUSED'),
  }));

  beforeEach(() => {
    clockMs = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clockMs);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    signPsbtMock = jest.fn();
    (window as unknown as { wizz: { signPsbt: jest.Mock } }).wizz = { signPsbt: signPsbtMock };
    broadcastSignedPsbtMock.mockReset();
    broadcastSignedPsbtMock.mockReturnValue(of({ txId: 'TXID-FROM-BROADCAST' }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete (window as unknown as { wizz?: unknown }).wizz;
  });

  it('a refusal after 58 ms sends the same request again, and its signature is what gets broadcast', async () => {
    signPsbtMock
      .mockImplementationOnce(answerAfter(58, { reject: rejection }))
      .mockImplementationOnce(answerAfter(1_900, { resolve: '70736274ff02' }));

    const result = await sign();

    expect({
      result,
      calls: signPsbtMock.mock.calls.length,
      sameRequest: JSON.stringify(signPsbtMock.mock.calls[1]) === JSON.stringify(signPsbtMock.mock.calls[0]),
      broadcastBytes: broadcastSignedPsbtMock.mock.calls.map((c) => hex.encode(c[1] as Uint8Array)),
      log: warnSpy.mock.calls.map((c) => c[0]),
    }).toEqual({
      result: { txId: 'TXID-FROM-BROADCAST' },
      calls: 2,
      sameRequest: true,
      broadcastBytes: ['70736274ff02'],
      log: ['[wizz.signer] request refused after 58 ms, faster than a person can react (limit 500 ms); sending it once more'],
    });
  });

  it('a refusal after 500 ms is a decision: one request, the error reaches the caller', async () => {
    signPsbtMock.mockImplementationOnce(answerAfter(500, { reject: rejection }));

    const err = await sign().then(() => null, (e: unknown) => e);

    expect({
      message: (err as Error).message,
      code: (err as WalletRequestError).code,
      calls: signPsbtMock.mock.calls.length,
      log: warnSpy.mock.calls.length,
    }).toEqual({ message: 'User rejected the request.', code: 4001, calls: 1, log: 0 });
  });

  it('two fast refusals in a row: exactly two requests, the second refusal reaches the caller', async () => {
    signPsbtMock
      .mockImplementationOnce(answerAfter(49, { reject: rejection }))
      .mockImplementationOnce(answerAfter(49, { reject: { code: 4001, message: 'second refusal' } }))
      .mockImplementationOnce(answerAfter(1_900, { resolve: '70736274ff03' }));

    const err = await sign().then(() => null, (e: unknown) => e);

    expect({
      message: (err as Error).message,
      calls: signPsbtMock.mock.calls.length,
      broadcasts: broadcastSignedPsbtMock.mock.calls.length,
      log: warnSpy.mock.calls.length,
    }).toEqual({ message: 'second refusal', calls: 2, broadcasts: 0, log: 1 });
  });

  it('a signature on the first request passes straight through: one request, no log line', async () => {
    signPsbtMock.mockImplementationOnce(answerAfter(10, { resolve: '70736274ff04' }));

    const result = await sign();

    expect({
      result,
      calls: signPsbtMock.mock.calls.length,
      broadcastBytes: broadcastSignedPsbtMock.mock.calls.map((c) => hex.encode(c[1] as Uint8Array)),
      log: warnSpy.mock.calls.length,
    }).toEqual({ result: { txId: 'TXID-FROM-BROADCAST' }, calls: 1, broadcastBytes: ['70736274ff04'], log: 0 });
  });
});
