/**
 * @test-kind unit
 * Real:   RevealRemaker, OpenSends, the inscribe builders and engines, keys and signatures, the wallet history
 * Faked:  the node, answering per transaction and coin; the clock; the person at the wallet
 * Proves: for which replacement of the first transaction the second one is made again and sent without asking,
 *         that nothing is sent for any other, and what the page is told; that an amount too small for it goes back
 *         only on a click, once, and never with an asset for the miner that was not confirmed by name
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';

import { shortenIdentifier } from '../format/short-id.js';
import { forgetOwnSpendsForTests } from '../cat21-core/own-spends.js';
import type { CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { BROADCAST_OUTCOME_UNKNOWN_LEAD } from '../cat21-broadcast/broadcast-leads.js';
import { previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import type { RareSatOnCoin, UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { CONSENT_STALE } from '../cat21-core/asset-consent.js';
import { AMOUNT_BACK_FEE_TOO_HIGH, AMOUNT_BACK_TOO_SMALL, AMOUNT_BACK_UNREAD } from '../index.js';
import { WayBack, type CoinReader } from './amount-back.js';
import { SetAside } from './set-aside.js';
import type { CoinSpender } from '../history/check-history-entry.js';
import { recordWalletHistory } from '../history/wallet-history-store.js';
import { AMOUNT_BACK_SENT, amountBackToLine, amountBackTransactionLine, AmountBackError, ASK_FIRST_MS, FEE_RAISED_KEEP_PAGE, KEEP_FIRST_FEE, OPEN_INSCRIBE_REMADE, OPEN_INSCRIBE_REPLACED, OPEN_INSCRIBE_AMOUNT_LEFT, OpenSends, SENT_GONE_MS, type NewOpenSend } from '../history/open-sends.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { inscribeAndBroadcast, inscribeBatchAndBroadcast } from './inscribe-orchestrator.js';
import { createInscribeTransactions } from './inscription.service.helper.js';
import { pairKeeper } from './keep-pair.js';
import { RevealRemaker } from './reveal-remaker.js';
import { txidOf } from './wire-txid.js';

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const paymentPublicKey = secp256k1.getPublicKey(PAYMENT_KEY, true);
const payment = btc.p2wpkh(paymentPublicKey, btc.NETWORK);
const recipient = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, btc.NETWORK);
/** The wallet's own ordinals address, another one than the recipient. */
const ordinals = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xce)), undefined, btc.NETWORK);
const [paymentAddress, recipientAddress, ordinalsAddress] = [payment.address, recipient.address, ordinals.address].map((a) => { if (!a) throw new Error('no address'); return a; });
const coin = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const other = { txid: 'd'.repeat(64), vout: 1, value: 50_000 };
const content = { body: new TextEncoder().encode('hello'), contentType: 'text/plain' };
const common = {
  walletType: KnownOrdinalWalletType.xpub, paymentOutput: coin, paymentPublicKey, paymentAddress, recipientAddress, feeRatePerVbyte: 5, network: Network.Mainnet,
};
const PARSE = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };

type Coin = { txid: string; vout: number; value: number };
type Out = { script: Uint8Array; amount: bigint };

/** A transaction of the payment key. */
function pay(coins: Coin[], outputs: Out[]): string {
  const tx = new btc.Transaction();
  for (const c of coins) tx.addInput({ txid: c.txid, index: c.vout, witnessUtxo: { script: payment.script, amount: BigInt(c.value) } });
  for (const o of outputs) tx.addOutput(o);
  tx.sign(PAYMENT_KEY);
  tx.finalize();
  return tx.hex;
}

/** An inscribe as it went out, and its first transaction with other coins or outputs. */
function inscribe(more: { postageSats?: number } = {}) {
  const built = createInscribeTransactions({ ...common, ...content, ...more });
  const unsigned = btc.Transaction.fromPSBT(built.commitPsbt, PARSE);
  const [amount, change] = [0, 1].map((i): Out => {
    const { script, amount } = unsigned.getOutput(i);
    if (!script || amount === undefined) throw new Error('an output without a script or an amount');
    return { script, amount };
  });
  const history = memoryWalletHistory();
  const whose = { inscriptionCount: 1, recipients: [recipientAddress], payer: paymentAddress, ordinalsAddress, walletType: KnownOrdinalWalletType.xpub, contentId: 'content', oneTimeKey: hex.encode(built.ephemeral.privKey) };
  const lower = (sats: bigint): Out => ({ ...change, amount: change.amount - sats });
  return {
    built, history, whose, amount, change, lower,
    raised: (sats = 2_000n) => pay([coin], [amount, lower(sats)]),
    remaker: new RevealRemaker(built, whose, history.storage),
  };
}

type Pair = { commit: { txid: string; hex: string }; reveal: { txid: string; hex: string } };
/** The signature of the second transaction holds for the output it spends. */
function isSignedFor({ commit, reveal }: Pair): boolean {
  const [first, tx] = [commit.hex, reveal.hex].map((h) => btc.Transaction.fromRaw(hex.decode(h), PARSE));
  const { txid, index, finalScriptWitness } = tx.getInput(0);
  const paid = first.getOutput(index ?? -1);
  if (!txid || !finalScriptWitness || !paid.script || paid.amount === undefined) return false;
  const [signature, script, control] = finalScriptWitness;
  const message = tx.preimageWitnessV1(0, [paid.script], btc.SigHash.DEFAULT, [paid.amount], undefined, script, control[0] & 0xfe);
  // The envelope starts with a push of the key that has to sign.
  return hex.encode(txid) === commit.txid && first.id === commit.txid && schnorr.verify(signature, message, script.subarray(1, 33));
}

const outputsOf = (txHex: string) => {
  const tx = btc.Transaction.fromRaw(hex.decode(txHex), PARSE);
  return Array.from({ length: tx.outputsLength }, (_, i) => tx.getOutput(i));
};

