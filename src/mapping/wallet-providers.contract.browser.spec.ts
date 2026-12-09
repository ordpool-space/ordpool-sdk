/**
 * Covers:  rows of `docs/wallet-providers-mapping.md` whose variants no other
 *          spec pushes through the real connectors and signers, one assertion
 *          per wallet the row lists
 * Faked:   the injected providers on `window`, each in the shape its source
 *          documents:
 *          - UniSat v1.7.5 `pageProvider/index.ts:211-263` (requestAccounts,
 *            getAccounts, getPublicKey) and `signPsbt(psbtHex, options)`
 *            (`:396-405`); Wizz, OKX and Binance speak the same calls (Wizz
 *            wallet-api docs, OKX 4.1.0 `inpage.js`, Binance bitcoin-provider
 *            docs, Binance with `requestAccounts` only)
 *          - Leather RPC `getAddresses` / `signPsbt` result envelopes
 *            (`@leather.io/rpc` `get-addresses.ts:13-40`, `sign-psbt.ts:42-45`),
 *            the same for the CAT-21 wallet fork
 *          - Phantom 26.16.0 `btc.js` `requestAccounts()` entries and
 *            `signPSBT(bytes, opts)`
 *          - Alby v3.14.2 `webbtc.getAddress()` `{address, publicKey}` and
 *            `signPsbt(psbt)`
 *          - Xverse through sats-connect 4.2.1: `BitcoinProvider.connect`
 *            answering `{addresses}`, `BitcoinProvider.request` answering a
 *            JSON-RPC 2.0 envelope (`@sats-connect/core` 0.10.0
 *            `index.mjs:116-125`, `:1576-1597`)
 *          Every signer call ends in the SDK's own finalize step, which fails
 *          on the unsigned PSBT a fake hands back; the tests read the request
 *          the wallet received and ignore that tail
 * Proves:  per wallet: the connect call order and lanes (CON-04), the
 *          getAddresses network parameter (CON-12), the ordinalsPublicKey form
 *          (CON-14), the regtest address shim (NET-06), the toSignInputs row
 *          of the single funding input (PSBT-08, PSBT-09), one popup or a
 *          chain per index (PSBT-02), the network string (NET-04), the
 *          offer-accept signing scope (PSBT-14) and Wizz signing through
 *          window.atom (CON-20)
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, Observable, of } from 'rxjs';

import { Network, toScureNetwork } from '../network.js';
import { albyConnector } from '../wallet/connectors/alby.connector.js';
import { binanceConnector } from '../wallet/connectors/binance.connector.js';
import { cat21walletConnector } from '../wallet/connectors/cat21wallet.connector.js';
import { leatherConnector } from '../wallet/connectors/leather.connector.js';
import { okxConnector } from '../wallet/connectors/okx.connector.js';
import { phantomConnector } from '../wallet/connectors/phantom.connector.js';
import { unisatConnector } from '../wallet/connectors/unisat.connector.js';
import { wizzConnector } from '../wallet/connectors/wizz.connector.js';
import { xverseConnector } from '../wallet/connectors/xverse.connector.js';
import { albySigner } from '../wallet/signers/alby.signer.js';
import { binanceSigner } from '../wallet/signers/binance.signer.js';
import { cat21walletSigner } from '../wallet/signers/cat21wallet.signer.js';
import { leatherSigner } from '../wallet/signers/leather.signer.js';
import { okxSigner } from '../wallet/signers/okx.signer.js';
import { phantomSigner } from '../wallet/signers/phantom.signer.js';
import { unisatSigner } from '../wallet/signers/unisat.signer.js';
import { wizzSigner } from '../wallet/signers/wizz.signer.js';
import { xverseSigner } from '../wallet/signers/xverse.signer.js';
import { WalletConnector, WalletInfo, WalletSigner } from '../wallet/wallet.service.types.js';

const MAINNET = btc.NETWORK;
const REGTEST = toScureNetwork(Network.Regtest);

/** A valid compressed key (66 hex) from a fixed private key, and its x-only form (64 hex). */
const PUBKEY = secp256k1.getPublicKey(hex.decode('11'.repeat(32)), true);
const COMPRESSED = hex.encode(PUBKEY);
const XONLY = COMPRESSED.slice(2);

