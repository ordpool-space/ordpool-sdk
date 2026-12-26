/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator (one inscription and a batch), Cat21MintOrchestrator,
 *         Cat21TransferOrchestrator (preserve and grow), Cat21CreateBidOrchestrator, their cores,
 *         selectFunding, insufficientFunds, every builder
 * Faked:  the orchestrators' getUtxos / scan / cat content deps, in the ports' own declared types
 * Proves: when no coin pays, every orchestrator says which case it is, the amount and the wallet's
 *         payment address, in the approved words; a coin of exactly that amount pays, one sat less does
 *         not; the amount is known for an empty wallet too; the answer goes with its status; and a
 *         server's list with a coin without a value counts as not loaded
 */
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import type { InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { formatSatAmount } from '../format/mempool-format.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ONE_CAT_ID, oneCatUtxoPort, unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import type { ContentScanPort } from './ports.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const SELLER_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
const WALLET = {
  type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS_ADDR, ordinalsPublicKey: ORDINALS_XONLY,
  paymentAddress: PAYMENT_ADDR, paymentPublicKey: PAYMENT_PUB,
};
const scan: ContentScanPort = { classify: async () => 'clean' };

const coins = (...values: number[]): TxnOutput[] =>
  values.map((value, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), vout: 0, status: { confirmed: true }, value }));

interface Answer { resolvedFundingStatus: string | null; insufficientFunds: InsufficientFunds | null; previewUpToDate: boolean }
interface Driven { getSnapshot(): Answer; subscribe(fn: (s: Answer) => void): () => void; setFeeRate(rate: number): void }

const settled = (o: Driven): Promise<Answer> => new Promise((resolve) => {
  let done = false;
  let stop: () => void = () => {};
  stop = o.subscribe((s) => {
    if (done || !s.previewUpToDate || s.resolvedFundingStatus === 'scanning') return;
    done = true;
    queueMicrotask(() => stop());
    resolve({ resolvedFundingStatus: s.resolvedFundingStatus, insufficientFunds: s.insufficientFunds, previewUpToDate: true });
  });
});

const content = { source: { kind: 'file' as const, body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } };
const inscribe = (getUtxos: () => Promise<TxnOutput[]>) =>
  new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: unreadCatUtxoPort, getUtxos, scan, transport: recordingInscribeTransport(), network: Network.Mainnet });
const transfer = (targetPostageSats?: number) => async (getUtxos: () => Promise<TxnOutput[]>): Promise<Driven> => {
  const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos, scan, broadcast: async () => 'unused', network: Network.Mainnet });
  await o.setWallet(WALLET);
  o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
  if (targetPostageSats) o.setTargetPostageSats(targetPostageSats);
  o.setRecipientAddress(ORDINALS_ADDR);
  return o;
};

/** Each one connected with every input but the fee rate. */
const ACTIONS: Array<[string, string, (getUtxos: () => Promise<TxnOutput[]>) => Promise<Driven>]> = [
  ['a mint', 'this mint', async (getUtxos) => {
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: unreadCatUtxoPort, getUtxos, scan, broadcast: async () => 'unused', network: Network.Mainnet });
    await o.setWallet(WALLET);
    return o;
  }],
  ['an inscription', 'this inscription', async (getUtxos) => {
    const o = inscribe(getUtxos);
    await o.setWallet(WALLET);
    o.setContent(content);
    return o;
  }],
  ['a batch', 'this inscription', async (getUtxos) => {
    const o = inscribe(getUtxos);
    await o.setWallet(WALLET);
    o.setBatch({ mode: 'separate-outputs', inscriptions: [content, content] });
    return o;
  }],
  ['a transfer', 'this transfer', transfer()],
  ['a transfer that grows the cat coin', 'this transfer', transfer(10_000)],
  ['a bid', 'this bid', async (getUtxos) => {
    const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, getUtxos, scan, network: Network.Mainnet });
    await o.setWallet(WALLET);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setTargetCat({ catNumber: 42, txid: 'f'.repeat(64), vout: 0, value: 546, scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script });
    o.setSellerPaymentAddress(PAYMENT_ADDR);
    o.setPriceSats(21_000);
    return o;
  }],
];

