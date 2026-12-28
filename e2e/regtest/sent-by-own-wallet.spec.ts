/**
 * @test-kind chain
 * Real:   the mint, transfer, accept-bid and inscribe orchestrators, the wallet history, the watch-only signer, bitcoind, esplora, cat21-ord, stock ord
 * Faked:  the person at the wallet: signs with throwaway keys and, per case, sends the signed transaction itself first;
 *         a connection that breaks before the answer
 * Proves: a wallet that sends what it signed leaves the page with a success and the cat where it belongs; a coin
 *         that was spent in another transaction never counts as one; an exported inscription is finished from the
 *         stored history alone, after a reload and also when the older of two exports was the one sent; a transaction
 *         whose answer got lost stays on the page's list after a disconnect until the node says what became of it, and
 *         the second one of an inscribe follows by itself; when the wallet replaced the first one with a higher fee,
 *         the second one is made again and the inscription arrives, and nothing is sent when other sats would carry it;
 *         the amount of an inscription that became impossible comes back on a click, also from a page loaded later with
 *         the stored key, for a batch and for one with a parent; the key is stored until that is six blocks deep
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { buildCat21BidPsbt } from '../../src/cat21-bid/cat21-bid.helper';
import { Cat21AcceptBidOrchestrator } from '../../src/cat21-bid/cat21-accept-bid-orchestrator';
import { broadcastVia } from '../../src/cat21-broadcast/broadcast-response';
import { COIN_SPENT_SENTENCES } from '../../src/cat21-broadcast/tx-failure-message';
import { Cat21MintOrchestrator } from '../../src/cat21-mint/cat21-mint-orchestrator';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Cat21TransferOrchestrator } from '../../src/cat21-transfer/cat21-transfer-orchestrator';
import { parseCatId } from '../../src/cat21-core/cat-id';
import { esploraTxStatus, pageQueue } from '../../src/inscribe/inscribe-history';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { InscribeMintOrchestrator } from '../../src/inscribe/inscribe-mint-orchestrator';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import { refreshWalletHistory, type WalletHistoryStores } from '../../src/history/wallet-history-store';
import { AMOUNT_BACK_SENT, FEE_RAISED_KEEP_PAGE, KEEP_FIRST_FEE, OPEN_INSCRIBE_REMADE, OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_SEND_REPLACED, OPEN_SEND_SENT, OpenSends, REPEAT_INSCRIBE, SENT_GONE_MS, type OpenSend } from '../../src/history/open-sends';
import { historyEntryTxid } from '../../src/history/wallet-history';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { toPaymentAddress } from '../../src/wallet/address-types';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { SPENT_ON_REFUSAL } from '../chain/esplora-differences';
import { esploraServer } from '../stack-ports';
import {
  esploraUrl, mempoolApiUrl, ordStockUrl, ordUrl,
  cat21OrdKeyOfMint, fundCommonSats, getCat21OrdOutputCats, getOrdInscription, getStockOrdContent, getStockOrdOutputInscriptions, getUtxos, mineBlocks, mineIndexed, postTx, seedInscribedCoin, seedListedCat, waitForCatAtAddress,
  rpc, waitForEsploraSync, waitForOrdReady, waitForRelay, waitForOrdStockInscription, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync, waitForTxConfirmed, waitForUtxoAt,
} from './regtest-helpers';
import { openSendsWithoutNode } from '../../src/testing/open-sends';

const net = toScureNetwork(Network.Regtest);
const PRICE_SATS = 50_000;

/** A payment and an ordinals address with throwaway keys, connected as a watch-only wallet. */
function newWallet() {
  const payment = secp256k1.utils.randomPrivateKey();
  const ordinals = secp256k1.utils.randomPrivateKey();
  const paymentPublicKey = secp256k1.getPublicKey(payment, true);
  const ordinalsPublicKey = schnorr.getPublicKey(ordinals);
  const paymentCoin = btc.p2wpkh(paymentPublicKey, net);
  const ordinalsCoin = btc.p2tr(ordinalsPublicKey, undefined, net);
  if (paymentCoin.address === undefined || ordinalsCoin.address === undefined) throw new Error('no address for the generated keys');
  return {
    keys: [payment, ordinals], paymentPublicKey, ordinalsPublicKey, paymentScript: paymentCoin.script, ordinalsScript: ordinalsCoin.script,
    context: {
      type: KnownOrdinalWalletType.xpub,
      paymentAddress: paymentCoin.address, paymentPublicKey: hex.encode(paymentPublicKey),
      ordinalsAddress: ordinalsCoin.address, ordinalsPublicKey: hex.encode(ordinalsPublicKey),
    },
  };
}
type Wallet = ReturnType<typeof newWallet>;