const P2TR_MAIN = btc.p2tr(PUBKEY.slice(1), undefined, MAINNET).address!;
const P2WPKH_MAIN = btc.p2wpkh(PUBKEY, MAINNET).address!;
const P2TR_REGTEST = btc.p2tr(PUBKEY.slice(1), undefined, REGTEST).address!;
const P2WPKH_REGTEST = btc.p2wpkh(PUBKEY, REGTEST).address!;

const installed: string[] = [];
function install(key: string, value: unknown): void {
  (window as unknown as Record<string, unknown>)[key] = value;
  installed.push(key);
}
afterEach(() => {
  for (const key of installed.splice(0)) delete (window as unknown as Record<string, unknown>)[key];
});

/** The outcome of an Observable that may error, so a test can read the request a fake recorded. */
function settle<T>(obs: Observable<T>): Promise<unknown> {
  return firstValueFrom(obs).then((v) => v, (e: unknown) => e);
}

const noBroadcast = (): Observable<string> => of('unused');

/** UniSat-family provider: records the order of the calls connect makes. */
function unisatFamily(address: string, publicKey: string, calls: string[]) {
  return {
    requestAccounts: async () => { calls.push('requestAccounts'); return [address]; },
    getAccounts: async () => { calls.push('getAccounts'); return [address]; },
    getPublicKey: async () => { calls.push('getPublicKey'); return publicKey; },
  };
}

/** Binance documents `requestAccounts` and `getPublicKey`, no `getAccounts`. */
function binanceFamily(address: string, publicKey: string, calls: string[]) {
  return {
    requestAccounts: async () => { calls.push('requestAccounts'); return [address]; },
    getPublicKey: async () => { calls.push('getPublicKey'); return publicKey; },
  };
}

/** Leather `getAddresses` result: BTC entries with `type` p2wpkh / p2tr. */
function leatherAddresses(p2tr: string, p2wpkh: string, taprootKey: string) {
  return {
    jsonrpc: '2.0', id: '1',
    result: {
      addresses: [
        { symbol: 'BTC', type: 'p2wpkh', address: p2wpkh, publicKey: COMPRESSED, derivationPath: "m/84'/0'/0'/0/0" },
        { symbol: 'BTC', type: 'p2tr', address: p2tr, publicKey: taprootKey, derivationPath: "m/86'/0'/0'/0/0" },
      ],
    },
  };
}

/** Installs each wallet's provider so that connect answers with the given addresses. */
type WalletSetup = (opts: { taproot: string; segwit: string; taprootKey: string; calls: string[]; params: unknown[] }) => WalletConnector;

const SETUPS: Record<string, WalletSetup> = {
  Xverse: ({ taproot, segwit, taprootKey }) => {
    install('XverseProviders', {
      BitcoinProvider: {
        connect: async () => ({
          addresses: [
            { address: taproot, publicKey: taprootKey, purpose: 'ordinals' },
            { address: segwit, publicKey: COMPRESSED, purpose: 'payment' },
          ],
        }),
      },
    });
    return xverseConnector;
  },
  Leather: ({ taproot, segwit, taprootKey, params }) => {
    install('LeatherProvider', { request: async (...args: unknown[]) => { params.push(args); return leatherAddresses(taproot, segwit, taprootKey); } });
    return leatherConnector;
  },
  'CAT-21 wallet': ({ taproot, segwit, taprootKey, params }) => {
    install('Cat21Provider', { isCat21: true, request: async (...args: unknown[]) => { params.push(args); return leatherAddresses(taproot, segwit, taprootKey); } });
    return cat21walletConnector;
  },
  UniSat: ({ taproot, taprootKey, calls }) => { install('unisat', unisatFamily(taproot, taprootKey, calls)); return unisatConnector; },
  Wizz: ({ taproot, taprootKey, calls }) => { install('wizz', unisatFamily(taproot, taprootKey, calls)); return wizzConnector; },
  OKX: ({ taproot, taprootKey, calls }) => { install('okxwallet', { bitcoin: unisatFamily(taproot, taprootKey, calls) }); return okxConnector; },
  Binance: ({ taproot, taprootKey, calls }) => { install('binancew3w', { bitcoin: binanceFamily(taproot, taprootKey, calls) }); return binanceConnector; },
  Phantom: ({ taproot, segwit, taprootKey }) => {
    install('phantom', {
      bitcoin: {
        requestAccounts: async () => [
          { address: taproot, publicKey: taprootKey, addressType: 'p2tr', purpose: 'ordinals' },
          { address: segwit, publicKey: COMPRESSED, addressType: 'p2wpkh', purpose: 'payment' },
        ],
      },
    });
    return phantomConnector;
  },
  Alby: ({ taproot, taprootKey }) => {
    install('alby', { enable: async () => undefined, webbtc: { enable: async () => undefined, getAddress: async () => ({ address: taproot, publicKey: taprootKey }) } });
    return albyConnector;
  },
};

