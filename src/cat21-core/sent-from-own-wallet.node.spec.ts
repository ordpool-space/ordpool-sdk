/**
 * @test-kind unit
 * Real:   the mint, transfer and accept-bid orchestrators, the watch-only signer, keys and signatures, the wallet history
 * Faked:  the coins, the scan, the node's answers, the person at the wallet
 * Proves: when a wallet outside the browser has sent what it signed, the action counts as done; when that cannot be
 *         told, nothing is called unsent; and a second try never spends a coin that carries a cat by itself
 */
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import type { BroadcastOutcomeUnknownError } from '../cat21-broadcast/broadcast-response.js';
import { COIN_SPENT_SENTENCES } from '../cat21-broadcast/tx-failure-message.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ONE_CAT_ID, oneCatUtxoPort, unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const ORDINALS_KEY = new Uint8Array(32).fill(0xcd);
const BUYER_KEY = new Uint8Array(32).fill(0x01);
const paymentPublicKey = secp256k1.getPublicKey(PAYMENT_KEY, true);
const ordinalsPublicKey = schnorr.getPublicKey(ORDINALS_KEY);
const wallet = {
  type: KnownOrdinalWalletType.xpub,
  paymentAddress: btc.p2wpkh(paymentPublicKey, btc.NETWORK).address!,
  paymentPublicKey: hex.encode(paymentPublicKey),
  ordinalsAddress: btc.p2tr(ordinalsPublicKey, undefined, btc.NETWORK).address!,
  ordinalsPublicKey: hex.encode(ordinalsPublicKey),
};
const RECIPIENT = btc.p2tr(schnorr.getPublicKey(BUYER_KEY), undefined, btc.NETWORK).address!;
const coin: TxnOutput = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
/** What the wallet holds once its own mint or transfer is out: a coin with a cat on it. */
const catCoin: TxnOutput = { txid: 'd'.repeat(64), vout: 0, status: { confirmed: false }, value: 90_000 };
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const CAT_SCRIPT = btc.p2tr(schnorr.getPublicKey(ORDINALS_KEY), undefined, btc.NETWORK).script;

/** What the wallet does with the unsigned PSBT when the person confirms. */
const signWith = (keys: Uint8Array[]) => async ({ base64: unsigned }: { base64: string }): Promise<string> => {
  const tx = btc.Transaction.fromPSBT(base64.decode(unsigned), { allowUnknownInputs: true, allowUnknownOutputs: true });
  // A wallet knows the key behind its own taproot coin; a bid names only the script.
  for (let i = 0; i < tx.inputsLength; i++) {
    const { witnessUtxo, finalScriptWitness } = tx.getInput(i);
    if (!finalScriptWitness && witnessUtxo && hex.encode(witnessUtxo.script) === hex.encode(CAT_SCRIPT)) {
      tx.updateInput(i, { tapInternalKey: schnorr.getPublicKey(ORDINALS_KEY) }, true);
    }
  }
  for (const key of keys) tx.sign(key, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
  tx.finalize();
  return base64.encode(tx.toPSBT());
};

function bidOnTheCat(): string {
  const buyer = secp256k1.getPublicKey(BUYER_KEY, true);
  const buyerAddress = btc.p2wpkh(buyer, btc.NETWORK).address!;
  const built = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { ...CAT, scriptPubKey: CAT_SCRIPT },
    buyerInputs: [prepareBidBuyerInput({
      utxo: { ...coin, txid: 'b'.repeat(64) }, paymentPublicKey: buyer, paymentAddress: buyerAddress, isSimulation: false, network: Network.Mainnet,
    })],
    destinations: {
      buyerReceiveAddress: btc.p2tr(schnorr.getPublicKey(BUYER_KEY), undefined, btc.NETWORK).address!,
      sellerPaymentAddress: wallet.paymentAddress,
      buyerChangeAddress: buyerAddress,
    },
    priceSats: 21_000,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_KEY, 1);
  return base64.encode(tx.toPSBT());
}