/** Signs every input that belongs to `w` and leaves the others alone. */
function signAsWallet(tx: btc.Transaction, w: Wallet): void {
  for (let i = 0; i < tx.inputsLength; i++) {
    const script = hex.encode(tx.getInput(i).witnessUtxo?.script ?? new Uint8Array());
    if (script === hex.encode(w.paymentScript)) tx.signIdx(w.keys[0], i, [btc.SigHash.ALL]);
    if (script !== hex.encode(w.ordinalsScript)) continue;
    tx.updateInput(i, { tapInternalKey: w.ordinalsPublicKey }, true);
    tx.signIdx(w.keys[1], i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
  }
}

/** A signed transaction that spends `coins` of `w` into one output at `to`. */
function spendAll(w: Wallet, coins: Array<{ txid: string; vout: number; value: number; script: Uint8Array }>, to: string): string {
  const tx = new btc.Transaction();
  for (const c of coins) tx.addInput({ txid: c.txid, index: c.vout, witnessUtxo: { script: c.script, amount: BigInt(c.value) } });
  tx.addOutputAddress(to, BigInt(coins.reduce((sum, c) => sum + c.value, 0) - 1_000), net);
  signAsWallet(tx, w);
  tx.finalize();
  return tx.hex;
}

async function mineAndIndex(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

/** The person at the wallet: signs, then does `before` with the signed transaction, then hands the PSBT back to the page. */
const wallet = (w: Wallet, before: (signedHex: string) => Promise<void>) => async (unsigned: { base64: string }): Promise<string> => {
  const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true, allowUnknownOutputs: true });
  signAsWallet(tx, w);
  tx.finalize();
  await before(tx.hex);
  return base64.encode(tx.toPSBT());
};
const sendsItself = async (signedHex: string) => { await postTx(signedHex); };
const sendsItselfAndABlockComes = async (signedHex: string) => { await postTx(signedHex); await mineAndIndex(); };
const SELF_SENT: Array<[string, (signedHex: string) => Promise<void>]> = [
  ['is in the mempool', sendsItself],
  ['is in a block', sendsItselfAndABlockComes],
];

const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});
/** What `OpenSends` reads the content of a coin with. */
const coinReader = { scan: scanner, catUtxoContent: scanner };
const send = broadcastVia((body) => fetch(`${esploraUrl()}/tx`, { method: 'POST', body }));
const deps = () => ({
  openSends: openSendsWithoutNode(),
  getUtxos: (address: string) => getUtxos(address), scan: scanner, catUtxoContent: scanner, network: Network.Regtest,
  fundingTopology: 'derive' as const, broadcast: send, txStatus: esploraTxStatus([esploraUrl()]), history: memoryWalletHistory(),
});

function until<S>(o: { subscribe(l: (s: S) => void): () => void }, what: string, pred: (s: S) => boolean, timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let last: S | undefined;
    const timer = setTimeout(() => reject(new Error(`${what} not reached; last snapshot: ${JSON.stringify(last, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`)), timeoutMs);
    o.subscribe((s) => { last = s; if (pred(s)) { clearTimeout(timer); resolve(); } });
  });
}

async function readyToMint(w: Wallet) {
  await fundCommonSats(w.context.paymentAddress, 0.001);
  const d = deps();
  const o = new Cat21MintOrchestrator(d);
  await o.setWallet(w.context);
  o.setFeeRate(2);
  await until(o, 'a coin for the mint', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
  return { o, history: d.history };
}

async function readyToAccept(seller: Wallet) {
  const cat = await seedListedCat({ ordinalsAddress: seller.context.ordinalsAddress, valueSats: 3_000 });
  const buyer = newWallet();
  await fundCommonSats(buyer.context.paymentAddress, 0.002);
  const coin = await waitForUtxoAt(buyer.context.paymentAddress, 200_000);
  const bid = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.xpub, network: Network.Regtest,
    sellerInput: { txid: cat.txid, vout: cat.vout, value: cat.value, scriptPubKey: seller.ordinalsScript },
    buyerInputs: [{ txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: buyer.paymentScript }],
    destinations: {
      buyerReceiveAddress: buyer.context.ordinalsAddress, sellerPaymentAddress: seller.context.paymentAddress, buyerChangeAddress: buyer.context.paymentAddress,
    },
    priceSats: PRICE_SATS, feeSats: 1_500,
  });
  const signed = btc.Transaction.fromPSBT(bid.psbt, { allowUnknownInputs: true });
  signed.signIdx(buyer.keys[0], 1, [btc.SigHash.ALL]);

  const o = new Cat21AcceptBidOrchestrator({ ...deps(), broadcast: async (h) => ({ txid: await send(h), channel: 'mempool' }) });
  await o.setWallet(seller.context);
  o.setExpectedNames({ catIds: [parseCatId(cat.txid)], inscriptionIds: [] });
  o.setExpectedCatUtxo({ txid: cat.txid, vout: cat.vout });
  o.setExpectedSellerPaymentAddress(toPaymentAddress(seller.context.paymentAddress));
  o.setFloorPriceSats(PRICE_SATS);
  o.setPastedBid(base64.encode(signed.toPSBT()));
  expect([o.getSnapshot().state, o.getSnapshot().userMessage]).toEqual(['parsed', null]);
  return { o, cat, buyer, coin };
}

