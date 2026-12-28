/**
 * @test-kind unit
 * Real:   executeMint, executeTransfer, createBid, executeInscribe, the four orchestrators, unfundedError,
 *         selectFunding, FundingNotReadyError
 * Faked:  the coin list, the content scan, the signer, the broadcast, the coin read
 * Proves: an action no coin covers ends with the code `insufficient-funds` in all four actions, core and orchestrator;
 *         a scan without an answer has its own code, a missing funding answer has none; called after a preview that
 *         failed, each of the four orchestrators throws the sentence its page shows, a refused coin with its code
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { CatUtxoRefusedError } from '../cat21-core/cat-utxo-content.js';
import { unfundedError } from '../cat21-core/coin-details.js';
import { createBid } from '../cat21-core/create-bid.core.js';
import { executeInscribe } from '../cat21-core/inscribe.core.js';
import { executeMint } from '../cat21-core/mint.core.js';
import { executeTransfer } from '../cat21-core/transfer.core.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import * as coreEntry from '../core-without-signers.js';
import * as mainEntry from '../index.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { FundingNotReadyError, isFundingNotReadyError } from './funding-not-ready-error.js';
import { recommendFunding } from './funding-safety.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT = btc.p2wpkh(hex.decode(PUB), btc.NETWORK).address!;
const ORDINALS = btc.p2tr(hex.decode(XONLY), undefined, btc.NETWORK);
const SMALL = { txid: 'e'.repeat(64), vout: 0, value: 700 };
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };

const caughtFrom = (run: Promise<unknown>): Promise<unknown> => run.then(() => 'no error', (err: unknown) => err);
const sent: string[] = [];
const refuse = (what: string) => async (): Promise<never> => { sent.push(what); throw new Error(what); };

const base = {
  walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: hex.decode(PUB), paymentAddress: PAYMENT,
  feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address' as const,
};
const ports = {
  utxos: { spendableUtxos: async () => [SMALL] }, scan: { classify: async () => 'clean' as const }, catUtxoContent: oneCatUtxoPort,
  sign: { sign: refuse('sign') }, broadcast: { broadcast: refuse('broadcast') }, signBid: { signBuyerInputs: refuse('sign bid') },
  transport: recordingInscribeTransport(),
};
const options = { assetSpend: 'after-notice' as const };

const CORES: Array<[string, string, () => Promise<unknown>]> = [
  ['mint', 'Insufficient funds for mint at the current fee rate', () => executeMint({ ...base, recipientAddress: ORDINALS.address! }, ports, options)],
  ['transfer', 'Insufficient funds for transfer at the current fee rate', () => executeTransfer({
    ...base, ordinalsPublicKey: hex.decode(XONLY), ordinalsAddress: ORDINALS.address!, catUtxo: CAT, expectedCatId: CAT.txid, recipientAddress: ORDINALS.address!,
  }, ports, options)],
  ['bid', 'Insufficient funds for bid at the current price + fee rate', () => createBid({
    ...base, buyerReceiveAddress: ORDINALS.address!, sellerPaymentAddress: PAYMENT, targetCat: { ...CAT, scriptPubKey: ORDINALS.script },
    expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 21_000,
  }, ports, options)],
  ['inscribe', 'Insufficient funds for inscribe at the current fee rate', () => executeInscribe({
    ...base, ordinalsAddress: ORDINALS.address!, recipientAddress: ORDINALS.address!, body: new TextEncoder().encode('hello cat'), contentType: 'text/plain',
  }, ports, options)],
];

const wallet = { type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS.address!, ordinalsPublicKey: XONLY, paymentAddress: PAYMENT, paymentPublicKey: PUB };
const deps = {
  txStatus: async () => 'missing' as const, catUtxoContent: oneCatUtxoPort, getUtxos: async () => [{ ...SMALL, status: { confirmed: true } }],
  scan: ports.scan, broadcast: refuse('broadcast'), network: Network.Mainnet, fundingTopology: base.fundingTopology,
};
const insufficient = (o: { subscribe(fn: (s: { resolvedFundingStatus: string | null }) => void): () => void }) => new Promise<void>((resolve) => {
  const stop = o.subscribe((s) => { if (s.resolvedFundingStatus === 'insufficient') { queueMicrotask(() => stop()); resolve(); } });
});

type Shown = { subscribe(fn: (s: { resolvedFundingStatus: string | null; state: string; userMessage: string | null }) => void): () => void; getSnapshot(): { userMessage: string | null } };
const previewFailed = (o: Shown) => new Promise<void>((resolve) => {
  const stop = o.subscribe((s) => { if (s.resolvedFundingStatus === null && s.userMessage !== null) { queueMicrotask(() => stop()); resolve(); } });
});

const ORCHESTRATORS: Array<[string, string, () => Promise<unknown>]> = [
  ['mint', 'No UTXO selected', async () => {
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), ...deps, history: memoryWalletHistory() });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    await insufficient(o);
    return o.mint();
  }],
  ['transfer', 'Insufficient funds for transfer at the current fee rate', async () => {
    const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), ...deps, history: null });
    await o.setWallet(wallet);
    o.setCatUtxo({ catNumber: 42, catId: CAT.txid, ...CAT });
    o.setRecipientAddress(ORDINALS.address!);
    o.setFeeRate(10);
    await insufficient(o);
    return o.transfer();
  }],
  ['bid', 'Insufficient funds for bid at the current price + fee rate', async () => {
    const o = new Cat21CreateBidOrchestrator({ ...deps, history: null });
    await o.setWallet(wallet);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setTargetCat({ catNumber: 42, ...CAT, scriptPubKey: ORDINALS.script });
    o.setSellerPaymentAddress(PAYMENT);
    o.setPriceSats(21_000);
    o.setFeeRate(10);
    await insufficient(o);
    return o.createBid();
  }],
  ['inscribe', 'No UTXO selected', async () => {
    const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), ...deps, transport: ports.transport });
    await o.setWallet(wallet);
    o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
    o.setFeeRate(10);
    await insufficient(o);
    return o.mint();
  }],
];

describe.each([['core', CORES], ['orchestrator', ORCHESTRATORS]] as const)('%s: no coin covers', (_kind, actions) => {
  it.each(actions)('%s: the error says insufficient-funds, and nothing is signed or sent', async (_action, message, run) => {
    const err = await caughtFrom(run());
    expect(err).toBeInstanceOf(FundingNotReadyError);
    expect(JSON.parse(JSON.stringify(err))).toEqual({ name: 'FundingNotReadyError', code: 'insufficient-funds', message });
    expect([sent, ports.transport.calls]).toEqual([[], []]);
  });
});

describe('called although the preview failed', () => {
  interface Given { port: typeof oneCatUtxoPort; isScanAway: boolean }
  /** One coin that pays, so nothing but the failed preview is in the way. `isScanAway`: a defect of the page, not a check that fails, which is an answer about the coin. */
  const paid = <T extends object>(given: Given, own: T) => {
    const all = { ...deps, catUtxoContent: given.port, getUtxos: async () => [{ ...SMALL, value: 100_000, status: { confirmed: true } }], ...own };
    return Object.defineProperty(all, 'scan', { get: () => { if (given.isScanAway) throw new Error('the scan is away'); return ports.scan; } });
  };
  const spentCat = { inspectCatUtxo: async () => ({ indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: true }) };

  const FORMS: Record<string, (given: Given) => Promise<{ o: Shown; act: () => Promise<unknown> }>> = {
    mint: async (given) => {
      const o = new Cat21MintOrchestrator(paid(given, { openSends: openSendsWithoutNode(), history: memoryWalletHistory() }));
      await o.setWallet(wallet);
      o.setFeeRate(10);
      return { o, act: () => o.mint() };
    },
    transfer: async (given) => {
      const o = new Cat21TransferOrchestrator(paid(given, { openSends: openSendsWithoutNode(), history: null }));
      await o.setWallet(wallet);
      o.setCatUtxo({ catNumber: 42, catId: CAT.txid, ...CAT });
      o.setRecipientAddress(ORDINALS.address!);
      o.setFeeRate(10);
      return { o, act: () => o.transfer() };
    },
    bid: async (given) => {
      const o = new Cat21CreateBidOrchestrator(paid(given, { history: null }));
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setTargetCat({ catNumber: 42, ...CAT, scriptPubKey: ORDINALS.script });
      o.setSellerPaymentAddress(PAYMENT);
      o.setPriceSats(21_000);
      o.setFeeRate(10);
      return { o, act: () => o.createBid() };
    },
    inscribe: async (given) => {
      const o = new InscribeMintOrchestrator(paid(given, { openSends: openSendsWithoutNode(), transport: ports.transport }));
      await o.setWallet(wallet);
      o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } });
      o.setFeeRate(10);
      return { o, act: () => o.mint() };
    },
  };

  it.each(Object.keys(FORMS))('%s, coins that cannot be priced: the sentence on the page, and the cause for the log', async (name) => {
    const given = { port: oneCatUtxoPort, isScanAway: true };
    const { o, act } = await FORMS[name](given);
    await previewFailed(o);
    given.isScanAway = false;
    const err = await caughtFrom(act()) as Error;
    expect([err.message, o.getSnapshot().userMessage]).toEqual(Array(2).fill('This could not be prepared right now, so nothing is spent. Try again in a moment.'));
    expect((err.cause as Error).message).toBe('the scan is away');
    expect([sent, ports.transport.calls]).toEqual([[], []]);
  });

  it.each(['transfer', 'bid'])('%s, a cat coin that is spent: the refusal itself, with its code and sentence', async (name) => {
    const { o, act } = await FORMS[name]({ port: spentCat, isScanAway: false });
    await previewFailed(o);
    const err = await caughtFrom(act());
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    expect(err).toMatchObject({ code: 'outpoint-spent', userMessage: o.getSnapshot().userMessage });
    expect(sent).toEqual([]);
  });

  it('a preview that fails, then another input nothing covers: the reason is the new one', async () => {
    const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), ...deps, catUtxoContent: { inspectCatUtxo: async (outpoint) => (outpoint.startsWith(CAT.txid) ? spentCat : oneCatUtxoPort).inspectCatUtxo(outpoint) }, history: null });
    await o.setWallet(wallet);
    o.setRecipientAddress(ORDINALS.address!);
    o.setFeeRate(10);
    o.setCatUtxo({ catNumber: 42, catId: CAT.txid, ...CAT });
    await previewFailed(o);
    expect(await caughtFrom(o.transfer())).toMatchObject({ code: 'outpoint-spent' });
    o.setCatUtxo({ catNumber: 42, catId: CAT.txid, ...CAT, txid: 'b'.repeat(64) });
    await insufficient(o);
    expect(await caughtFrom(o.transfer())).toMatchObject({ name: 'FundingNotReadyError', code: 'insufficient-funds' });
  });

  it('inscribe, content that is refused: the refusal itself, with its code and sentence', async () => {
    const o = new InscribeMintOrchestrator(paid({ port: oneCatUtxoPort, isScanAway: false }, { openSends: openSendsWithoutNode(), transport: ports.transport }));
    await o.setWallet(wallet);
    o.setBatch({ mode: 'separate-outputs', inscriptions: [] });
    o.setFeeRate(10);
    await previewFailed(o);
    expect(await caughtFrom(o.mint())).toMatchObject({ name: 'InscribeInputError', code: 'batch-empty', userMessage: o.getSnapshot().userMessage });
    expect(ports.transport.calls).toEqual([]);
  });
});