describe('CON-04: UniSat-family connect', () => {
  it.each([
    ['UniSat', ['requestAccounts', 'getAccounts', 'getPublicKey']],
    ['Wizz', ['requestAccounts', 'getAccounts', 'getPublicKey']],
    ['OKX', ['requestAccounts', 'getAccounts', 'getPublicKey']],
    ['Binance', ['requestAccounts', 'getPublicKey']],
  ] as const)('CON-04 %s connect asks for the account, then its public key, and fills both lanes from it', async (wallet, order) => {
    const calls: string[] = [];
    const connector = SETUPS[wallet]({ taproot: P2TR_MAIN, segwit: P2WPKH_MAIN, taprootKey: COMPRESSED, calls, params: [] });
    const info = await firstValueFrom(connector.connect(Network.Mainnet));
    expect({ calls, info: { ...info, type: undefined } }).toEqual({
      calls: [...order],
      info: { type: undefined, ordinalsAddress: P2TR_MAIN, ordinalsPublicKey: COMPRESSED, paymentAddress: P2TR_MAIN, paymentPublicKey: COMPRESSED, signingSupported: true },
    });
  });
});

describe('CON-12: getAddresses parameters', () => {
  it.each([
    ['CAT-21 wallet', Network.Mainnet, [['getAddresses', { network: 'mainnet' }]]],
    ['CAT-21 wallet', Network.Regtest, [['getAddresses', { network: 'regtest' }]]],
    ['Leather', Network.Mainnet, [['getAddresses']]],
    ['Leather', Network.Regtest, [['getAddresses']]],
  ] as const)('CON-12 %s on %s sends getAddresses with the parameters the wallet reads', async (wallet, network, expected) => {
    const params: unknown[] = [];
    const regtest = network === Network.Regtest && wallet === 'CAT-21 wallet';
    const connector = SETUPS[wallet]({ taproot: regtest ? P2TR_REGTEST : P2TR_MAIN, segwit: regtest ? P2WPKH_REGTEST : P2WPKH_MAIN, taprootKey: COMPRESSED, calls: [], params });
    await firstValueFrom(connector.connect(network));
    expect(params).toEqual(expected);
  });
});

describe('CON-14: the form of ordinalsPublicKey per wallet', () => {
  const KEY = { 'x-only': XONLY, compressed: COMPRESSED } as const;
  it.each([
    ['Xverse', 'x-only', 'x-only'],
    ['Leather', 'compressed', 'x-only'],
    ['CAT-21 wallet', 'compressed', 'x-only'],
    ['Phantom', 'compressed', 'x-only'],
    ['Alby', 'compressed', 'compressed'],
    ['UniSat', 'compressed', 'compressed'],
    ['Wizz', 'compressed', 'compressed'],
    ['OKX', 'compressed', 'compressed'],
    ['Binance', 'compressed', 'compressed'],
  ] as const)('CON-14 %s hands a %s taproot key over as %s', async (wallet, sent, expected) => {
    const connector = SETUPS[wallet]({ taproot: P2TR_MAIN, segwit: P2WPKH_MAIN, taprootKey: KEY[sent], calls: [], params: [] });
    const info = await firstValueFrom(connector.connect(Network.Mainnet));
    expect(info.ordinalsPublicKey).toBe(KEY[expected]);
  });
});

