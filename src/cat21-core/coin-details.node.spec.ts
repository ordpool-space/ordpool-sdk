/**
 * @test-kind unit
 * Real:   Cat21MintOrchestrator, Cat21TransferOrchestrator, Cat21CreateBidOrchestrator, the watch-only signer that
 *         hands a PSBT out, executeMint, executeTransfer, createBid, the PSBT builders, previous transactions built here
 * Faked:  the coin list, the content scan, the coin read, the ports for signing and sending
 * Proves: a legacy coin whose amount, script, output or txid is not what its previous transaction says is refused
 *         as soon as the coins are read, listed with its code and sentence and not pickable: no wallet is asked, no
 *         PSBT is handed out and nothing is sent; one whose previous transaction could not be read is refused as not
 *         checked; the matching coin gets as far as the wallet
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import type { CandidateFeeRow } from '../cat21-fee/candidate-fees.js';
import { expertRequiredListLine, UNCHECKED_LINE } from '../cat21-fee/coin-card.js';
import type { AnnotatedFundingUtxo, FundingRecommendation } from '../cat21-fee/funding-safety.js';
import { describeTxFailure, isSurelyUnsent } from '../cat21-broadcast/tx-failure-message.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { prepareCat21Input } from '../cat21-script/prepare-cat21-input.js';
import { ANCHOR_SCRIPT, segwitTransactionPaying, transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { createBid } from './create-bid.core.js';
import { executeMint } from './mint.core.js';
import { executeTransfer } from './transfer.core.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const XONLY = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const LEGACY = btc.p2pkh(PUB, btc.NETWORK);
const OTHER = btc.p2wpkh(PUB, btc.NETWORK);
const ORDINALS = btc.p2tr(XONLY, undefined, btc.NETWORK);
const SENTENCE = 'The details of a coin for this transaction do not match the transaction it comes from, so the coin is not used and nothing was sent. Try again in a moment.';

const previous = transactionPaying([{ script: LEGACY.script, amount: 400_000n }, { script: OTHER.script, amount: 400_000n }]);
const another = transactionPaying([{ script: LEGACY.script, amount: 400_000n }, { script: LEGACY.script, amount: 1n }]);
const COIN: TxnOutput = { txid: previous.txid, vout: 0, value: 400_000, status: { confirmed: true }, transactionHex: previous.transactionHex };
/** The coin next to an OP_RETURN and an anchor output, from transactions with a witness and an input that carries nothing. */
const segwitCoin = (version: number): TxnOutput => {
  const from = segwitTransactionPaying([
    { script: new Uint8Array([0x6a, 0x02, 0x68, 0x69]), amount: 0n }, { script: LEGACY.script, amount: 400_000n }, { script: ANCHOR_SCRIPT, amount: 400_000n },
  ], version);
  return { ...COIN, txid: from.txid, vout: 1, transactionHex: from.transactionHex };
};
const MATCHING: Array<[string, TxnOutput]> = [
  ['a legacy transaction', COIN],
  ...[1, 2, 3].map((version): [string, TxnOutput] => [`a segwit transaction of version ${version} with an empty input, an OP_RETURN and an anchor`, segwitCoin(version)]),
];
const WRONG: Array<[string, TxnOutput]> = [
  ['a lower amount', { ...COIN, value: 300_000 }],
  ['a higher amount', { ...COIN, value: 500_000 }],
  ['another script', { ...COIN, vout: 1 }],
  ['an output that does not exist', { ...COIN, vout: 2 }],
  ['another transaction', { ...COIN, transactionHex: another.transactionHex }],
  ['a segwit transaction with another txid', { ...segwitCoin(2), txid: 'c'.repeat(64) }],
  ['a segwit transaction, a lower amount', { ...segwitCoin(3), value: 300_000 }],
  ['a segwit transaction, the anchor as the coin', { ...segwitCoin(3), vout: 2 }],
  ['text that is no transaction', { ...COIN, transactionHex: 'Transaction not found' }],
];

const CAT = { txid: 'f'.repeat(64), vout: 0, value: 546 };
const scan = { classify: async () => 'clean' as const };
interface Calls { asked: string[]; sent: string[] }

const wallet = { type: KnownOrdinalWalletType.xpub, ordinalsAddress: ORDINALS.address!, ordinalsPublicKey: hex.encode(XONLY), paymentAddress: LEGACY.address!, paymentPublicKey: hex.encode(PUB) };
const deps = (coin: TxnOutput, calls: Calls) => ({
  openSends: openSendsWithoutNode(),
  getUtxos: async () => [coin], scan, network: Network.Mainnet, fundingTopology: 'derive' as const, catUtxoContent: oneCatUtxoPort,
  broadcast: async (raw: string) => { calls.sent.push(raw); return 'txid'; }, txStatus: async () => 'missing' as const, history: memoryWalletHistory(),
});
/** The person at the wallet outside the browser: records the PSBT handed out and gives nothing back. */
const handOut = (calls: Calls) => async (unsigned: { hex: string }): Promise<string> => { calls.asked.push(unsigned.hex); throw new Error('handed out'); };