describe('the wallet sent the signed transaction itself', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it.each(SELF_SENT)('mint: it %s, and the page reports the cat', async (_, before) => {
    const w = newWallet();
    const { o, history } = await readyToMint(w);
    const { txId } = await o.mint(wallet(w, before));
    await mineAndIndex();
    await waitForTxConfirmed(txId);
    const cat = await waitForCatAtAddress(cat21OrdKeyOfMint(txId), w.context.ordinalsAddress);
    expect([cat.satpoint, o.getSnapshot().state, o.getSnapshot().userMessage]).toEqual([`${txId}:0:0`, 'success', null]);
    expect(history.entries.map((e) => e.status)).toEqual(['pending']);
  });

  it('mint: it is in a block and all its outputs have moved on, so the server refuses it; the page still reports the cat', async () => {
    const w = newWallet();
    const { o } = await readyToMint(w);
    const next = newWallet().context.ordinalsAddress;
    const { txId } = await o.mint(wallet(w, async (signedHex) => {
      await sendsItselfAndABlockComes(signedHex);
      const tx = btc.Transaction.fromRaw(hex.decode(signedHex));
      await postTx(spendAll(w, [w.ordinalsScript, w.paymentScript].map((script, vout) => ({ txid: tx.id, vout, value: Number(tx.getOutput(vout).amount), script })), next));
      await mineAndIndex();
      await expect(postTx(signedHex)).rejects.toThrow(SPENT_ON_REFUSAL[esploraServer()].sent);
    }));
    expect([(await waitForCatAtAddress(cat21OrdKeyOfMint(txId), next)).address, o.getSnapshot().state]).toEqual([next, 'success']);
  });

  it('mint: its coin went into another transaction, so nothing is reported as sent or as not sent', async () => {
    const w = newWallet();
    const { o, history } = await readyToMint(w);
    const coin = await waitForUtxoAt(w.context.paymentAddress, 100_000);
    await expect(o.mint(wallet(w, async () => {
      await postTx(spendAll(w, [{ ...coin, script: w.paymentScript }], newWallet().context.paymentAddress));
      await mineAndIndex();
    }))).rejects.toThrow(COIN_SPENT_SENTENCES.mint);
    const s = o.getSnapshot();
    expect([s.state, s.failureCode, s.userMessage, s.successTxId]).toEqual(['error', 'mint-coin-spent', COIN_SPENT_SENTENCES.mint, null]);
    expect(history.entries.map((e) => e.status)).toEqual(['pending']);
  });

  it.each(SELF_SENT)('transfer: it %s, and the same cat is at the recipient', async (_, before) => {
    const w = newWallet();
    const cat = await seedListedCat({ ordinalsAddress: w.context.ordinalsAddress, valueSats: 3_000 });
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const recipient = newWallet().context.ordinalsAddress;
    const earlier = await getOrdInscription(cat.inscriptionId);
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(w.context);
    o.setCatUtxo({ txid: cat.txid, vout: cat.vout, value: cat.value, catNumber: cat.catNumber, catId: cat.txid });
    o.setRecipientAddress(recipient);
    o.setFeeRate(2);
    await until(o, 'a preview of the transfer', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.simulation !== null);
    const { txId } = await o.transfer(wallet(w, before));
    await mineAndIndex();
    const later = await waitForCatAtAddress(cat.inscriptionId, recipient);
    expect([earlier.number, earlier.address]).toEqual([cat.catNumber, w.context.ordinalsAddress]);
    expect([later.number, later.address, later.satpoint, later.value]).toEqual([cat.catNumber, recipient, `${txId}:0:0`, 3_000]);
    expect([o.getSnapshot().state, o.getSnapshot().userMessage]).toEqual(['success', null]);
  });

  it.each(SELF_SENT)('accepting a bid: it %s, the cat is at the buyer and the price at the seller', async (_, before) => {
    const seller = newWallet();
    const { o, cat, buyer } = await readyToAccept(seller);
    const { txid } = await o.acceptBid(wallet(seller, before));
    await mineAndIndex();
    const moved = await waitForCatAtAddress(cat.inscriptionId, buyer.context.ordinalsAddress);
    const paid = (await getUtxos(seller.context.paymentAddress)).map((u) => [u.txid, u.vout, u.value]);
    expect([moved.number, moved.satpoint, moved.value]).toEqual([cat.catNumber, `${txid}:0:0`, 3_000]);
    expect(paid).toEqual([[txid, 1, PRICE_SATS + 3_000]]);
    expect([o.getSnapshot().state, o.getSnapshot().userMessage]).toEqual(['success', null]);
  });

  it('accepting a bid: the buyer spent their coin elsewhere, so there is no success and the cat stays with the seller', async () => {
    const seller = newWallet();
    const { o, cat, buyer, coin } = await readyToAccept(seller);
    await expect(o.acceptBid(wallet(seller, async () => {
      await postTx(spendAll(buyer, [{ ...coin, script: buyer.paymentScript }], newWallet().context.paymentAddress));
      await mineAndIndex();
    }))).rejects.toThrow(COIN_SPENT_SENTENCES.accept);
    await mineAndIndex();
    const s = o.getSnapshot();
    expect([s.state, s.failureCode, s.successTxId]).toEqual(['error', 'accept-coin-spent', null]);
    const { number, address, satpoint } = await getOrdInscription(cat.inscriptionId);
    expect([number, address, satpoint]).toEqual([cat.catNumber, seller.context.ordinalsAddress, cat.satpoint]);
    expect(await getUtxos(seller.context.paymentAddress)).toEqual([]);
  });
});