describe('which replacement gets a second transaction', () => {
  it('one that only pays more fee: the same outputs, signed for the new first one', () => {
    const { built, raised, remaker } = inscribe();
    const replacement = raised();
    const pair = remaker.remakeFor(replacement);
    if (pair === null) throw new Error('nothing was made');
    expect(pair.commit).toEqual({ txid: txidOf(replacement), hex: replacement });
    expect(pair.commit.txid).not.toBe(built.commitTxid);
    expect(pair.reveal.txid).toBe(txidOf(pair.reveal.hex));
    expect(pair.reveal.txid).not.toBe(built.revealTxid);
    expect(outputsOf(pair.reveal.hex)).toEqual(outputsOf(built.revealHex));
    expect(btc.Transaction.fromRaw(hex.decode(pair.reveal.hex), PARSE)).toMatchObject({ lockTime: 21, version: 2 });
    expect(isSignedFor(pair)).toBe(true);
    expect(isSignedFor({ ...pair, reveal: { txid: built.revealTxid, hex: built.revealHex } })).toBe(false);
  });

  it('the first one itself, when it is the one that counts after all', () => {
    const { built, remaker } = inscribe();
    const first = btc.Transaction.fromPSBT(built.commitPsbt, PARSE);
    first.sign(PAYMENT_KEY);
    first.finalize();
    expect(first.id).toBe(built.commitTxid);
    expect(remaker.remakeFor(first.hex)?.reveal.txid).toBe(built.revealTxid);
  });

  it('one with a further coin behind the first', () => {
    const { amount, change, remaker } = inscribe();
    const pair = remaker.remakeFor(pay([coin, other], [amount, change]));
    expect(pair !== null && isSignedFor(pair)).toBe(true);
  });

  it.each<[string, (i: ReturnType<typeof inscribe>) => string]>([
    ['a further coin in front, which puts other sats into the output', ({ amount, change }) => pay([other, coin], [amount, change])],
    ['the outputs swapped, which puts other sats into the output', ({ amount, lower }) => pay([coin], [lower(2_000n), amount])],
    ['one sat less', ({ amount, change }) => pay([coin], [{ ...amount, amount: amount.amount - 1n }, change])],
    ['one sat more', ({ amount, lower }) => pay([coin], [{ ...amount, amount: amount.amount + 1n }, lower(2_000n)])],
    ['no output to the address of the inscribe', ({ lower }) => pay([coin], [lower(2_000n)])],
    ['two outputs to it', ({ amount, lower }) => pay([coin], [amount, amount, lower(20_000n)])],
    ['another coin', ({ amount }) => pay([other], [amount])],
  ])('none for one with %s', (_, replacementOf) => {
    const made = inscribe();
    expect(made.remaker.remakeFor(replacementOf(made))).toBeNull();
  });
});