interface Snap { previewUpToDate: boolean; fundingRecommendation: FundingRecommendation<AnnotatedFundingUtxo>; candidateFees: CandidateFeeRow[] }
async function ready<T extends { getSnapshot(): Snap; subscribe(l: () => void): () => void }>(o: T, priced: (o: T) => boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    const look = () => { if (o.getSnapshot().previewUpToDate && priced(o)) { stop(); resolve(); } };
    const stop = o.subscribe(() => queueMicrotask(look));
    queueMicrotask(look);
  });
}

/** The funding answer is there: a coin that pays, or the reason why none does. */
const decided = (o: { getSnapshot(): Snap }) => ['auto', 'expert-required'].includes(o.getSnapshot().fundingRecommendation.status);

const PAGES: Array<[string, (coin: TxnOutput, calls: Calls) => Promise<{ run: () => Promise<unknown>; snapshot: () => Snap }>]> = [
  ['mint', async (coin, calls) => {
    const o = new Cat21MintOrchestrator(deps(coin, calls));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    await ready(o, () => decided(o));
    return { run: () => o.mint(handOut(calls)), snapshot: () => o.getSnapshot() };
  }],
  ['transfer', async (coin, calls) => {
    const o = new Cat21TransferOrchestrator(deps(coin, calls));
    await o.setWallet(wallet);
    o.setCatUtxo({ ...CAT, catNumber: 1, catId: 'a'.repeat(64) });
    o.setRecipientAddress(ORDINALS.address!);
    o.setFeeRate(10);
    await ready(o, () => decided(o));
    return { run: () => o.transfer(handOut(calls)), snapshot: () => o.getSnapshot() };
  }],
  ['bid', async (coin, calls) => {
    const o = new Cat21CreateBidOrchestrator(deps(coin, calls));
    await o.setWallet(wallet);
    o.setTargetCat({ ...CAT, catNumber: 1, scriptPubKey: ORDINALS.script });
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setPriceSats(21_000);
    o.setSellerPaymentAddress(OTHER.address!);
    o.setFeeRate(10);
    await ready(o, () => decided(o));
    return { run: () => o.createBid(handOut(calls)), snapshot: () => o.getSnapshot() };
  }],
];

/** What the page says about `coin`, the only one there is. */
function shown(snap: Snap, coin: TxnOutput) {
  const { status, candidates } = snap.fundingRecommendation;
  const row = snap.candidateFees.find((f) => f.txid === coin.txid && f.vout === coin.vout);
  return { status, bucket: candidates[0].bucket, cannotPay: row?.unavailableReasonParts?.join(' '), line: expertRequiredListLine(snap.fundingRecommendation) };
}

describe.each(PAGES)('%s paid with a legacy coin', (_name, start) => {
  it.each(WRONG)('%s: refused, nothing handed out, nothing sent', async (_what, coin) => {
    const calls: Calls = { asked: [], sent: [] };
    const page = await start(coin, calls);
    await expect(page.run()).rejects.toMatchObject({ code: 'coin-details-differ', message: SENTENCE });
    expect(calls).toEqual({ asked: [], sent: [] });
    expect(shown(page.snapshot(), coin)).toEqual({
      status: 'expert-required', bucket: 'failed', cannotPay: SENTENCE,
      line: `${SENTENCE} Send plain bitcoin to your payment address.`,
    });
  });

  it('the previous transaction could not be read: refused as not checked, never as not matching', async () => {
    const calls: Calls = { asked: [], sent: [] };
    const coin = { ...COIN, transactionHex: undefined };
    const page = await start(coin, calls);
    await expect(page.run()).rejects.toMatchObject({ code: 'funding-blocked', cause: 'unknown-content' });
    expect(calls).toEqual({ asked: [], sent: [] });
    expect(shown(page.snapshot(), coin)).toEqual({
      status: 'expert-required', bucket: 'failed', cannotPay: UNCHECKED_LINE.text,
      line: 'What these coins carry could not be checked. Check again, or send plain bitcoin to your payment address.',
    });
  });

  it.each(MATCHING)('the matching coin from %s: the PSBT is handed out', async (_what, coin) => {
    const calls: Calls = { asked: [], sent: [] };
    const page = await start(coin, calls);
    await expect(page.run()).rejects.toThrow('handed out');
    expect({ asked: calls.asked.length, sent: calls.sent }).toEqual({ asked: 1, sent: [] });
  });
});