describe('unfundedError', () => {
  const nothing = recommendFunding([], 0);

  it('coins still being checked have their own code and sentence', () => {
    expect({ ...unfundedError('scanning', nothing, 'too little') }).toMatchObject({ name: 'FundingNotReadyError', code: 'funding-scanning' });
    expect(unfundedError('scanning', nothing, 'too little').message).toBe('Still checking what the funding coins hold. Try again in a moment.');
  });

  it('without a funding answer it claims no reason', () => {
    const err = unfundedError(null, nothing, 'No UTXO selected');
    expect([err.name, err.message, isFundingNotReadyError(err)]).toEqual(['Error', 'No UTXO selected', false]);
  });
});

it('isFundingNotReadyError knows the error from another copy of the SDK, and nothing else', () => {
  const of = (name: string, code: string) => isFundingNotReadyError({ name, code });
  expect([of('FundingNotReadyError', 'insufficient-funds'), of('FundingNotReadyError', 'funding-scanning'), of('FundingNotReadyError', 'x'), of('InscribeInputError', 'insufficient-funds'), isFundingNotReadyError(null)])
    .toEqual([true, true, false, false, false]);
});

it('both entries export the same class', () => {
  expect([mainEntry.FundingNotReadyError, coreEntry.FundingNotReadyError]).toEqual([FundingNotReadyError, FundingNotReadyError]);
});