it.each(ACTIONS)('%s: a coin without a value means the coins did not load, never a page that computes with it', async (_name, _subject, start) => {
  const o = await start(async () => [...coins(100_000), { ...coins(1)[0], vout: 7, value: undefined as unknown as number }]);
  const { state, errorMessage, failureCode } = o.getSnapshot() as Answer & { state: string; errorMessage: string; failureCode: string };
  expect({ state, errorMessage, failureCode }).toEqual({
    state: 'error', failureCode: 'coins-unavailable', errorMessage: `Failed to load UTXOs: the coin ${coins(1)[0].txid}:7 has no valid value`,
  });
});

describe.each(ACTIONS)('%s nothing pays for', (_name, subject, start) => {
  const answerFor = async (...values: number[]): Promise<Answer> => {
    const o = await start(async () => coins(...values));
    o.setFeeRate(10);
    return settled(o);
  };
  const needed = async (): Promise<number> => {
    const { insufficientFunds } = await answerFor();
    if (!insufficientFunds?.requiredSats) throw new Error('an empty wallet got no amount');
    return insufficientFunds.requiredSats;
  };

  it('an empty wallet: no-coins, with the amount and the payment address', async () => {
    const n = await needed();
    expect(await answerFor()).toMatchObject({ resolvedFundingStatus: 'insufficient', insufficientFunds: {
      code: 'insufficient-funds', kind: 'no-coins', requiredSats: n, paymentAddress: PAYMENT_ADDR,
      userMessage: `There is no bitcoin in your wallet to pay with. Send at least ${formatSatAmount(n)} to ${PAYMENT_ADDR} to continue.`,
    } });
  });

  it('a coin of exactly the amount pays, one sat less does not', async () => {
    const n = await needed();
    expect(await answerFor(n)).toMatchObject({ resolvedFundingStatus: 'ready', insufficientFunds: null });
    expect(await answerFor(n - 1)).toMatchObject({ resolvedFundingStatus: 'insufficient', insufficientFunds: {
      kind: 'too-little', requiredSats: n,
      userMessage: `There is not enough bitcoin in your wallet to pay for ${subject} at this fee rate. Send at least ${formatSatAmount(n)} to ${PAYMENT_ADDR}, or lower the fee rate.`,
    } });
  });

  it('enough in total, but in no single coin', async () => {
    const n = await needed();
    expect(await answerFor(n - 1, 1)).toMatchObject({ resolvedFundingStatus: 'insufficient', insufficientFunds: {
      kind: 'no-single-coin', requiredSats: n,
      userMessage: `No single coin in your wallet is large enough to pay for ${subject} at this fee rate. Send at least ${formatSatAmount(n)} to ${PAYMENT_ADDR} in one payment, or lower the fee rate.`,
    } });
  });

  it('an empty wallet before a fee rate is set: no-coins, without an amount', async () => {
    const o = await start(async () => []);
    expect(await settled(o)).toMatchObject({ resolvedFundingStatus: 'insufficient', insufficientFunds: {
      kind: 'no-coins', requiredSats: null, userMessage: `There is no bitcoin in your wallet to pay with. Send bitcoin to ${PAYMENT_ADDR} to continue.`,
    } });
  });

  it('the answer goes when a lower fee rate makes the coin enough', async () => {
    const n = await needed();
    const o = await start(async () => coins(n - 1));
    o.setFeeRate(10);
    expect((await settled(o)).insufficientFunds?.kind).toBe('too-little');
    o.setFeeRate(1);
    expect(await settled(o)).toMatchObject({ resolvedFundingStatus: 'ready', insufficientFunds: null });
  });
});

it('a growing transfer takes the coin that also pays the growth, not the one that only pays the fee', async () => {
  const o = await transfer(10_000)(async () => coins(5_000, 50_000));
  o.setFeeRate(10);
  expect((await settled(o)).resolvedFundingStatus).toBe('ready');
});