describe('the connection broke before the answer', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  const page = () => new OpenSends(() => esploraHistoryNode([esploraUrl()]));
  /** The one entry of the list, once it is in this state. */
  async function entryIs(open: OpenSends, state: OpenSend['state']): Promise<OpenSend> {
    await until(open, `an entry that is ${state}`, (list: readonly OpenSend[]) => list.length === 1 && list[0].state === state);
    return open.list[0];
  }

  /** A transfer that `broadcast` handles, with the wallet disconnected after it failed. */
  async function lostTransfer(broadcast: (signedHex: string, w: Wallet) => Promise<void>) {
    const w = newWallet();
    const cat = await seedListedCat({ ordinalsAddress: w.context.ordinalsAddress, valueSats: 3_000 });
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const recipient = newWallet().context.ordinalsAddress;
    const open = page();
    let signed = '';
    const o = new Cat21TransferOrchestrator({ ...deps(), openSends: open, broadcast: async (h) => { signed = h; await broadcast(h, w); throw new Error('Failed to fetch'); } });
    await o.setWallet(w.context);
    o.setCatUtxo({ txid: cat.txid, vout: cat.vout, value: cat.value, catNumber: cat.catNumber, catId: cat.txid });
    o.setRecipientAddress(recipient);
    o.setFeeRate(2);
    await until(o, 'a preview of the transfer', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.simulation !== null);
    await expect(o.transfer(wallet(w, async () => {}))).rejects.toThrow('Failed to fetch');
    await o.setWallet(null);
    const txid = btc.Transaction.fromRaw(hex.decode(signed)).id;
    expect(open.list).toEqual([expect.objectContaining({ action: 'transfer', state: 'unclear', txid, sendingAddress: w.context.paymentAddress })]);
    expect(open.list[0].coins).toContain(`${cat.txid}:${cat.vout}`);
    return { open, txid, cat, recipient };
  }

  it('transfer: it went out all the same, and the page says so after the wallet is gone', async () => {
    const { open, txid, cat, recipient } = await lostTransfer(async (h) => { await postTx(h); });
    expect(await entryIs(open, 'sent')).toMatchObject({ txid, sentence: OPEN_SEND_SENT });
    await mineAndIndex();
    expect((await waitForCatAtAddress(cat.inscriptionId, recipient)).satpoint).toBe(`${txid}:0:0`);
  });

  it('transfer: it never went out and its coin is spent in a block, so the page says it cannot go through any more', async () => {
    const { open, cat, recipient } = await lostTransfer(async (_, w) => {
      await postTx(spendAll(w, [{ ...await waitForUtxoAt(w.context.paymentAddress, 100_000), script: w.paymentScript }], newWallet().context.paymentAddress));
      await mineAndIndex();
    });
    expect(await entryIs(open, 'replaced')).toMatchObject({ sentence: OPEN_SEND_REPLACED });
    expect((await getOrdInscription(cat.inscriptionId)).address).not.toBe(recipient);
  });

  it('inscribe: only the first one went out; the page warns before the same content again, sends the second one by itself, and both arrive', async () => {
    const w = newWallet();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const open = page();
    const transport = esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() });
    const broken = async (): Promise<never> => { throw new Error('Failed to fetch'); };
    const o = new InscribeMintOrchestrator({
      ...deps(), openSends: open,
      transport: { ...transport, submitPackage: async ([commit]) => { await postTx(commit); return broken(); }, sendTransaction: broken },
    });
    const text = `the answer got lost, ${w.context.paymentAddress}`;
    const content = { source: { kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain;charset=utf-8' } };
    await o.setWallet(w.context);
    o.setContent(content);
    o.setFeeRate(2);
    await until(o, 'a coin for the inscription', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    await expect(o.mint(wallet(w, async () => {}))).rejects.toThrow();
    await o.setWallet(null);
    o.setContent(content);
    const [entry] = open.list;
    expect(entry).toMatchObject({ action: 'inscribe', state: 'unclear' });
    expect(o.getSnapshot().openInscribes).toEqual([entry.id]);

    const { txid, second } = await entryIs(open, 'sent');
    // It is out now, so the same content again would surely be paid for twice.
    expect(o.getSnapshot().openInscribes).toEqual([entry.id]);
    if (txid === null || second === null) throw new Error('an inscribe has both ids');
    await mineAndIndex();
    await waitForTxConfirmed(txid);
    const id = `${second.txid}i0`;
    expect((await waitForOrdStockInscription(id)).address).toBe(w.context.ordinalsAddress);
    expect(new TextDecoder().decode((await getStockOrdContent(id)).bytes)).toBe(text);
  });

  it('inscribe: the pair reaches the node long after the failure; the same content is refused until it is confirmed, on this page and after a reload, up to six confirmations', async () => {
    const w = newWallet();
    // One coin for each try: the page would not offer the first one again.
    await fundCommonSats(w.context.paymentAddress, 0.001);
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const history = memoryWalletHistory();
    const transport = esploraInscribeTransport([esploraUrl()], { history });
    let pair: string[] = [];
    const lost = async (): Promise<never> => { throw new Error('Failed to fetch'); };
    const content = { source: { kind: 'file' as const, body: new TextEncoder().encode(`it came late, ${w.context.paymentAddress}`), contentType: 'text/plain;charset=utf-8' } };
    /** The form is filled in and a click could pay. */
    const fill = async (o: InscribeMintOrchestrator) => {
      o.setContent(content);
      o.setFeeRate(2);
      await until(o, 'a coin for the inscription', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    };
    /** A loaded page: its own list and form, over what the browser keeps. */
    const load = async (over: Partial<typeof transport> = {}) => {
      const open = page();
      const o = new InscribeMintOrchestrator({ ...deps(), openSends: open, transport: { ...transport, ...over } });
      await o.setWallet(w.context);
      await fill(o);
      return { open, o };
    };
    let asked = 0;
    const again = (o: InscribeMintOrchestrator) => o.mint(async () => { asked++; throw new Error('the wallet was asked'); });
    const REFUSED = { code: 'repeat-not-confirmed', userMessage: REPEAT_INSCRIBE.file.warning };

    const { open, o } = await load({ submitPackage: async (hexes) => { pair = [...hexes]; return lost(); }, sendTransaction: lost });
    await expect(o.mint(wallet(w, async () => {}))).rejects.toThrow();
    o.reset();
    await fill(o);
    const [entry] = open.list;
    expect(entry).toMatchObject({ action: 'inscribe', state: 'unclear' });
    await expect(again(o)).rejects.toMatchObject(REFUSED);

    expect(await transport.submitPackage(pair)).toEqual([expect.objectContaining({ result: expect.objectContaining({ package_msg: 'success' }) })]);
    const { txid, second } = await entryIs(open, 'sent');
    expect(o.getSnapshot().openInscribes).toEqual([entry.id]);
    await expect(again(o)).rejects.toMatchObject(REFUSED);

    /** What a page opened now says about this content. */
    const afterReload = async () => {
      const reloaded = await load();
      return { listed: reloaded.open.list.length, warned: reloaded.o.getSnapshot().openInscribes.length, o: reloaded.o };
    };
    const inMempool = await afterReload();
    expect([inMempool.listed, inMempool.warned]).toEqual([0, 1]);
    await expect(again(inMempool.o)).rejects.toMatchObject(REFUSED);

    if (txid === null || second === null) throw new Error('an inscribe has both ids');
    await mineIndexed(5);
    await waitForTxConfirmed(second.txid);
    expect(await afterReload()).toMatchObject({ listed: 0, warned: 1 });
    await mineIndexed();
    expect(await afterReload()).toMatchObject({ listed: 0, warned: 0 });

    open.close(entry.id);
    expect(o.getSnapshot().openInscribes).toEqual([]);
    expect(asked).toBe(0);
  });
});

describe('the wallet replaced the first transaction of an inscribe', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  const node = esploraHistoryNode([esploraUrl()]);
  const file = (text: string) => ({ kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain;charset=utf-8' });
  type Out = { script: Uint8Array; amount: bigint };
  type Coin = { txid: string; vout: number; value: number };

  /**
   * An inscribe that is out, on a page that follows it. `coin` pays for it, `further` is the wallet's other coin; its outputs
   * are the amount for the second transaction, then the change.
   */
  async function sentInscribe(fill: (o: InscribeMintOrchestrator, text: string) => void) {
    const w = newWallet();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    await fundCommonSats(w.context.paymentAddress, 0.002);
    const coins = [await waitForUtxoAt(w.context.paymentAddress, 100_000), await waitForUtxoAt(w.context.paymentAddress, 200_000)];
    const open = new OpenSends(() => node);
    const history = memoryWalletHistory();
    const o = new InscribeMintOrchestrator({ ...deps(), openSends: open, transport: esploraInscribeTransport([esploraUrl()], { history }) });
    await o.setWallet(w.context);
    const text = `replaced, ${w.context.paymentAddress}`;
    fill(o, text);
    o.setFeeRate(2);
    await until(o, 'a coin for the inscription', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    let signed = '';
    const result = await o.mint(wallet(w, async (h) => { signed = h; }));
    const first = btc.Transaction.fromRaw(hex.decode(signed), { allowUnknownOutputs: true });
    const paid = first.getInput(0);
    const [[coin], [further]] = [true, false].map((isSpent) => coins.filter((c) => (c.txid === hex.encode(paid.txid ?? new Uint8Array()) && c.vout === paid.index) === isSpent));
    const [amount, change] = [0, 1].map((i): Out => {
      const { script, amount: sats } = first.getOutput(i);
      if (!script || sats === undefined) throw new Error('an output without a script or an amount');
      return { script, amount: sats };
    });
    /** The wallet sends another transaction that spends the coin; it has to pay more than the two it pushes out. */
    const replaceBy = (coins: Coin[], outputs: Out[]): string => {
      const tx = new btc.Transaction({ allowUnknownOutputs: true });
      for (const c of coins) tx.addInput({ txid: c.txid, index: c.vout, sequence: 0xfffffffd, witnessUtxo: { script: w.paymentScript, amount: BigInt(c.value) } });
      for (const out of outputs) tx.addOutput(out);
      signAsWallet(tx, w);
      tx.finalize();
      expect(rpc('sendrawtransaction', tx.hex).trim()).toBe(tx.id);
      waitForRelay();
      return tx.id;
    };
    const less = (sats: bigint): Out => ({ ...change, amount: change.amount - sats });
    return { w, o, coin, further, open, history, text, result, amount, less, replaceBy };
  }

  const remadeFor = async (open: OpenSends, txid: string): Promise<string> => {
    await until(open, `a second transaction for ${txid}`, (list: readonly OpenSend[]) => list.length === 1 && list[0].state === 'sent' && list[0].txid === txid);
    expect(open.list[0].sentence).toBe(OPEN_INSCRIBE_REMADE);
    const second = open.list[0].second;
    if (second === null) throw new Error('an inscribe has a second transaction');
    return second.txid;
  };
  const arrives = async (id: string, w: Wallet, text: string) => {
    expect((await waitForOrdStockInscription(id)).address).toBe(w.context.ordinalsAddress);
    expect(new TextDecoder().decode((await getStockOrdContent(id)).bytes)).toBe(text);
  };

  it('twice, each time with a higher fee: the second one is made again each time, and the inscription arrives', async () => {
    const { w, o, coin, open, history, text, result, amount, less, replaceBy } = await sentInscribe((o, t) => o.setContent({ source: file(t) }));
    expect(o.getSnapshot().feeWarning).toBe(KEEP_FIRST_FEE);
    const revealTxid = await remadeFor(open, replaceBy([coin], [amount, less(5_000n)]));
    expect(o.getSnapshot().feeWarning).toBe(FEE_RAISED_KEEP_PAGE);
    const last = replaceBy([coin], [amount, less(12_000n)]);
    const lastReveal = await remadeFor(open, last);
    expect(new Set([result.revealTxId, revealTxid, lastReveal]).size).toBe(3);
    expect(o.getSnapshot()).toMatchObject({ successResult: { ...result, commitTxId: last, revealTxId: lastReveal }, feeWarning: FEE_RAISED_KEEP_PAGE });
    await mineAndIndex();
    await waitForTxConfirmed(lastReveal);
    await arrives(`${lastReveal}i0`, w, text);
    expect((await refreshWalletHistory(history, node)).checked).toMatchObject({ [last]: { finding: 'confirmed' }, [result.commitTxId]: { finding: 'replaced-confirmed' } });
  }, 240_000);

  it('a batch, and the replacement is in a block before the page looks: every inscription arrives', async () => {
    const { w, coin, open, text, amount, less, replaceBy } = await sentInscribe((o, t) => o.setBatch({
      mode: 'separate-outputs', inscriptions: [{ source: file(`${t} 0`) }, { source: file(`${t} 1`) }],
    }));
    const txid = replaceBy([coin], [amount, less(5_000n)]);
    await mineAndIndex();
    const revealTxid = await remadeFor(open, txid);
    await mineAndIndex();
    await waitForTxConfirmed(revealTxid);
    for (const i of [0, 1]) await arrives(`${revealTxid}i${i}`, w, `${text} ${i}`);
  }, 240_000);

  it.each<[string, number, (coin: Coin, further: Coin, amount: Out, change: Out) => [Coin[], Out[]]]>([
    ['a further coin in front', 0, (coin, further, amount, change) => [[further, coin], [amount, change]]],
    ['its outputs swapped', 1, (coin, _further, amount, change) => [[coin], [change, amount]]],
  ])('by one with %s, so that other sats would carry the inscription: nothing is sent by itself, and the amount is offered', async (_, vout, how) => {
    const { coin, further, open, amount, less, replaceBy } = await sentInscribe((o, t) => o.setContent({ source: file(t) }));
    const txid = replaceBy(...how(coin, further, amount, less(5_000n)));
    await mineAndIndex();
    // The page showed a success: it takes that back only after two answers SENT_GONE_MS apart, and asks at growing distances.
    await until(open, 'an entry that is replaced', (list: readonly OpenSend[]) => list.length === 1 && list[0].state === 'replaced', 3 * SENT_GONE_MS);
    expect(open.list[0]).toMatchObject({ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' });
    expect(await node.spenderOf(`${txid}:${vout}`)).toEqual({ by: null });
  }, 240_000);

  it('by one that pays too little for the inscription: a click brings the amount back as an ordinary coin', async () => {
    const { w, coin, open, amount, less, replaceBy } = await sentInscribe((o, t) => o.setContent({ source: file(t), postageSats: 10_000 }));
    const txid = replaceBy([coin], [{ ...amount, amount: 9_000n }, less(5_000n)]);
    await mineAndIndex();
    await until(open, 'an amount to get back', (list: readonly OpenSend[]) => list.length === 1 && list[0].amountBack === 'offered', 3 * SENT_GONE_MS);
    const { id, sentence } = open.list[0];
    expect(sentence).toBe(OPEN_INSCRIBE_AMOUNT_LEFT);
    const preview = await open.previewAmountBack(id, 2);
    expect(preview).toMatchObject({ address: w.context.paymentAddress, assetConsentRequest: null, blocked: null });
    expect(await node.spenderOf(`${txid}:0`)).toEqual({ by: null });

    const back = await open.getAmountBack(id, 2);
    expect(open.list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, amountBack: 'sent', txid: back, coins: [`${txid}:0`] }]);
    waitForRelay();
    await mineAndIndex();
    await waitForTxConfirmed(back);
    expect(await waitForUtxoAt(w.context.paymentAddress, preview?.amountSats ?? 0)).toMatchObject({ txid: back, vout: 0 });
    expect(await getStockOrdOutputInscriptions(`${back}:0`)).toEqual([]);
    expect(await getCat21OrdOutputCats(`${back}:0`)).toEqual([]);
  }, 240_000);

  it('a batch, by one that pays too little, and the page is loaded again: the stored key brings the amount back, and goes once that is six blocks deep', async () => {
    const { w, coin, history, amount, less, replaceBy } = await sentInscribe((o, t) => o.setBatch({
      mode: 'separate-outputs', postageSats: 10_000, inscriptions: [{ source: file(`${t} 0`) }, { source: file(`${t} 1`) }],
    }));
    const txid = replaceBy([coin], [{ ...amount, amount: 9_000n }, less(5_000n)]);
    await mineAndIndex();
    const keys = () => history.entries.map((e) => (e.kind === 'inscribe' ? e.oneTimeKey : undefined));
    expect(keys()).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);

    const open = new OpenSends(() => node);
    await open.adopt(history, Network.Regtest, coinReader);
    expect(open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' }]);
    const preview = await open.previewAmountBack(open.list[0].id, 2);
    expect(preview).toMatchObject({ address: w.context.paymentAddress, assetConsentRequest: null, blocked: null });
    const back = await open.getAmountBack(open.list[0].id, 2);
    expect(await node.spenderOf(`${txid}:0`)).toEqual({ by: back, height: null });
    waitForRelay();
    await mineIndexed(5);
    await waitForTxConfirmed(back);
    expect(await waitForUtxoAt(w.context.paymentAddress, preview?.amountSats ?? 0)).toMatchObject({ txid: back, vout: 0 });

    await refreshWalletHistory(history, node);
    expect(keys()).toHaveLength(1);
    await mineIndexed();
    await refreshWalletHistory(history, node);
    expect(keys()).toEqual([]);
  }, 240_000);
});

describe('an exported inscription whose commit the wallet sent itself', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  /** What the browser keeps: text, so a page opened later reads it back from nothing else. */
  function browser() {
    let stored = '[]';
    const exclusive = pageQueue();
    return { open: (): WalletHistoryStores => ({ earlier: null, storage: { load: () => JSON.parse(stored) as unknown, save: (h) => { stored = JSON.stringify(h); }, exclusive } }) };
  }
  const node = esploraHistoryNode([esploraUrl()]);

  type Fill = (o: InscribeMintOrchestrator) => void;
  const file = (text: string) => ({ kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain;charset=utf-8' });
  const single = (text: string): Fill => (o) => o.setContent({ source: file(text) });

  /** Exports the commit and closes the dialog; a reveal that spends the wallet's own coins is signed before. Returns the commit the wallet then holds, signed, and what it was asked for. */
  async function exportAndClose(w: Wallet, history: WalletHistoryStores, fill: Fill): Promise<{ signed: string; asked: string[] }> {
    const o = new InscribeMintOrchestrator({ ...deps(), transport: esploraInscribeTransport([esploraUrl()], { history }) });
    await o.setWallet(w.context);
    fill(o);
    o.setFeeRate(2);
    await until(o, 'a coin for the inscription', (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    const asked: string[] = [];
    let signed = '';
    await expect(o.mint(async (unsigned) => {
      const what = o.getSnapshot().signing?.what ?? 'commit';
      asked.push(what);
      const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true, allowUnknownOutputs: true });
      signAsWallet(tx, w);
      if (what !== 'commit') return base64.encode(tx.toPSBT());
      tx.finalize();
      signed = tx.hex;
      throw new Error('the dialog was closed');
    })).rejects.toThrow('the dialog was closed');
    return { signed, asked };
  }
  const summary = async (history: WalletHistoryStores) => {
    const { entries, checked, saveError } = await refreshWalletHistory(history, node);
    return { entries: entries.map((e) => [historyEntryTxid(e), e.status]), findings: Object.fromEntries(Object.entries(checked).map(([txid, c]) => [txid, c.finding])), saveError };
  };
  const txidOf = (signedHex: string) => btc.Transaction.fromRaw(hex.decode(signedHex), { allowUnknownOutputs: true }).id;
  const inscriptionOf = async (history: WalletHistoryStores, commit: string) => {
    const entry = (await refreshWalletHistory(history, node)).entries.find((e) => historyEntryTxid(e) === commit);
    if (entry?.kind !== 'inscribe') throw new Error(`no inscription kept for ${commit}`);
    return entry.inscriptionIds[0];
  };

  it.each(SELF_SENT)('it %s when the page is opened again: the inscription is finished without the wallet', async (_, sendCommit) => {
    const w = newWallet();
    const store = browser();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const text = `exported and sent, ${w.context.paymentAddress}`;
    const { signed } = await exportAndClose(w, store.open(), single(text));
    const commit = txidOf(signed);
    expect(await summary(store.open())).toEqual({ entries: [[commit, 'exported']], findings: { [commit]: 'exported' }, saveError: null });

    await sendCommit(signed);
    expect(await summary(store.open())).toEqual({ entries: [[commit, 'pending']], findings: { [commit]: 'waiting' }, saveError: null });
    await mineAndIndex();
    expect(await summary(store.open())).toEqual({ entries: [[commit, 'confirmed']], findings: { [commit]: 'confirmed' }, saveError: null });
    const id = await inscriptionOf(store.open(), commit);
    expect((await waitForOrdStockInscription(id)).address).toBe(w.context.ordinalsAddress);
    expect(new TextDecoder().decode((await getStockOrdContent(id)).bytes)).toBe(text);
  });

  /** The batches whose reveal spends a coin of the wallet, and what the wallet is asked for before the commit. */
  const SPENDS_OWN_COIN: Array<[string, string, (w: Wallet) => Promise<{ fill: (text: string) => Fill; parent: string | null }>]> = [
    ['a parent', 'parent-inputs', async (w) => {
      const parent = await seedInscribedCoin({ address: w.context.ordinalsAddress, valueSats: 10_000 });
      const utxo = { txid: parent.txid, vout: parent.vout, value: parent.value, scriptPubKey: w.ordinalsScript, tapInternalKey: w.ordinalsPublicKey };
      return {
        parent: parent.inscriptionId,
        fill: (text) => (o) => o.setBatch({
          mode: 'separate-outputs', inscriptions: [{ source: file(text) }], parents: [{ id: parent.inscriptionId, utxo, returnAddress: w.context.ordinalsAddress }],
        }),
      };
    }],
    ['a chosen sat', 'satpoint-inputs', async (w) => {
      await fundCommonSats(w.context.ordinalsAddress, 0.0002);
      const coin = await waitForUtxoAt(w.context.ordinalsAddress, 20_000);
      const satpoint = { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: w.ordinalsScript, tapInternalKey: w.ordinalsPublicKey };
      return { parent: null, fill: (text) => (o) => o.setBatch({ mode: 'satpoints', inscriptions: [{ source: file(text), satpoint, destination: w.context.ordinalsAddress }] }) };
    }],
  ];

  it.each(SPENDS_OWN_COIN)('with %s: the commit is sent from outside and the page opened again, and the stored reveal goes out without another signature', async (_, first, seed) => {
    const w = newWallet();
    const store = browser();
    const { fill, parent } = await seed(w);
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const { signed, asked } = await exportAndClose(w, store.open(), fill(`exported, ${w.context.paymentAddress}`));
    expect(asked).toEqual([first, 'commit']);
    const commit = txidOf(signed);
    await postTx(signed);
    expect(await summary(store.open())).toEqual({ entries: [[commit, 'pending']], findings: { [commit]: 'waiting' }, saveError: null });
    await mineAndIndex();
    expect((await summary(store.open())).findings).toEqual({ [commit]: 'confirmed' });
    const made = await waitForOrdStockInscription(await inscriptionOf(store.open(), commit));
    expect([made.address, made.parents ?? []]).toEqual([w.context.ordinalsAddress, parent === null ? [] : [parent]]);
    if (parent !== null) expect((await waitForOrdStockInscription(parent)).address).toBe(w.context.ordinalsAddress);
  });

  it('with a parent that was moved elsewhere before: the page opened again brings the amount to the ordinals address, with the cat the first transaction minted', async () => {
    const w = newWallet();
    const store = browser();
    const [[, , seed]] = SPENDS_OWN_COIN;
    const { fill, parent } = await seed(w);
    if (parent === null) throw new Error('this batch has a parent');
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const { signed } = await exportAndClose(w, store.open(), fill(`the parent is gone, ${w.context.paymentAddress}`));
    const [coin] = (await getUtxos(w.context.ordinalsAddress)).filter((u) => u.value === 10_000);
    await postTx(spendAll(w, [{ ...coin, script: w.ordinalsScript }], w.context.ordinalsAddress));
    await postTx(signed);
    waitForRelay();
    await mineAndIndex();
    const commit = txidOf(signed);
    expect(btc.Transaction.fromRaw(hex.decode(signed), { allowUnknownOutputs: true }).lockTime).toBe(21);
    const cats = await getCat21OrdOutputCats(`${commit}:0`);
    expect(cats).toHaveLength(1);

    const open = new OpenSends(() => node);
    await open.adopt(store.open(), Network.Regtest, coinReader);
    expect(open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered', txid: commit }]);
    expect((await summary(store.open())).findings).toEqual({ [commit]: 'replaced-confirmed' });
    const preview = await open.previewAmountBack(open.list[0].id, 2);
    expect(preview).toMatchObject({ address: w.context.ordinalsAddress, assetConsentRequest: null, blocked: null });
    const back = await open.getAmountBack(open.list[0].id, 2);
    waitForRelay();
    await mineAndIndex();
    await waitForTxConfirmed(back);
    expect(await getCat21OrdOutputCats(`${back}:0`)).toEqual(cats);
    expect(await waitForCatAtAddress(cat21OrdKeyOfMint(commit), w.context.ordinalsAddress)).toMatchObject({ satpoint: `${back}:0:0`, value: preview?.amountSats });
    expect(await getStockOrdOutputInscriptions(`${back}:0`)).toEqual([]);
    expect((await waitForOrdStockInscription(parent)).address).toBe(w.context.ordinalsAddress);
  }, 240_000);

  it('two exports of the same coin, the older one sent: it is finished, and the newer one leaves the list once that is buried', async () => {
    const w = newWallet();
    const store = browser();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const { signed: older } = await exportAndClose(w, store.open(), single(`the older export, ${w.context.paymentAddress}`));
    const newer = txidOf((await exportAndClose(w, store.open(), single(`the newer export, ${w.context.paymentAddress}`))).signed);
    const sent = txidOf(older);
    await postTx(older);
    expect((await summary(store.open())).findings).toEqual({ [sent]: 'waiting', [newer]: 'exported' });
    await mineAndIndex();
    const once = await summary(store.open());
    expect([once.findings, once.entries]).toEqual([{ [sent]: 'confirmed', [newer]: 'exported' }, [[newer, 'exported'], [sent, 'confirmed']]]);
    expect((await waitForOrdStockInscription(await inscriptionOf(store.open(), sent))).address).toBe(w.context.ordinalsAddress);
    await waitForEsploraSync(mineBlocks(5));
    expect(await summary(store.open())).toEqual({ entries: [[sent, 'confirmed']], findings: { [sent]: 'confirmed', [newer]: 'exported-obsolete' }, saveError: null });
  });
});
