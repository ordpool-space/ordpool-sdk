/**
 * @test-kind unit
 *
 * Real:    the CAT-21 wallet connector and signer
 * Faked:   the wallet's provider, `window.Cat21Provider`: it records each
 *          request and refuses it, so nothing after the request runs
 * Proves:  every request the SDK sends to CAT-21 wallet names the network of
 *          the call, on every network; a network without a name is refused
 *          before a request goes out
 */
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { firstValueFrom, Observable, of } from 'rxjs';

import { Network } from '../network.js';
import { cat21walletConnector } from './connectors/cat21wallet.connector.js';
import { cat21walletSigner } from './signers/cat21wallet.signer.js';
import { WalletSigner } from './wallet.service.types.js';

const PSBT = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);
const broadcast = () => of('unused');
const pay = { paymentAddress: 'payment-address' };
const ord = { ordinalsAddress: 'ordinals-address' };
const key = { ordinalsPublicKey: 'aa'.repeat(32) };

type SignerCall = Exclude<keyof WalletSigner, 'providerId'>;

/** Every call of the signer; a method added to `WalletSigner` does not compile without its row. */
const SIGNER_CALLS: Record<SignerCall, { method: string; call: (network: Network) => Observable<unknown> }> = {
  signSingleFundingInput: { method: 'signPsbt', call: (network) => cat21walletSigner.signSingleFundingInput({ psbtBytes: PSBT, ...pay, network, broadcast }) },
  signTransfer: { method: 'signPsbt', call: (network) => cat21walletSigner.signTransfer({ psbtBytes: PSBT, ...ord, ...pay, fundingInputCount: 1, network, broadcast }) },
  signBidAccept: { method: 'signPsbt', call: (network) => cat21walletSigner.signBidAccept({ psbtBytes: PSBT, ...ord, ...key, network, broadcast }) },
  signBidCreatePsbt: { method: 'signPsbt', call: (network) => cat21walletSigner.signBidCreatePsbt({ psbtBytes: PSBT, ...pay, fundingInputCount: 1, network }) },
  signChildRevealParentInputs: { method: 'signPsbt', call: (network) => cat21walletSigner.signChildRevealParentInputs({ psbtBytes: PSBT, finalizePsbtBytes: PSBT, ...ord, ...key, network, broadcast }) },
  signPaddedSatCommit: { method: 'signPsbt', call: (network) => cat21walletSigner.signPaddedSatCommit({ psbtBytes: PSBT, ...pay, ...ord, network, broadcast }) },
  signMessage: { method: 'signMessage', call: (network) => cat21walletSigner.signMessage({ address: 'ordinals-address', message: 'hi', network }) },
};

const CALLS: Array<[name: string, method: string, call: (network: Network) => Observable<unknown>]> = [
  ['connect', 'getAddresses', (network) => cat21walletConnector.connect(network)],
  ...Object.entries(SIGNER_CALLS).map(([name, { method, call }]): [string, string, (network: Network) => Observable<unknown>] => [name, method, call]),
];

const NAMES: Array<[Network, string]> = [
  [Network.Mainnet, 'mainnet'],
  [Network.Testnet3, 'testnet'],
  [Network.Testnet4, 'testnet4'],
  [Network.Signet, 'signet'],
  [Network.Regtest, 'regtest'],
];

const REFUSED = 'refused by the test wallet';

/** What the call failed with; `Error` thrown by the call itself counts too. */
async function failure(call: () => Observable<unknown>): Promise<string> {
  try {
    await firstValueFrom(call());
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('the call did not fail');
}

describe('CAT-21 wallet: the network of every request', () => {
  let requests: Array<{ method: string; network: unknown }>;

  beforeEach(() => {
    requests = [];
    (window as unknown as { Cat21Provider: unknown }).Cat21Provider = {
      isCat21: true,
      request: async (method: string, params?: { network?: unknown }) => {
        requests.push({ method, network: params?.network });
        throw new Error(REFUSED);
      },
    };
  });

  afterEach(() => {
    delete (window as unknown as { Cat21Provider?: unknown }).Cat21Provider;
  });

  it('holds a row for every network', () => {
    expect(NAMES.map(([network]) => network)).toEqual(Object.values(Network));
  });

  describe.each(CALLS)('%s', (_name, method, call) => {
    it.each(NAMES)(`on %s asks ${method} for %s`, async (network, name) => {
      expect(await failure(() => call(network))).toContain(REFUSED);
      expect(requests).toEqual([{ method, network: name }]);
    });

    it('refuses a network without a name and asks the wallet nothing', async () => {
      expect(await failure(() => call('testnet5' as Network))).toContain('CAT-21 wallet has no network "testnet5"');
      expect(requests).toEqual([]);
    });
  });

  it('covers every request the connector and the signer send', () => {
    const source = ['connectors/cat21wallet.connector.ts', 'signers/cat21wallet.signer.ts']
      .map((file) => readFileSync(`${__dirname}/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
      .join('\n');
    const calls = source.match(/\.request\(/g) ?? [];
    const methods = [...source.matchAll(/\.request\('(\w+)'/g)].map((m) => m[1]);
    expect(methods).toHaveLength(calls.length);
    expect(new Set(methods)).toEqual(new Set(CALLS.map(([, method]) => method)));
  });
});