/** How the node answers: `reason` to the sending, or `answer` where it takes the transaction, and `status` to the question for it. */
interface Node { reason: string; answer?: string; status: () => Promise<TxChainStatus> }
type Orchestrator = Cat21MintOrchestrator | Cat21TransferOrchestrator | Cat21AcceptBidOrchestrator;

function setUp({ reason, answer, status }: Node) {
  const out = { sent: [] as string[], asked: [] as string[], coins: [coin], history: memoryWalletHistory() };
  const broadcast = async (h: string): Promise<string> => { out.sent.push(h); if (answer !== undefined) return answer; throw new Error(`broadcast HTTP 400: sendrawtransaction RPC error: {"code":-25,"message":"${reason}"}`); };
  const txStatus = async (txid: string) => { out.asked.push(txid); return status(); };
  const deps = {
    getUtxos: async () => out.coins, scan: { classify: async (outpoint: string) => (outpoint.startsWith(catCoin.txid) ? 'has-assets' as const : 'clean' as const) },
    network: Network.Mainnet, broadcast, txStatus, history: out.history,
  };
  return { out, deps };
}
const until = <S>(o: { subscribe(l: (s: S) => void): () => void }, pred: (s: S) => boolean) => new Promise<void>((resolve) => { o.subscribe((s) => { if (pred(s)) resolve(); }); });

const FLOWS: Record<'mint' | 'transfer' | 'accept', (node: Node) => Promise<{ out: ReturnType<typeof setUp>['out']; o: Orchestrator; act: () => Promise<unknown> }>> = {
  mint: async (node) => {
    const { out, deps } = setUp(node);
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), ...deps, catUtxoContent: unreadCatUtxoPort });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    return { out, o, act: () => o.mint(signWith([PAYMENT_KEY])) };
  },
  transfer: async (node) => {
    const { out, deps } = setUp(node);
    const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), ...deps, catUtxoContent: oneCatUtxoPort });
    await o.setWallet(wallet);
    o.setCatUtxo({ ...CAT, catNumber: 42, catId: 'a'.repeat(64) });
    o.setRecipientAddress(RECIPIENT);
    o.setFeeRate(10);
    await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.simulation !== null);
    return { out, o, act: () => o.transfer(signWith([PAYMENT_KEY, ORDINALS_KEY])) };
  },
  accept: async (node) => {
    const { out, deps } = setUp(node);
    const o = new Cat21AcceptBidOrchestrator({ openSends: openSendsWithoutNode(), ...deps, catUtxoContent: oneCatUtxoPort, broadcast: async (h) => ({ txid: await deps.broadcast(h), channel: 'mempool' }) });
    await o.setWallet(wallet);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(wallet.paymentAddress));
    o.setFloorPriceSats(21_000);
    o.setPastedBid(bidOnTheCat());
    return { out, o, act: () => o.acceptBid(signWith([ORDINALS_KEY])) };
  },
};
const MISSING = 'bad-txns-inputs-missingorspent';