describe('NET-06: the regtest address shim per wallet', () => {
  // Mainnet-only wallets answer bc1 addresses and the connector rewrites them
  // to their bcrt twins; native-regtest wallets answer bcrt and stay as they
  // are; Phantom and Binance are neither (D-18).
  it.each([
    ['Xverse', 'native', P2TR_REGTEST, P2TR_REGTEST],
    ['CAT-21 wallet', 'native', P2TR_REGTEST, P2TR_REGTEST],
    ['Alby', 'native', P2TR_REGTEST, P2TR_REGTEST],
    ['Leather', 'shimmed', P2TR_MAIN, P2TR_REGTEST],
    ['UniSat', 'shimmed', P2TR_MAIN, P2TR_REGTEST],
    ['Wizz', 'shimmed', P2TR_MAIN, P2TR_REGTEST],
    ['OKX', 'shimmed', P2TR_MAIN, P2TR_REGTEST],
    ['Phantom', 'neither', P2TR_MAIN, P2TR_MAIN],
    ['Binance', 'neither', P2TR_MAIN, P2TR_MAIN],
  ] as const)('NET-06 %s on regtest (%s): the wallet answers %s, the WalletInfo carries %s', async (wallet, _kind, answered, expected) => {
    const segwit = answered === P2TR_REGTEST ? P2WPKH_REGTEST : P2WPKH_MAIN;
    const connector = SETUPS[wallet]({ taproot: answered, segwit, taprootKey: COMPRESSED, calls: [], params: [] });
    const info: WalletInfo = await firstValueFrom(connector.connect(Network.Regtest));
    expect(info.ordinalsAddress).toBe(expected);
  });
});

/** UniSat-family provider recording `signPsbt(hex, options)`. */
function recordingUnisatFamily(record: unknown[]) {
  return { signPsbt: async (psbtHex: string, options: unknown) => { record.push(options); return psbtHex; } };
}

const UNISAT_FAMILY_SIGNERS: Record<string, { signer: WalletSigner; install: (p: unknown) => void }> = {
  UniSat: { signer: unisatSigner, install: (p) => install('unisat', p) },
  Wizz: { signer: wizzSigner, install: (p) => install('wizz', p) },
  OKX: { signer: okxSigner, install: (p) => install('okxwallet', { bitcoin: p }) },
  Binance: { signer: binanceSigner, install: (p) => install('binancew3w', { bitcoin: p }) },
};

describe('PSBT-08, PSBT-09: the toSignInputs row of the single funding input', () => {
  // A P2WPKH payment address on regtest. UniSat, Wizz and OKX get its
  // mainnet twin (they refuse an address outside their own set, UniSat
  // `wallet.ts:561-563`); Binance gets it as it is. OKX and Binance carry
  // [DEFAULT, ALL] on this row whatever the address type (D-18).
  it.each([
    ['UniSat', { index: 0, address: P2WPKH_MAIN }],
    ['Wizz', { index: 0, address: P2WPKH_MAIN }],
    ['OKX', { index: 0, address: P2WPKH_MAIN, sighashTypes: [0x00, 0x01] }],
    ['Binance', { index: 0, address: P2WPKH_REGTEST, sighashTypes: [0x00, 0x01] }],
  ] as const)('PSBT-08 PSBT-09 %s signs the funding input with the row %j', async (wallet, row) => {
    const record: unknown[] = [];
    const { signer, install: put } = UNISAT_FAMILY_SIGNERS[wallet];
    put(recordingUnisatFamily(record));
    await settle(signer.signSingleFundingInput({
      psbtBytes: new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]),
      paymentAddress: P2WPKH_REGTEST,
      paymentPublicKey: COMPRESSED,
      network: Network.Regtest,
      broadcast: noBroadcast,
    }));
    expect(record).toEqual([{ autoFinalized: false, toSignInputs: [row] }]);
  });
});