describe('who may have it made without asking', () => {
  const engine = { ...common, ordinalsAddress, actionInputs: { leavings: [] } };
  const sign = (u: { base64: string }) => {
    const tx = btc.Transaction.fromPSBT(base64.decode(u.base64), { allowUnknownInputs: true });
    tx.signIdx(PAYMENT_KEY, 0, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
    tx.finalize();
    return of(base64.encode(tx.toPSBT()));
  };
  beforeEach(() => { forgetOwnSpendsForTests(); });

  it.each<[string, number, (told: (r: RevealRemaker) => void) => Promise<unknown>]>([
    ['one inscription', 1, (onRemaker) => firstValueFrom(inscribeAndBroadcast({ ...engine, ...content, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker }))],
    ['a batch', 1, (onRemaker) => firstValueFrom(inscribeBatchAndBroadcast({
      ...engine, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker, mode: 'separate-outputs', inscriptions: [content, content] }))],
    ['a chosen sat, also the first of its coin', 0, (onRemaker) => firstValueFrom(inscribeAndBroadcast({
      ...engine, ...content, satOffset: 0, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker }))],
    ['a batch on one chosen sat', 0, (onRemaker) => firstValueFrom(inscribeBatchAndBroadcast({
      ...engine, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker, mode: 'same-sat', satOffset: 10_000, inscriptions: [content, content] }))],
    ['a batch on one sat, none chosen', 1, (onRemaker) => firstValueFrom(inscribeBatchAndBroadcast({
      ...engine, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker, mode: 'same-sat', inscriptions: [content, content] }))],
    ['a chosen sat inside the coin', 0, (onRemaker) => firstValueFrom(inscribeAndBroadcast({
      ...engine, ...content, satOffset: 10_000, transport: recordingInscribeTransport(), promptForSignedPsbt: sign, onRemaker }))],
  ])('%s: %d', async (_, count, act) => {
    const told: RevealRemaker[] = [];
    await act((r) => { told.push(r); });
    expect(told).toHaveLength(count);
  });
});

describe('the page', () => {
  beforeEach(() => { jest.useFakeTimers(); forgetOwnSpendsForTests(); });
  afterEach(() => { jest.useRealTimers(); });
  const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
  const outpoint = `${coin.txid}:${coin.vout}`;

  function page(over: Partial<NewOpenSend> = {}, how?: { isShown: boolean }, more?: Parameters<typeof inscribe>[0], reader: CoinReader | null = null, also: (made: ReturnType<typeof inscribe>) => Partial<NewOpenSend> = () => ({})) {
    const made = inscribe(more);
    const txs: Record<string, 'mempool' | 'confirmed'> = {};
    const hexes: Record<string, string> = {};
    const spent: { by: CoinSpender } = { by: { by: null } };
    /** Who spends any other coin. */
    const others: Record<string, CoinSpender> = {};
    const sent: string[] = [];
    const storedWhenSent: string[][] = [];
    const refuse: { reason: string | null } = { reason: null };
    /** The node takes the transaction or not, and its answer gets lost. */
    const lost: { answer: 'taken' | 'not taken' | null } = { answer: null };
    /** What happens while the node is asked, per question. */
    const during: { spenderOf?: () => void; txHex?: () => void } = {};
    const stored = () => made.history.entries.map((e) => (e.kind === 'inscribe' ? e.reveal.txid : ''));
    const open = new OpenSends(() => ({
      txStatus: async (txid) => { if (lost.answer !== null) throw new Error('Failed to fetch'); return txs[txid] ?? 'missing'; },
      spenderOf: async (c) => { during.spenderOf?.(); return c === outpoint ? spent.by : others[c] ?? { by: null }; },
      txHex: async (txid) => { during.txHex?.(); return hexes[txid]; },
      sendTransaction: async (h) => {
        if (refuse.reason) throw new Error(refuse.reason);
        if (lost.answer === 'not taken') throw new Error('Failed to fetch');
        sent.push(h);
        storedWhenSent.push(stored());
        txs[txidOf(h)] = 'mempool';
        if (lost.answer === 'taken') throw new Error('Failed to fetch');
        return txidOf(h);
      },
      blockHeightOf: async () => null,
      tipHeight: async () => 0,
    }));
    const { built } = made;
    const setAside = SetAside.of(hex.encode(built.ephemeral.privKey), built.revealHex);
    const id = open.add({
      action: 'inscribe', state: 'unclear', sentence: 'May be out.', failureCode: 'reveal-pending', network: Network.Mainnet, sendingAddress: paymentAddress,
      coins: [outpoint], txid: built.commitTxid, isTxidFixed: true, second: { txid: built.revealTxid, hex: built.revealHex }, isStored: true, contentId: 'content',
      remaker: made.remaker, wayBack: setAside && new WayBack(setAside, made.history.storage, { paymentAddress, ordinalsAddress, network: Network.Mainnet }, reader), ...over, ...also(made),
    }, how);
    /** The wallet replaces what is out now by this transaction. */
    const replace = (replacement: string, height: number | null = null) => {
      for (const known of Object.keys(txs)) delete txs[known];
      const by = txidOf(replacement);
      txs[by] = height === null ? 'mempool' : 'confirmed';
      hexes[by] = replacement;
      spent.by = { by, height };
      return by;
    };
    return { ...made, open, id, txs, hexes, spent, others, sent, storedWhenSent, refuse, lost, during, stored, replace };
  }

  it('the replaced first one: the second is made again, kept before it is sent, and the page says so', async () => {
    const p = page();
    const by = p.replace(p.raised());
    await wait(ASK_FIRST_MS);
    expect(p.sent).toHaveLength(1);
    const reveal = { txid: txidOf(p.sent[0]), hex: p.sent[0] };
    expect(isSignedFor({ commit: { txid: by, hex: p.hexes[by] }, reveal })).toBe(true);
    expect(p.open.list).toEqual([{
      id: p.id, action: 'inscribe', state: 'sent', sentence: OPEN_INSCRIBE_REMADE, failureCode: 'reveal-pending', network: Network.Mainnet, sendingAddress: paymentAddress,
      coins: [outpoint], txid: by, replacedTxids: [p.built.commitTxid], second: { txid: reveal.txid, onlyCopy: null }, feeWarning: FEE_RAISED_KEEP_PAGE, amountBack: null, lastError: null,
    }]);
    expect(p.storedWhenSent).toEqual([[reveal.txid]]);
    expect(p.history.entries.map((e) => e.kind === 'inscribe' && e.oneTimeKey)).toEqual([hex.encode(p.built.ephemeral.privKey)]);
    expect(p.history.entries).toEqual([expect.objectContaining({
      kind: 'inscribe', status: 'pending', payer: paymentAddress, ordinalsAddress, recipients: [recipientAddress], contentId: 'content', commitInputs: [outpoint],
      commit: { txid: by, hex: p.hexes[by] }, reveal, inscriptionIds: [`${reveal.txid}i0`],
    })]);
  });

  it('a success the flow shows: it is on the list with the new ids as soon as the node names the other one', async () => {
    const p = page({ state: 'sent', second: { txid: 'e'.repeat(64), hex: null } }, { isShown: false });
    p.txs[p.built.commitTxid] = 'mempool';
    p.txs['e'.repeat(64)] = 'mempool';
    await wait(ASK_FIRST_MS);
    expect(p.open.list).toEqual([]);
    const by = p.replace(p.raised());
    await wait(ASK_FIRST_MS * 2);
    expect(ASK_FIRST_MS * 2).toBeLessThan(SENT_GONE_MS);
    expect(p.open.list).toMatchObject([{ state: 'sent', txid: by, sentence: OPEN_INSCRIBE_REMADE }]);
    expect(p.open.openInscribes('content', Network.Mainnet)).toEqual([]);
  });

  it('a success the flow shows, and the node refuses the new second one at first: from then on the same content needs a confirmation', async () => {
    const p = page({ state: 'sent' }, { isShown: false });
    p.refuse.reason = 'mempool min fee not met';
    p.replace(p.raised());
    await wait(ASK_FIRST_MS);
    expect([p.open.list[0].state, p.open.openInscribes('content', Network.Mainnet)]).toEqual(['unclear', [p.id]]);
    p.refuse.reason = null;
    await wait(5 * 60_000);
    expect([p.open.list[0].state, p.open.openInscribes('content', Network.Mainnet)]).toEqual(['sent', [p.id]]);
    p.open.close(p.id);
    expect(p.open.openInscribes('content', Network.Mainnet)).toEqual([]);
  });

  it('replaced twice: made again each time, and every pair stays in the history', async () => {
    const p = page();
    const between = p.replace(p.raised(2_000n));
    await wait(ASK_FIRST_MS);
    const by = p.replace(p.raised(5_000n));
    await wait(5 * 60_000);
    expect(p.sent).toHaveLength(2);
    expect(p.open.list).toMatchObject([{ state: 'sent', txid: by, replacedTxids: [p.built.commitTxid, between], second: { txid: txidOf(p.sent[1]) } }]);
    const now = { commitTxId: by, revealTxId: txidOf(p.sent[1]), unsavedRevealHex: null };
    expect([p.built.commitTxid, between, by].map((txid) => p.open.pairInsteadOf(txid))).toEqual([now, now, null]);
    expect(p.stored().sort()).toEqual(p.sent.map(txidOf).sort());
  });

  it('the first one comes back after it was replaced: the entry names that one again', async () => {
    const p = page();
    const by = p.replace(p.raised());
    await wait(ASK_FIRST_MS);
    const first = btc.Transaction.fromPSBT(p.built.commitPsbt, PARSE);
    first.sign(PAYMENT_KEY);
    first.finalize();
    expect(p.replace(first.hex, 9)).toBe(p.built.commitTxid);
    await wait(5 * 60_000);
    expect(p.open.list).toMatchObject([{ state: 'sent', txid: p.built.commitTxid, replacedTxids: [by], second: { txid: p.built.revealTxid } }]);
    expect(p.open.pairInsteadOf(p.built.commitTxid)).toBeNull();
  });

  it('the replacement is in a block already, and the node takes the second one only later: it is tried until then', async () => {
    const p = page();
    p.refuse.reason = 'mempool min fee not met';
    p.replace(p.raised(), 9);
    await wait(ASK_FIRST_MS);
    expect(p.open.list).toMatchObject([{ state: 'unclear', sentence: 'May be out.', lastError: 'mempool min fee not met' }]);
    p.refuse.reason = null;
    await wait(5 * 60_000);
    expect(p.open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE, lastError: null }]);
    expect(p.sent).toHaveLength(1);
  });

  describe('the warning about the fee', () => {
    const warning = (p: ReturnType<typeof page>) => p.open.feeWarningOf(p.open.list[0]?.txid ?? p.built.commitTxid);
    /** The person raised the fee once, and the second transaction went out again. */
    async function raisedOnce() {
      const p = page();
      expect(warning(p)).toBe(KEEP_FIRST_FEE);
      p.replace(p.raised(2_000n));
      await wait(ASK_FIRST_MS);
      expect([p.sent.length, warning(p)]).toEqual([1, 'If you raise the fee again, keep this page open until your inscription is in a block, or open it again in this browser. Otherwise the inscription may not go through.']);
      return p;
    }

    it('made again, and the node refuses it: only once it went out does the page say that it can be raised', async () => {
      const p = page();
      p.refuse.reason = 'mempool min fee not met';
      p.replace(p.raised());
      await wait(ASK_FIRST_MS);
      expect([p.open.list[0].replacedTxids.length, warning(p)]).toEqual([1, KEEP_FIRST_FEE]);
      p.refuse.reason = null;
      await wait(5 * 60_000);
      expect([p.sent.length, warning(p)]).toEqual([1, FEE_RAISED_KEEP_PAGE]);
    });

    it('raised another time, and the node refuses the new second one: the page still has to stay open', async () => {
      const p = await raisedOnce();
      p.refuse.reason = 'mempool min fee not met';
      p.replace(p.raised(5_000n));
      await wait(5 * 60_000);
      expect([p.open.list[0].state, warning(p)]).toEqual(['unclear', FEE_RAISED_KEEP_PAGE]);
    });

    it.each<[string, (p: ReturnType<typeof page>) => string]>([
      ['one sat less', (p) => pay([coin], [{ ...p.amount, amount: p.amount.amount - 1n }, p.lower(5_000n)])],
      ['other sats', (p) => pay([other, coin], [p.amount, p.change])],
    ])('then replaced by one with %s: this page cannot make it again, so it does not say so, and says nothing once it sees the coin spent', async (_, replacementOf) => {
      const p = await raisedOnce();
      p.replace(replacementOf(p));
      await wait(ASK_FIRST_MS * 2);
      expect(warning(p)).toBe(KEEP_FIRST_FEE);
      await wait(10 * 60_000);
      expect([p.open.list[0].state, p.sent.length, warning(p)]).toEqual(['unclear', 1, null]);
    });

    it('closed as unclear: nothing is made again any more', async () => {
      const p = await raisedOnce();
      const txid = p.open.list[0].txid ?? '';
      delete p.txs[txid];
      for (const h of p.sent) delete p.txs[txidOf(h)];
      p.spent.by = { by: null };
      await wait(5 * 60_000);
      expect([p.open.list[0].state, p.open.feeWarningOf(txid)]).toEqual(['unclear', FEE_RAISED_KEEP_PAGE]);
      p.open.close(p.id);
      expect(p.open.feeWarningOf(txid)).toBe(KEEP_FIRST_FEE);
    });

    it('after the page was loaded again: the fee stays as it is', async () => {
      const p = await raisedOnce();
      const { txid } = p.open.list[0];
      const later = new OpenSends(() => ({
        txStatus: async () => 'mempool', spenderOf: async () => ({ by: null }), txHex: async () => { throw new Error('not reached'); },
        sendTransaction: async () => { throw new Error('not reached'); }, blockHeightOf: async () => null, tipHeight: async () => 0,
      }));
      await later.adopt({ earlier: null, storage: p.history.storage }, Network.Mainnet, null);
      expect(later.feeWarningOf(txid ?? '')).toBe(KEEP_FIRST_FEE);
    });

    it('from the block of the first transaction on: none, also when the replacement was in one before the page looked', async () => {
      const p = await raisedOnce();
      p.txs[p.open.list[0].txid ?? ''] = 'confirmed';
      await wait(5 * 60_000);
      expect(p.open.list).toMatchObject([{ state: 'sent', feeWarning: null }]);
      const q = page();
      q.replace(q.raised(), 9);
      await wait(ASK_FIRST_MS);
      expect(q.open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE, feeWarning: null }]);
    });
  });

  it('a browser that cannot keep it: it is sent all the same, and until then the page offers the only copy', async () => {
    const p = page();
    p.history.storage.save = async () => { throw new Error('QuotaExceededError'); };
    p.refuse.reason = 'mempool min fee not met';
    p.replace(p.raised());
    await wait(ASK_FIRST_MS);
    const onlyCopy = p.open.list[0].second?.onlyCopy;
    expect(onlyCopy).toEqual(expect.any(String));
    p.refuse.reason = null;
    await wait(5 * 60_000);
    expect(p.sent).toEqual([onlyCopy]);
  });

  describe('the browser had no room for the pair', () => {
    /** The browser is full until `makeRoom`. The first pair went out unsaved. */
    function full(p: ReturnType<typeof page>) {
      const { save } = p.history.storage;
      const tries = { count: 0 };
      p.history.storage.save = async () => { tries.count++; throw new Error('QuotaExceededError'); };
      return { tries, makeRoom: () => { p.history.storage.save = save; } };
    }
    const unsaved = (made: ReturnType<typeof inscribe>): Partial<NewOpenSend> => {
      const first = btc.Transaction.fromPSBT(made.built.commitPsbt, PARSE);
      first.sign(PAYMENT_KEY);
      first.finalize();
      const keep = pairKeeper(made.history.storage, made.whose);
      return { isStored: false, store: () => keep({ commit: { txid: first.id, hex: first.hex }, reveal: { txid: made.built.revealTxid, hex: made.built.revealHex } }) };
    };
    const keyOf = (p: ReturnType<typeof page>) => hex.encode(p.built.ephemeral.privKey);

    it.each(['unclear', 'sent'] as const)('%s: stored with its key as soon as there is room, and then it is not the only copy', async (state) => {
      const p = page({ state }, undefined, undefined, null, unsaved);
      if (state === 'sent') p.txs[p.built.revealTxid] = 'mempool';
      const { makeRoom } = full(p);
      p.refuse.reason = 'mempool min fee not met';
      await wait(ASK_FIRST_MS);
      expect(p.history.entries).toEqual([]);
      makeRoom();
      await wait(5 * 60_000);
      expect(p.history.entries).toMatchObject([{ status: 'pending', commit: { txid: p.built.commitTxid }, reveal: { hex: p.built.revealHex }, oneTimeKey: keyOf(p), payer: paymentAddress, ordinalsAddress, contentId: 'content' }]);
      expect(p.open.list).toMatchObject([{ second: { txid: p.built.revealTxid, onlyCopy: null } }]);
      expect(JSON.stringify(p.open.list)).not.toContain(keyOf(p));
    });

    it('nor for the one that was made again: that is stored with its key later', async () => {
      const p = page();
      const { makeRoom } = full(p);
      const by = p.replace(p.raised());
      await wait(ASK_FIRST_MS);
      expect([p.sent.length, p.history.entries.length]).toEqual([1, 0]);
      makeRoom();
      await wait(5 * 60_000);
      expect(p.history.entries).toMatchObject([{ commit: { txid: by }, reveal: { hex: p.sent[0] }, oneTimeKey: keyOf(p) }]);
    });

    it('given up by the person: not stored either', async () => {
      const p = page({}, undefined, undefined, null, unsaved);
      p.open.close(p.id, { losesOnlyCopy: true });
      await wait(5 * 60_000);
      expect(p.history.entries).toEqual([]);
    });

    it('an export that is stored with its key stays an export', async () => {
      const p = page({}, undefined, undefined, null, unsaved);
      await recordWalletHistory(p.history.storage, {
        v: 2, kind: 'inscribe', createdAt: 1, recipients: [recipientAddress], payer: paymentAddress, commit: { txid: p.built.commitTxid, hex: null }, reveal: { txid: p.built.revealTxid, hex: p.built.revealHex },
        inscriptionIds: [`${p.built.revealTxid}i0`], commitInputs: [outpoint], status: 'exported', oneTimeKey: keyOf(p),
      });
      await wait(5 * 60_000);
      expect(p.history.entries).toMatchObject([{ status: 'exported', oneTimeKey: keyOf(p) }]);
      expect(p.open.list).toMatchObject([{ second: { onlyCopy: null } }]);
    });
  });

  it.each<[string, Parameters<ReturnType<typeof page>['replace']>[1], string]>([
    ['in a block', 9, 'replaced'],
    ['not in a block yet', null, 'unclear'],
  ])('a replacement that puts other sats into the output, %s: nothing is made, kept or sent', async (_, height, state) => {
    const p = page({ wayBack: null });
    p.replace(pay([other, coin], [p.amount, p.change]), height);
    await wait(10 * 60_000);
    expect(p.open.list).toMatchObject([{ state, sentence: state === 'replaced' ? OPEN_INSCRIBE_REPLACED : 'May be out.', txid: p.built.commitTxid }]);
    expect([p.sent, p.history.entries]).toEqual([[], []]);
  });

  it('a hex that is not the transaction asked for: nothing is made of it', async () => {
    const p = page();
    const by = p.replace(p.raised(2_000n), 9);
    p.hexes[by] = p.raised(3_000n);
    await wait(10 * 60_000);
    expect(p.open.list).toMatchObject([{ state: 'unclear', lastError: `the node answered ${by} with another transaction` }]);
    expect(p.sent).toEqual([]);
  });

  it('closed while it was unclear: the person gave it up, so nothing is sent', async () => {
    const p = page();
    p.open.close(p.id);
    p.replace(p.raised());
    await wait(10 * 60_000);
    expect(p.sent).toEqual([]);
  });

  it.each<[string, (p: ReturnType<typeof page>, close: () => void) => void, number]>([
    ['who spent the coin', (p, close) => { p.during.spenderOf = close; }, 0],
    ['its hex', (p, close) => { p.during.txHex = close; }, 0],
    ['nothing any more, and the browser stores the pair', (p, close) => {
      const { save } = p.history.storage;
      p.history.storage.save = async (h) => { await save(h); close(); };
    }, 1],
  ])('closed while the node is asked for %s: nothing is sent', async (_, closeDuring, kept) => {
    const p = page();
    let isClosed = false;
    closeDuring(p, () => { isClosed = p.open.close(p.id); });
    p.replace(p.raised());
    await wait(10 * 60_000);
    expect(isClosed).toBe(true);
    expect([p.sent, p.open.list, p.history.entries.length]).toEqual([[], [], kept]);
  });

  it.each(['spenderOf', 'txHex'] as const)('a success neither of whose transactions the node knows is taken back, also while it does not answer %s', async (question) => {
    const p = page({ state: 'sent' }, { isShown: false });
    p.replace(p.raised());
    p.during[question] = () => { throw new Error(`no answer to ${question}`); };
    await wait(ASK_FIRST_MS);
    expect(p.open.list).toEqual([]);
    await wait(ASK_FIRST_MS + 2 * SENT_GONE_MS);
    expect(p.open.list).toMatchObject([{ state: 'unclear', lastError: `no answer to ${question}` }]);
    delete p.during[question];
    await wait(5 * 60_000);
    expect(p.open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE }]);
  });

  describe('closed after it was sent, and the node knows neither transaction any more', () => {
    /** Until this returns, the page took the success back and shows the entry again. */
    async function takenBack(spenderOf: (p: ReturnType<typeof page>) => void) {
      const p = page({ state: 'sent' });
      expect(p.open.close(p.id)).toBe(true);
      expect(p.open.list).toEqual([]);
      spenderOf(p);
      await wait(2 * ASK_FIRST_MS + 2 * SENT_GONE_MS);
      expect(p.open.list).toMatchObject([{ id: p.id, state: 'unclear' }]);
      expect(p.sent).toEqual([]);
      return p;
    }
    const NO_ANSWER: Array<[string, (p: ReturnType<typeof page>) => void]> = [
      ['does not say who spent the coin', (p) => { p.during.spenderOf = () => { throw new Error('no answer'); }; }],
      ['knows no spender yet', () => {}],
    ];

    it.each(NO_ANSWER)('and %s: shown again, and made again once it names the replacement', async (_, spenderOf) => {
      const p = await takenBack(spenderOf);
      p.replace(p.raised());
      delete p.during.spenderOf;
      await wait(5 * 60_000);
      expect(p.sent).toHaveLength(1);
      expect(p.open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE, second: { txid: txidOf(p.sent[0]) } }]);
    });

    it.each(NO_ANSWER)('and %s: closed once more as unclear, nothing is sent', async (_, spenderOf) => {
      const p = await takenBack(spenderOf);
      expect(p.open.close(p.id)).toBe(true);
      p.replace(p.raised());
      delete p.during.spenderOf;
      await wait(10 * 60_000);
      expect([p.sent, p.open.list]).toEqual([[], []]);
    });
  });

  it('closed after it was sent, and the node loses only the second transaction: sent again', async () => {
    const p = page({ state: 'sent' });
    p.open.close(p.id);
    p.txs[p.built.commitTxid] = 'mempool';
    await wait(2 * ASK_FIRST_MS + 2 * SENT_GONE_MS);
    expect(p.sent).toEqual([p.built.revealHex]);
    expect(p.open.list).toMatchObject([{ state: 'sent' }]);
  });

  it('closed after it was sent: it is made again, and the page shows it', async () => {
    const p = page({ state: 'sent' });
    p.txs[p.built.commitTxid] = 'mempool';
    p.txs[p.built.revealTxid] = 'mempool';
    p.open.close(p.id);
    p.replace(p.raised());
    await wait(ASK_FIRST_MS);
    expect(p.open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE }]);
  });

  describe('the replacement pays too little for the second transaction', () => {
    const ID = normalizeInscriptionId(`${'a'.repeat(64)}i0`);
    const NOTHING_SPENT = previewFailure('').userMessage;
    const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
    /** A page whose replacement set `aside` sats aside for an inscription of 10,000, and what the indexes say about that coin. */
    function tooLittle({ height = 9, aside = 9_000n }: { height?: number | null; aside?: bigint } = {}) {
      const says: { scan: UtxoClassification | Error; at: number | 'unplaced' | null; content: Partial<CatUtxoContent> } = { scan: 'clean', at: null, content: {} };
      const read: string[] = [];
      let coinThere = '';
      const inscriptionAt = (offset: number) => { says.scan = { verdict: 'has-assets', assets: { ...NOTHING, inscriptionIds: [ID] } }; says.at = offset; };
      const p = page({}, undefined, { postageSats: 10_000 }, {
          scan: { classify: async (o) => { read.push(o); if (says.scan instanceof Error) throw says.scan; return says.scan; } },
          catUtxoContent: {
            inspectCatUtxo: async (o): Promise<CatUtxoContent> => ({
              indexed: true, spent: false, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false,
              assets: says.at === null ? [] : [{ kind: 'inscription', inscriptionId: ID, number: null, sat: null, satpoint: says.at === 'unplaced' ? null : `${o}:${says.at}` }],
              ...says.content,
            }),
          },
      });
      const replaceNow = (at: number | null) => { const by = p.replace(pay([coin], [{ ...p.amount, amount: aside }, p.lower(2_000n)]), at); coinThere = `${by}:0`; return by; };
      const by = replaceNow(height);
      return { ...p, says, read, by, coinThere: () => coinThere, inscriptionAt, replaceNow };
    }

    it('in a block: the page offers the amount, with what arrives and the fee, and a click sends it', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      expect(p.open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' }]);
      const preview = await p.open.previewAmountBack(p.id, 2);
      expect(preview).toMatchObject({ address: paymentAddress, assetConsentRequest: null, blocked: null });
      expect((preview?.amountSats ?? 0) + (preview?.feeSats ?? 0)).toBe(9_000);
      expect(p.sent).toEqual([]);

      const txid = await p.open.getAmountBack(p.id, 2);
      expect(p.sent.map(txidOf)).toEqual([txid]);
      expect(outputsOf(p.sent[0])).toEqual([{ script: payment.script, amount: BigInt(preview?.amountSats ?? 0) }]);
      expect(p.open.list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, amountBack: 'sent', txid, coins: [p.coinThere()], second: null, feeWarning: null }]);
      // Read for the preview and once more for the click.
      expect(p.read).toEqual([p.coinThere(), p.coinThere()]);
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ userMessage: AMOUNT_BACK_SENT });
      expect(p.open.close(p.id)).toBe(true);
    });

    it('the address and the transaction as a page shows them: the short form with its label, and the full value for the tooltip', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      const { address } = await p.open.previewAmountBack(p.id, 2) ?? {};
      expect(amountBackToLine(address ?? '')).toEqual({ label: 'To', short: `${paymentAddress.slice(0, 8)}…${paymentAddress.slice(-8)}`, full: paymentAddress });
      const txid = await p.open.getAmountBack(p.id, 2);
      expect(amountBackTransactionLine(p.open.list[0].txid ?? '')).toEqual({ label: 'Transaction', short: `${txid.slice(0, 8)}…${txid.slice(-8)}`, full: txid });
    });

    it('not in a block yet: nothing is offered, because it can be replaced once more', async () => {
      const p = tooLittle({ height: null });
      await wait(ASK_FIRST_MS);
      expect(p.open.list).toMatchObject([{ state: 'unclear', amountBack: null }]);
      expect(await p.open.previewAmountBack(p.id, 2)).toBeNull();
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ name: 'AmountBackError', userMessage: NOTHING_SPENT });
      p.replaceNow(9);
      await wait(5 * 60_000);
      expect(p.open.list).toMatchObject([{ state: 'replaced', amountBack: 'offered' }]);
      expect(p.sent).toEqual([]);
    });

    it('replaced once more by one that sets nothing aside: nothing is offered', async () => {
      const p = tooLittle({ height: null });
      await wait(ASK_FIRST_MS);
      p.replace(pay([coin], [p.lower(2_000n)]), 9);
      await wait(5 * 60_000);
      expect(p.open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_REPLACED, amountBack: null }]);
      expect(await p.open.previewAmountBack(p.id, 2)).toBeNull();
    });

    it('two clicks at once send it once', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      const [a, b] = await Promise.all([p.open.getAmountBack(p.id, 2), p.open.getAmountBack(p.id, 5)]);
      expect([a, p.sent.length]).toEqual([b, 1]);
    });

    it('an inscription at the end of it would go to the miner: only with a confirmation that names it', async () => {
      const p = tooLittle();
      p.inscriptionAt(8_999);
      await wait(ASK_FIRST_MS);
      const request = (await p.open.previewAmountBack(p.id, 2))?.assetConsentRequest;
      expect(request?.statements).toEqual([keepNumbersOnOneLine(`I know that Inscription ${shortenIdentifier(ID)} goes to the miner as fee and is lost.`)]);
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ userMessage: keepNumbersOnOneLine(`I know that Inscription ${ID} goes to the miner as fee and is lost.`) });
      await expect(p.open.getAmountBack(p.id, 2, [{ token: 'of something else' }])).rejects.toMatchObject({ userMessage: CONSENT_STALE.userMessage });
      expect(p.sent).toEqual([]);
      await p.open.getAmountBack(p.id, 2, [{ token: request?.token ?? '' }]);
      expect(p.sent).toHaveLength(1);
    });

    it('an inscription that came onto it after the preview stops the click', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      expect(await p.open.previewAmountBack(p.id, 2)).toMatchObject({ assetConsentRequest: null, blocked: null });
      p.inscriptionAt(8_999);
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toBeInstanceOf(AmountBackError);
      expect(p.sent).toEqual([]);
    });

    const CAT = parseCatId('b'.repeat(64));
    const RARE: RareSatOnCoin = { sat: '1890000000000', block: 378, kind: 'uncommon', offset: 0 };
    const carries = (assets: Partial<UtxoAssetDetail>, content: (o: string) => Partial<CatUtxoContent>) => (p: ReturnType<typeof tooLittle>) => {
      p.says.scan = { verdict: 'has-assets', assets: { ...NOTHING, ...assets } };
      p.says.content = content(p.coinThere());
    };
    it.each<[string, (p: ReturnType<typeof tooLittle>) => void]>([
      ['an inscription', (p) => p.inscriptionAt(0)],
      ['a cat', carries({ catIds: [CAT], cats: [{ catId: CAT, number: 7, sat: 1 }], catSat: 1 }, (o) => ({ assets: [{ kind: 'cat', catId: CAT, number: 7, sat: 1, satpoint: `${o}:0` }] }))],
      ['a rare sat', carries({ rareSat: { sat: RARE.sat, block: RARE.block, rarity: 'uncommon' }, rareSats: [RARE] }, () => ({ rareSats: [RARE] }))],
      ['a rune', carries({ runeNames: ['UNCOMMON•GOODS'] }, () => ({ runeNames: ['UNCOMMON•GOODS'] }))],
    ])('%s in front of it: all of it goes to the ordinals address, and nothing is asked', async (_, put) => {
      const p = tooLittle();
      put(p);
      await wait(ASK_FIRST_MS);
      const preview = await p.open.previewAmountBack(p.id, 2);
      expect(preview).toMatchObject({ address: ordinalsAddress, assetConsentRequest: null, blocked: null });
      await p.open.getAmountBack(p.id, 2);
      expect(outputsOf(p.sent[0])).toEqual([{ script: ordinals.script, amount: BigInt(preview?.amountSats ?? 0) }]);
    });

    it('an inscription that came in front of it after the preview: the click sends it to the ordinals address', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      expect(await p.open.previewAmountBack(p.id, 2)).toMatchObject({ address: paymentAddress });
      p.inscriptionAt(0);
      await p.open.getAmountBack(p.id, 2);
      expect(outputsOf(p.sent[0])).toMatchObject([{ script: ordinals.script }]);
    });

    it('300 sats left are enough for the paying address and too little for the ordinals address', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      const leaves300 = async () => { const at100 = await p.open.previewAmountBack(p.id, 10); return 8_700 / ((at100?.feeSats ?? 0) / 10); };
      expect(await p.open.previewAmountBack(p.id, await leaves300())).toMatchObject({ address: paymentAddress, amountSats: 300 });
      p.inscriptionAt(0);
      const rate = await leaves300();
      expect(await p.open.previewAmountBack(p.id, rate)).toMatchObject({ blocked: AMOUNT_BACK_FEE_TOO_HIGH, blockedBy: 'fee', address: null, amountSats: null, feeSats: null, assetConsentRequest: null });
      await expect(p.open.getAmountBack(p.id, rate)).rejects.toMatchObject({ name: 'AmountBackError', userMessage: AMOUNT_BACK_FEE_TOO_HIGH });
      expect(p.open.list).toMatchObject([{ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' }]);
      expect(p.sent).toEqual([]);
      // A lower rate helps, as the sentence says.
      await p.open.getAmountBack(p.id, 2);
      expect(p.sent).toHaveLength(1);
    });

    it('300 sats aside are too little at every fee rate: the entry no longer says that they can be had, and a listener hears it', async () => {
      const p = tooLittle({ aside: 300n });
      await wait(ASK_FIRST_MS);
      expect(p.open.list).toMatchObject([{ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' }]);
      const heard: string[] = [];
      p.open.subscribe(([entry]) => heard.push(entry.sentence));
      for (const rate of [2, 0.1]) {
        expect(await p.open.previewAmountBack(p.id, rate)).toMatchObject({ blocked: AMOUNT_BACK_TOO_SMALL, blockedBy: 'too-small', address: null, amountSats: null });
      }
      expect(heard).toEqual([OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_INSCRIBE_REPLACED]);
      expect(p.open.list).toMatchObject([{ sentence: OPEN_INSCRIBE_REPLACED, amountBack: 'offered' }]);
      await expect(p.open.getAmountBack(p.id, 0.1)).rejects.toMatchObject({ userMessage: AMOUNT_BACK_TOO_SMALL });
      expect(p.sent).toEqual([]);
    });

    it('340 sats aside are too little for the ordinals address only: once the inscription is gone they can be had', async () => {
      const p = tooLittle({ aside: 340n });
      p.inscriptionAt(0);
      await wait(ASK_FIRST_MS);
      expect(await p.open.previewAmountBack(p.id, 0.1)).toMatchObject({ blockedBy: 'too-small' });
      p.says.scan = new Error('no answer');
      expect(await p.open.previewAmountBack(p.id, 0.1)).toMatchObject({ blockedBy: 'unread' });
      expect(p.open.list).toMatchObject([{ sentence: OPEN_INSCRIBE_REPLACED }]);
      p.says.scan = 'clean';
      expect(await p.open.previewAmountBack(p.id, 0.1)).toMatchObject({ blocked: null, blockedBy: null, address: paymentAddress });
      expect(p.open.list).toMatchObject([{ sentence: OPEN_INSCRIBE_AMOUNT_LEFT }]);
    });

    it('a click on an entry with nothing to get back, or on one that is gone, says that nothing is spent', async () => {
      const p = tooLittle();
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ userMessage: NOTHING_SPENT });
      await wait(ASK_FIRST_MS);
      p.open.close(p.id);
      await expect(p.open.getAmountBack('open-99', 2)).rejects.toMatchObject({ userMessage: NOTHING_SPENT });
      expect(p.sent).toEqual([]);
    });

    it.each(['min relay fee not met', 'non-final', 'dust', 'mempool-script-verify-flag-failed (Invalid Schnorr signature)', 'too-long-mempool-chain', 'max-fee-exceeded'])(
      'surely refused by the node (%s): the message does not send the person to look for it in the wallet', async (reason) => {
        const p = tooLittle();
        await wait(ASK_FIRST_MS);
        p.refuse.reason = reason;
        const err = await p.open.getAmountBack(p.id, 2).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(AmountBackError);
        expect((err as AmountBackError).userMessage).not.toMatch(/check your wallet/i);
        expect((err as AmountBackError).userMessage).toMatch(/nothing was sent/i);
      });

    it.each<[string, (p: ReturnType<typeof tooLittle>) => void]>([
      ['the scan has no answer', (p) => { p.says.scan = new Error('no answer'); }],
      ['the scan names nothing of what is there', (p) => { p.says.scan = 'has-assets'; }],
      ['the scan names an inscription the index does not list', (p) => { p.inscriptionAt(0); p.says.at = null; }],
      ['the index lists an inscription and not on which sat it is', (p) => { p.inscriptionAt(0); p.says.at = 'unplaced'; }],
    ])('%s: it stays where it is, and can be sent once the coin can be read', async (_, unread) => {
      const p = tooLittle();
      unread(p);
      await wait(ASK_FIRST_MS);
      expect(await p.open.previewAmountBack(p.id, 2)).toMatchObject({ blocked: AMOUNT_BACK_UNREAD, blockedBy: 'unread', address: null, amountSats: null, feeSats: null, assetConsentRequest: null });
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ userMessage: AMOUNT_BACK_UNREAD });
      expect(p.sent).toEqual([]);
      p.says.scan = 'clean';
      await p.open.getAmountBack(p.id, 2);
      expect(p.sent).toHaveLength(1);
    });

    it('refused by the node: the amount is still offered, and the next click tries again', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      p.refuse.reason = 'min relay fee not met';
      await expect(p.open.getAmountBack(p.id, 0.1)).rejects.toMatchObject({ message: 'min relay fee not met' });
      expect(p.open.list).toMatchObject([{ state: 'replaced', amountBack: 'offered' }]);
      p.refuse.reason = null;
      await p.open.getAmountBack(p.id, 2);
      expect(p.open.list).toMatchObject([{ amountBack: 'sent' }]);
    });

    describe('the answer to it got lost', () => {
      async function clicked(answer: 'taken' | 'not taken') {
        const p = tooLittle();
        await wait(ASK_FIRST_MS);
        p.lost.answer = answer;
        await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ message: 'Failed to fetch' });
        expect(p.open.list).toMatchObject([{ state: 'unclear', sentence: BROADCAST_OUTCOME_UNKNOWN_LEAD, amountBack: 'sent' }]);
        // A second one with another fee would push the first one out.
        await expect(p.open.getAmountBack(p.id, 5)).rejects.toMatchObject({ name: 'AmountBackError', userMessage: BROADCAST_OUTCOME_UNKNOWN_LEAD });
        p.lost.answer = null;
        return p;
      }

      it('and the node has it: the page says that it is on its way', async () => {
        const p = await clicked('taken');
        await wait(5 * 60_000);
        expect(p.open.list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, txid: txidOf(p.sent[0]) }]);
        expect([p.sent.length, p.open.close(p.id)]).toEqual([1, true]);
      });

      it('and the node had it once and refuses it later: it may still be with others, so no second one is offered', async () => {
        const p = await clicked('taken');
        await wait(5 * 60_000);
        delete p.txs[txidOf(p.sent[0])];
        p.refuse.reason = 'mempool min fee not met';
        await wait(10 * 60_000);
        expect(p.open.list).toMatchObject([{ state: 'unclear', amountBack: 'sent', txid: txidOf(p.sent[0]) }]);
      });

      it('and the node does not have it: the same one is sent again by itself', async () => {
        const p = await clicked('not taken');
        const { txid } = p.open.list[0];
        await wait(5 * 60_000);
        expect(p.sent.map(txidOf)).toEqual([txid]);
        expect(p.open.list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, txid }]);
      });

      it('and the node refuses it afterwards: the amount is offered again, and a click with another fee sends it', async () => {
        const p = await clicked('not taken');
        p.refuse.reason = 'mempool min fee not met';
        await wait(5 * 60_000);
        expect(p.open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered', txid: p.built.commitTxid, coins: [outpoint], lastError: 'mempool min fee not met' }]);
        p.refuse.reason = null;
        const txid = await p.open.getAmountBack(p.id, 5);
        expect(p.sent.map(txidOf)).toEqual([txid]);
      });
    });

    it('the node loses it: the same transaction goes out again by itself, and while the node refuses it nobody is told that it is on its way', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      const txid = await p.open.getAmountBack(p.id, 2);
      p.spent.by = { by: null };
      delete p.txs[txid];
      p.refuse.reason = 'mempool min fee not met';
      await wait(4 * SENT_GONE_MS);
      expect(p.open.list).toMatchObject([{ state: 'unclear', sentence: BROADCAST_OUTCOME_UNKNOWN_LEAD, amountBack: 'sent', lastError: 'mempool min fee not met' }]);
      p.refuse.reason = null;
      await wait(5 * 60_000);
      expect(p.open.list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, txid }]);
      expect(p.sent).toEqual([p.sent[0], p.sent[0]]);
    });

    it('closed: no question, because the next page offers it again', async () => {
      const p = tooLittle();
      await wait(ASK_FIRST_MS);
      expect([p.open.close(p.id), p.open.list.length]).toEqual([true, 0]);
    });

    it('without a way to read coins it is offered and never sent', async () => {
      const p = page({}, undefined, { postageSats: 10_000 });
      p.replace(pay([coin], [{ ...p.amount, amount: 9_000n }, p.lower(2_000n)]), 9);
      await wait(ASK_FIRST_MS);
      expect(await p.open.previewAmountBack(p.id, 2)).toMatchObject({ blocked: AMOUNT_BACK_UNREAD });
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ userMessage: AMOUNT_BACK_UNREAD });
      expect(p.sent).toEqual([]);
    });
  });
});