describe.each(['mint', 'transfer', 'accept'] as const)('%s, sent by the wallet that signed it', (flow) => {
  it('the node refuses what was exported: nothing is called unsent', async () => {
    const { o, act } = await FLOWS[flow]({ reason: 'min relay fee not met', status: async () => 'missing' });
    await expect(act()).rejects.toThrow('min relay fee not met');
    expect([o.getSnapshot().failureCode, o.getSnapshot().userMessage]).toEqual([
      'fee-below-relay-minimum',
      'The fee rate is below what Bitcoin nodes accept right now. Check your wallet activity before you try again: if you sent this before, it may already be on its way. Raise the fee rate and try again.',
    ]);
  });

  it.each<[string, TxChainStatus]>([[MISSING, 'confirmed'], [MISSING, 'mempool'], ['Inputs missing or spent', 'confirmed']])(
    '"%s" and the node has it (%s): done, without an error', async (reason, status) => {
      const { out, o, act } = await FLOWS[flow]({ reason, status: async () => status });
      await act();
      const txid = txidOf(out.sent[0]);
      const s = o.getSnapshot();
      expect([out.asked, s.state, s.successTxId, s.userMessage]).toEqual([[txid], 'success', txid, null]);
    });

  it.each(['txn-already-known', 'txn-same-nonwitness-data-in-mempool', 'Transaction outputs already in utxo set'])('"%s": done without asking', async (reason) => {
    const { out, o, act } = await FLOWS[flow]({ reason, status: async () => 'missing' });
    await act();
    expect([out.asked, o.getSnapshot().state, o.getSnapshot().successTxId]).toEqual([[], 'success', txidOf(out.sent[0])]);
  });

  it.each<[string, Node['status']]>([
    ['does not have it', async () => 'missing'],
    ['does not answer', async () => { throw new Error('unavailable'); }],
  ])('the coin is gone and the node %s: nothing is called unsent', async (_, status) => {
    const { out, o, act } = await FLOWS[flow]({ reason: MISSING, status });
    await expect(act()).rejects.toThrow(COIN_SPENT_SENTENCES[flow]);
    const s = o.getSnapshot();
    expect([s.state, s.failureCode, s.userMessage]).toEqual(['error', `${flow}-coin-spent`, COIN_SPENT_SENTENCES[flow]]);
    expect(out.history.entries.map((e) => e.status)).toEqual(flow === 'mint' ? ['pending'] : []);
  });

  it('the server answers with the txid of another transaction: it is not shown as the result, and nothing is called unsent', async () => {
    const other = 'f'.repeat(64);
    const { out, o, act } = await FLOWS[flow]({ reason: '', answer: other, status: async () => 'missing' });
    const err = await act().then(() => null, (e: BroadcastOutcomeUnknownError) => e);
    const s = o.getSnapshot();
    expect([err?.signedTx, s.state, s.failureCode, s.successTxId]).toEqual([{ txid: txidOf(out.sent[0]), hex: out.sent[0] }, 'error', 'broadcast-outcome-unknown', null]);
    expect(out.history.entries.map((e) => e.status)).toEqual(flow === 'mint' ? ['pending'] : []);
  });

  it('any other refusal is told as it is', async () => {
    const { out, o, act } = await FLOWS[flow]({ reason: 'min relay fee not met, 100 < 141', status: async () => 'confirmed' });
    await expect(act()).rejects.toThrow('min relay fee not met');
    expect([out.asked, o.getSnapshot().failureCode]).toEqual([[], 'fee-below-relay-minimum']);
  });
});

it.each(['mint', 'transfer'] as const)('%s: a second try with the coins read again does not take the coin with the cat', async (flow) => {
  const { out, o, act } = await FLOWS[flow]({ reason: MISSING, status: async () => 'missing' });
  await expect(act()).rejects.toThrow();
  out.coins = [catCoin];
  // One address for everything: a coin with an asset is never taken without the person choosing it.
  const single = { ...wallet, paymentAddress: wallet.ordinalsAddress };
  await (o as Cat21MintOrchestrator).setWallet(single);
  if (flow === 'transfer') { (o as Cat21TransferOrchestrator).setCatUtxo({ ...CAT, catNumber: 42, catId: 'a'.repeat(64) }); (o as Cat21TransferOrchestrator).setRecipientAddress(RECIPIENT); }
  (o as Cat21MintOrchestrator).setFeeRate(11);
  await until(o as Cat21MintOrchestrator, (s) => s.previewUpToDate && s.fundingRecommendation.status === 'expert-required');
  await expect(act()).rejects.toMatchObject({ name: 'FundingBlockedError' });
  expect(out.sent).toHaveLength(1);
});

it('the sentences', () => {
  expect(COIN_SPENT_SENTENCES).toEqual({
    mint: 'The coin that pays for this mint is already spent. If you sent it from your wallet, your cat is on its way. If you did not, refresh your wallet and start again.',
    transfer: 'A coin of this transfer is already spent. If you sent it from your wallet, your cat is on its way. If you did not, refresh your wallet and start again.',
    accept: 'A coin of this sale is already spent. If you sent it from your wallet, the sale is on its way. If you did not, refresh your wallet and check the bid again.',
  });
});