/** Leather-family provider recording each `signPsbt` request and answering the hex it got. */
function recordingLeatherFamily(record: Array<{ signAtIndex: unknown; network: unknown }>, extra: Record<string, unknown> = {}) {
  return {
    ...extra,
    request: async (method: string, params: { hex: string; signAtIndex: unknown; network: unknown }) => {
      if (method !== 'signPsbt') throw new Error(`unexpected ${method}`);
      record.push({ signAtIndex: params.signAtIndex, network: params.network });
      return { jsonrpc: '2.0', id: '1', result: { hex: params.hex } };
    },
  };
}

const LEATHER_FAMILY: Record<string, { signer: WalletSigner; install: (p: unknown) => void }> = {
  'CAT-21 wallet': { signer: cat21walletSigner, install: (p) => install('Cat21Provider', { isCat21: true, ...(p as object) }) },
  Leather: { signer: leatherSigner, install: (p) => install('LeatherProvider', p) },
};

describe('PSBT-02: one popup for every index, or one per index', () => {
  it.each([
    ['CAT-21 wallet', [{ signAtIndex: [0, 1, 2], network: 'mainnet' }]],
    ['Leather', [{ signAtIndex: 0, network: 'mainnet' }, { signAtIndex: 1, network: 'mainnet' }, { signAtIndex: 2, network: 'mainnet' }]],
  ] as const)('PSBT-02 %s signs a transfer with the signPsbt requests %j', async (wallet, expected) => {
    const record: Array<{ signAtIndex: unknown; network: unknown }> = [];
    const { signer, install: put } = LEATHER_FAMILY[wallet];
    put(recordingLeatherFamily(record));
    await settle(signer.signTransfer({
      psbtBytes: new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]),
      ordinalsAddress: P2TR_MAIN,
      paymentAddress: P2WPKH_MAIN,
      fundingInputCount: 2,
      network: Network.Mainnet,
      broadcast: noBroadcast,
    }));
    expect(record).toEqual(expected);
  });
});

describe('NET-04: the Leather network string per wallet and app network', () => {
  it.each([
    ['CAT-21 wallet', Network.Mainnet, 'mainnet'],
    ['CAT-21 wallet', Network.Testnet3, 'testnet'],
    ['CAT-21 wallet', Network.Testnet4, 'testnet'],
    ['CAT-21 wallet', Network.Signet, 'signet'],
    ['CAT-21 wallet', Network.Regtest, 'regtest'],
    ['Leather', Network.Mainnet, 'mainnet'],
    ['Leather', Network.Testnet3, 'testnet'],
    ['Leather', Network.Testnet4, 'testnet'],
    ['Leather', Network.Signet, 'signet'],
    ['Leather', Network.Regtest, 'mainnet'],
  ] as const)('NET-04 %s on %s sends network %s with signPsbt', async (wallet, network, expected) => {
    const record: Array<{ signAtIndex: unknown; network: unknown }> = [];
    const { signer, install: put } = LEATHER_FAMILY[wallet];
    put(recordingLeatherFamily(record));
    await settle(signer.signSingleFundingInput({
      psbtBytes: new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]),
      paymentAddress: P2WPKH_MAIN,
      network,
      broadcast: noBroadcast,
    }));
    expect(record).toEqual([{ signAtIndex: 0, network: expected }]);
  });
});

/**
 * A buyer-built offer PSBT: input 0 the seller's cat on its P2TR ordinals
 * address, input 1 the buyer's P2WPKH funding coin, output 0 the cat.
 */
function offerPsbt(): Uint8Array {
  const tx = new btc.Transaction({ lockTime: 21 });
  tx.addInput({ txid: '11'.repeat(32), index: 0, sequence: 0xfffffffd, witnessUtxo: { script: btc.p2tr(PUBKEY.slice(1), undefined, MAINNET).script, amount: 546n } });
  tx.addInput({ txid: '22'.repeat(32), index: 1, sequence: 0xfffffffd, witnessUtxo: { script: btc.p2wpkh(PUBKEY, MAINNET).script, amount: 20_000n } });
  tx.addOutputAddress(P2WPKH_MAIN, 546n, MAINNET);
  return tx.toPSBT(0);
}