describe('the core calls, paid with a legacy coin', () => {
  const base = { walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress: LEGACY.address!, feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address' as const };
  const ports = (coin: TxnOutput, calls: Calls) => ({
    catUtxoContent: oneCatUtxoPort, scan, utxos: { spendableUtxos: async () => [coin] },
    sign: { sign: async () => { calls.asked.push('sign'); return { hex: '00', weight: 600 }; } },
    broadcast: { broadcast: async (raw: string) => { calls.sent.push(raw); return { txid: 't', channel: 'mempool' as const }; } },
    signBid: { signBuyerInputs: async (psbt: Uint8Array) => { calls.asked.push('sign'); return psbt; } },
  });
  const CORES: Array<[string, (coin: TxnOutput, calls: Calls) => Promise<unknown>]> = [
    ['executeMint', (coin, calls) => executeMint({ ...base, recipientAddress: ORDINALS.address! }, ports(coin, calls), { assetSpend: 'refuse' })],
    ['executeTransfer', (coin, calls) => executeTransfer({ ...base, ordinalsPublicKey: XONLY, ordinalsAddress: ORDINALS.address!, catUtxo: CAT, expectedCatId: 'a'.repeat(64), recipientAddress: ORDINALS.address! }, ports(coin, calls), { assetSpend: 'refuse' })],
    ['createBid', (coin, calls) => createBid({
      ...base, buyerReceiveAddress: ORDINALS.address!, sellerPaymentAddress: OTHER.address!, targetCat: { ...CAT, scriptPubKey: ORDINALS.script },
      expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 21_000,
    }, ports(coin, calls), { assetSpend: 'refuse' })],
  ];

  it.each(CORES.flatMap(([name, call]) => WRONG.map(([what, coin]) => [name, what, call, coin] as const)))('%s, %s: refused before the signer', async (_name, _what, call, coin) => {
    const calls: Calls = { asked: [], sent: [] };
    await expect(call(coin, calls)).rejects.toMatchObject({ code: 'coin-details-differ', message: SENTENCE });
    expect(calls).toEqual({ asked: [], sent: [] });
  });

  it.each(CORES.flatMap(([name, call]) => MATCHING.map(([what, coin]) => [name, what, call, coin] as const)))('%s, the matching coin from %s: the signer is asked', async (_name, _what, call, coin) => {
    const calls: Calls = { asked: [], sent: [] };
    await call(coin, calls).catch(() => undefined);
    expect(calls.asked).toEqual(['sign']);
  });
});

it('the refusal says for sure that nothing was sent, unless this transaction went out before', () => {
  const { code } = describeTxFailure(SENTENCE);
  expect({ code, first: isSurelyUnsent(code, { sentBefore: false }), again: isSurelyUnsent(code, { sentBefore: true }) })
    .toEqual({ code: 'coin-details-differ', first: true, again: false });
});

/**
 * A coinbase transaction of block 824205 with a witness, paying a P2PKH
 * address whose key a later spend showed. Bytes and txid as our Esplora server
 * gave them on 2026-12-24, so this txid comes from no code of this package.
 */
describe('a coin of a real transaction with a witness', () => {
  const transactionHex = '010000000001010000000000000000000000000000000000000000000000000000000000000000ffffffff61031f930c1a2f5669614254432f4d696e6564206279206a6972696b61726c2f2cfabe6d6da363da4c0e6e8c0bf929b49bd5b23f7fe19f75bc60dd1ec6b358f5de2a92a61d1000000000000000107e28cf0077c2f1cfd4ab8d008097020000000000ffffffff034674b828000000001976a914536ffa992491508dca0354e52f32a3a7a679a53a88ac00000000000000002b6a2952534b424c4f434b3a87fb4fe02fa1b2ed41bffd61e06224ef973e85b911d659600e50a919005aed8f0000000000000000266a24aa21a9eda4fd540d8ce2c2d9555cbf9542d1b348bd195a1642bcffc5719e8f5f4c31bd400120000000000000000000000000000000000000000000000000000000000000000000000000';
  const paymentPublicKey = hex.decode('031277e88390c528ef8efac312d77d0566f756ed54046b8ba557a15b088b86e20b');
  const input = (txid: string) => prepareCat21Input({
    utxo: { txid, vout: 0, value: 683_177_030, status: { confirmed: true }, transactionHex },
    paymentPublicKey, paymentAddress: '18cBEMRxXHqzWWCxZNtU91F5sbUNKhL5PX', isSimulation: false, network: Network.Mainnet,
  });

  it('is used under its own txid, with the bytes as they came', () => {
    const { txid, nonWitnessUtxo } = input('f70e24816613065f63bba050e49a1be16f315669eabc3bac054d72ad006e963c');
    expect([txid, hex.encode(nonWitnessUtxo!)]).toEqual(['f70e24816613065f63bba050e49a1be16f315669eabc3bac054d72ad006e963c', transactionHex]);
  });

  it('is refused under another txid', () => {
    let refusal: unknown;
    try { input('e70e24816613065f63bba050e49a1be16f315669eabc3bac054d72ad006e963c'); } catch (err) { refusal = err; }
    expect(refusal).toMatchObject({ code: 'coin-details-differ', detail: 'the previous transaction has another txid' });
  });
});