describe('PSBT-14: offer accept, the seller signs input 0 only', () => {
  const sign = (signer: WalletSigner) => settle(signer.signOfferAccept({
    psbtBytes: offerPsbt(),
    ordinalsAddress: P2TR_MAIN,
    ordinalsPublicKey: XONLY,
    network: Network.Mainnet,
    broadcast: noBroadcast,
  }));

  it.each(['UniSat', 'Wizz', 'OKX', 'Binance'] as const)('PSBT-14 %s gets one toSignInputs row, input 0 at the ordinals address', async (wallet) => {
    const record: Array<{ toSignInputs: Array<{ index: number; address: string }> }> = [];
    const { signer, install: put } = UNISAT_FAMILY_SIGNERS[wallet];
    put(recordingUnisatFamily(record));
    await sign(signer);
    expect(record.map((o) => o.toSignInputs.map(({ index, address }) => ({ index, address })))).toEqual([[{ index: 0, address: P2TR_MAIN }]]);
  });

  it.each([
    ['CAT-21 wallet', [0]],
    ['Leather', 0],
  ] as const)('PSBT-14 %s gets one signPsbt request for input 0', async (wallet, signAtIndex) => {
    const record: Array<{ signAtIndex: unknown; network: unknown }> = [];
    const { signer, install: put } = LEATHER_FAMILY[wallet];
    put(recordingLeatherFamily(record));
    await sign(signer);
    expect(record).toEqual([{ signAtIndex, network: 'mainnet' }]);
  });

  it('PSBT-14 Phantom gets inputsToSign with input 0 at the ordinals address only', async () => {
    const record: unknown[] = [];
    install('phantom', { bitcoin: { signPSBT: async (bytes: Uint8Array, opts: unknown) => { record.push(opts); return bytes; } } });
    await sign(phantomSigner);
    expect(record).toEqual([{ inputsToSign: [{ address: P2TR_MAIN, signingIndexes: [0], sigHash: btc.SigHash.ALL }], finalize: false }]);
  });

  it('PSBT-14 Xverse gets signInputs for input 0 at the ordinals address, on a copy whose input 0 carries the tapInternalKey', async () => {
    const record: Array<{ psbt: string; signInputs: unknown }> = [];
    install('XverseProviders', {
      BitcoinProvider: {
        request: async (method: string, params: { psbt: string; signInputs: unknown }) => {
          if (method !== 'signPsbt') return { jsonrpc: '2.0', id: '1', error: { code: -32601, message: 'Method not found' } };
          record.push(params);
          return { jsonrpc: '2.0', id: '1', result: { psbt: params.psbt } };
        },
      },
    });
    await sign(xverseSigner);
    expect(record.map((p) => p.signInputs)).toEqual([{ [P2TR_MAIN]: [0] }]);
    const bare = btc.Transaction.fromPSBT(base64.decode(record[0].psbt));
    expect(hex.encode(bare.getInput(0).tapInternalKey!)).toBe(XONLY);
  });

  it('PSBT-14 Alby refuses, because it signs every input', async () => {
    let asked = false;
    install('alby', { enable: async () => undefined, webbtc: { signPsbt: async () => { asked = true; return { signed: '' }; } } });
    const err = await sign(albySigner);
    expect({ asked, message: (err as Error).message }).toEqual({ asked: false, message: expect.stringContaining('does not support per-input signing') });
  });
});

describe('CON-20: Wizz signs through whichever global it injected', () => {
  it.each(['wizz', 'atom'] as const)('CON-20 Wizz signs through window.%s', async (key) => {
    const record: unknown[] = [];
    install(key, recordingUnisatFamily(record));
    await settle(wizzSigner.signSingleFundingInput({
      psbtBytes: new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]),
      paymentAddress: P2TR_MAIN,
      network: Network.Mainnet,
      broadcast: noBroadcast,
    }));
    expect(record).toEqual([{ autoFinalized: false, toSignInputs: [{ index: 0, address: P2TR_MAIN }] }]);
  });
});
