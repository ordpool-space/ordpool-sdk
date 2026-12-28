/**
 * The inscribe broadcast against a real bitcoind behind esplora.
 *
 * The unit spec pins every branch of `broadcastCommitAndReveal` with the
 * answers it expects; this pins that the node really answers that way. The
 * claim that matters for money: a reveal the node refuses keeps the commit off
 * the network and the funding coin unspent. Bare `submitpackage` would have
 * kept the commit on its own, which is the reason the dry run exists.
 */
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { checkHistoryEntry, coinsOf, EXPORT_OBSOLETE_CONFIRMATIONS } from '../../src/history/check-history-entry';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import type { InscribeHistoryEntry } from '../../src/history/wallet-history';
import { recordWalletHistory, refreshWalletHistory } from '../../src/history/wallet-history-store';
import { esploraTxStatus, inscribeHistoryRecord, type InscribeHistoryStorage, pageQueue } from '../../src/inscribe/inscribe-history';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { describe, expect, it, beforeAll } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { InscribeInputError } from '../../src/inscribe/inscribe-errors';
import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import {
  broadcastCommitAndReveal,
  esploraInscribeTransport,
  packageState,
  type SignedCommitAndReveal,
} from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { IN_A_BLOCK_REFUSAL } from '../chain/esplora-differences';
import { esploraServer } from '../stack-ports';
import {
  esploraUrl,
  fundUninscribed,
  mineBlocks,
  rpc,
  waitForEsploraSync,
  waitForRelay,
} from './regtest-helpers';

const scureRegtest = toScureNetwork(Network.Regtest);
const transport = esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() });

/** A funded inscribe whose commit is signed by the regtest wallet; nothing sent. */
async function signedInscribe(label: string, coin?: Awaited<ReturnType<typeof fundUninscribed>>) {
  const f = coin ?? await fundUninscribed();
  const built = createInscribeTransactions({
    paymentOutput: { ...f.utxo, status: { confirmed: true } },
    paymentPublicKey: f.fundingPubkey,
    paymentAddress: f.fundingAddr,
    recipientAddress: btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scureRegtest, true).address!,
    body: new TextEncoder().encode(`package broadcast: ${label}`),
    contentType: 'text/plain;charset=utf-8',
    feeRatePerVbyte: 2,
    network: Network.Regtest,
  });
  /** The commit signed by the regtest wallet. Another sighash type gives another signature and the same txid; Core signs only with the type the PSBT names. */
  const signCommit = (sighash: { name: string; type: number } = { name: 'ALL', type: btc.SigHash.ALL }): string => {
    const commit = btc.Transaction.fromPSBT(built.commitPsbt);
    for (let i = 0; i < commit.inputsLength; i++) commit.updateInput(i, { sighashType: sighash.type });
    const processed = JSON.parse(rpc(
      '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
      `psbt=${base64.encode(commit.toPSBT())}`, 'sign=true', 'finalize=true', `sighashtype=${sighash.name}`,
    )) as { complete: boolean; hex: string };
    expect(processed.complete).toBe(true);
    return processed.hex;
  };
  const pair: SignedCommitAndReveal = {
    commitHex: signCommit(),
    revealHex: built.revealHex,
    commitTxId: built.commitTxid,
    revealTxId: built.revealTxid,
    commitAddress: built.commitAddress,
    inscriptionCount: 1,
    recipients: [],
    payer: built.commitAddress,
    ordinalsAddress: built.commitAddress,
    walletType: KnownOrdinalWalletType.xverse,
    oneTimeKey: hex.encode(built.ephemeral.privKey),
  };
  return { f, built, pair, signCommit };
}

/**
 * The reveal with one byte of its script-path signature flipped. The txid is
 * unchanged (witness data is not part of it); the node refuses it on the
 * signature check.
 */
function withBrokenSignature(revealHex: string): string {
  const tx = btc.Transaction.fromRaw(hex.decode(revealHex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
  const sig = hex.encode(tx.getInput(0).finalScriptWitness![0]);
  const flipped = sig.slice(0, 2) === '00' ? `01${sig.slice(2)}` : `00${sig.slice(2)}`;
  expect(revealHex.split(sig).length).toBe(2); // the signature occurs exactly once
  return revealHex.replace(sig, flipped);
}

function inMempool(txid: string): boolean {
  waitForRelay();
  return (JSON.parse(rpc('getrawmempool')) as string[]).includes(txid);
}

/** The funding coin as the node sees it, mempool included; '' once spent. */
function fundingCoin(f: { utxo: { txid: string; vout: number } }): string {
  waitForRelay();
  return rpc('gettxout', f.utxo.txid, String(f.utxo.vout), 'true').trim();
}

function pendingEntry(pair: { commitTxId: string; commitHex: string; revealTxId: string; revealHex: string }): InscribeHistoryEntry {
  const [commit, reveal] = [{ txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex }];
  return {
    v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [], payer: null, commit, reveal,
    inscriptionIds: [`${pair.revealTxId}i0`], commitInputs: coinsOf(commit), status: 'pending',
  };
}

describe('inscribe package broadcast on regtest (bitcoind behind esplora)', () => {
  beforeAll(async () => {
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
  });

  it('sends a valid commit and reveal together', async () => {
    const { pair } = await signedInscribe('valid');
    await broadcastCommitAndReveal(transport, pair);
    expect([inMempool(pair.commitTxId), inMempool(pair.revealTxId)]).toEqual([true, true]);
    // esplora serves both at once, not only after its next mempool sync: a page
    // links to the reveal the moment the package is in.
    const lookups = await Promise.all([pair.commitTxId, pair.revealTxId].map(async (txid) => (await fetch(`${esploraUrl()}/tx/${txid}`)).status));
    expect(lookups).toEqual([200, 200]);
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
  });

  it('keeps the commit off the network and the funding coin unspent when the node refuses the reveal', async () => {
    const { f, pair } = await signedInscribe('refused reveal');
    const before = fundingCoin(f);
    expect(JSON.parse(before).value).toBe(f.utxo.value / 1e8);

    const err = await broadcastCommitAndReveal(transport, { ...pair, revealHex: withBrokenSignature(pair.revealHex) }).catch(e => e);
    expect(err).toBeInstanceOf(InscribeInputError);
    expect((err as InscribeInputError).code).toBe('package-rejected');

    // The coin the commit would spend is exactly as it was: nothing was sent.
    expect(fundingCoin(f)).toBe(before);
  });

  it('bare submitpackage keeps the commit alone when it refuses the reveal, and the signed reveal can follow on its own', async () => {
    const { f, built, pair } = await signedInscribe('bare submitpackage');
    const outcomes = await transport.submitPackage([pair.commitHex, withBrokenSignature(pair.revealHex)]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].kind).toBe('result');
    expect(outcomes[0].kind === 'result' && outcomes[0].result.package_msg).toBe('transaction failed');
    expect(packageState(outcomes, pair.commitTxId, pair.revealTxId)).toBe('commit-only');

    // The commit is in the mempool on its own, paying exactly the commit fee.
    waitForRelay();
    const entry = JSON.parse(rpc('getmempoolentry', pair.commitTxId)) as { fees: { base: number } };
    expect(Math.round(entry.fees.base * 1e8)).toBe(built.fees.commitFeeSats);
    expect(fundingCoin(f)).toBe('');

    // A retry now meets `txn-already-in-mempool` on the commit and finishes by
    // sending the valid reveal alone.
    await broadcastCommitAndReveal(transport, pair);
    expect(inMempool(pair.revealTxId)).toBe(true);
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
  });

  const refusalOf = async (pair: SignedCommitAndReveal) => (await transport.testPackage([pair.commitHex, pair.revealHex]))[0]['reject-reason'];

  it('a commit sent before with another signature: the reveal follows', async () => {
    const { pair, signCommit } = await signedInscribe('another signature');
    const sentElsewhere = signCommit({ name: 'ALL|ANYONECANPAY', type: btc.SigHash.ALL_ANYONECANPAY });
    expect(sentElsewhere).not.toBe(pair.commitHex);
    expect(await transport.sendTransaction(sentElsewhere)).toBe(pair.commitTxId);
    expect(await refusalOf(pair)).toBe('txn-same-nonwitness-data-in-mempool');
    await broadcastCommitAndReveal(transport, pair);
    expect(inMempool(pair.revealTxId)).toBe(true);
    await waitForEsploraSync(mineBlocks(1));
  });

  it.each([
    ['its outputs are in the coin cache', 'txn-already-known', false],
    ['the coin cache was written out', IN_A_BLOCK_REFUSAL[esploraServer()], true],
  ])('a commit that is in a block already, %s: %s, and the reveal follows', async (_, reason, flush) => {
    const { pair } = await signedInscribe(`in a block, ${flush}`);
    await transport.sendTransaction(pair.commitHex);
    await waitForEsploraSync(mineBlocks(1));
    // Writes the coin cache to disk and empties it.
    if (flush) rpc('gettxoutsetinfo', 'none');
    expect(await refusalOf(pair)).toBe(reason);
    await broadcastCommitAndReveal(transport, pair);
    expect(inMempool(pair.revealTxId)).toBe(true);
    await waitForEsploraSync(mineBlocks(1));
  });

  it.each([
    ['in the mempool', false, false],
    ['in a block', true, false],
    ['in a block, the coin cache written out', true, true],
  ])('both transactions are out already, %s: sending the pair again is done, not an error', async (_, inABlock, flush) => {
    const { pair } = await signedInscribe(`sent twice, ${inABlock}, ${flush}`);
    await transport.sendTransaction(pair.commitHex);
    await transport.sendTransaction(pair.revealHex);
    if (inABlock) await waitForEsploraSync(mineBlocks(1));
    if (flush) rpc('gettxoutsetinfo', 'none');
    await expect(broadcastCommitAndReveal(transport, pair)).resolves.toEqual({ kept: true });
    if (!inABlock) await waitForEsploraSync(mineBlocks(1));
  });

  it('a coin spent by another transaction: refused while that one is pending, kept and not claimed as unsent once it is in a block', async () => {
    const other = await signedInscribe('the other spend');
    const { pair } = await signedInscribe('the coin is gone', other.f);
    // Straight to the node, as another wallet or another tab does: this page knows nothing of it.
    await transport.sendTransaction(other.pair.commitHex);
    await transport.sendTransaction(other.pair.revealHex);
    expect(await refusalOf(pair)).toBe('bip125-replacement-disallowed');
    expect(await broadcastCommitAndReveal(transport, pair).catch((e) => e.code)).toBe('package-rejected');

    await waitForEsploraSync(mineBlocks(1));
    expect(await refusalOf(pair)).toBe('missing-inputs');
    const history = memoryWalletHistory();
    expect(await broadcastCommitAndReveal(esploraInscribeTransport([esploraUrl()], { history }), pair).catch((e) => e.code)).toBe('commit-outcome-unknown');
    const { checked } = await refreshWalletHistory(history, esploraHistoryNode([esploraUrl()]));
    expect(checked).toEqual({ [pair.commitTxId]: { finding: 'replaced-confirmed' } });
  });

  it('an inscribe whose first transaction is in a block alone: only the second is sent', async () => {
    const { pair } = await signedInscribe('first one mined');
    await transport.sendTransaction(pair.commitHex);
    await waitForEsploraSync(mineBlocks(1));
    const { entry: kept, finding } = await checkHistoryEntry(pendingEntry(pair), esploraHistoryNode([esploraUrl()]));
    expect([finding, kept?.status, inMempool(pair.revealTxId)]).toEqual(['waiting', 'pending', true]);
  });

  it('an inscribe in a block the index does not show yet stays as it is, and nothing is sent', async () => {
    const node = esploraHistoryNode([esploraUrl()]);
    const { pair } = await signedInscribe('index behind');
    const entry = pendingEntry(pair);
    const sent: string[] = [];
    // What the index says between the block leaving the node's mempool and its own reading of the block.
    const behind = {
      ...node, txStatus: async () => 'missing' as const, spenderOf: async () => ({ by: null }),
      sendTransaction: async (h: string) => { sent.push(h); return node.sendTransaction(h); },
    };
    const before = (await checkHistoryEntry(entry, behind)).finding;
    await transport.sendTransaction(pair.commitHex);
    await transport.sendTransaction(pair.revealHex);
    await waitForEsploraSync(mineBlocks(1));
    const { entry: kept, finding } = await checkHistoryEntry(entry, behind);
    expect({ before, finding, kept, sent }).toEqual({ before: 'missing', finding: 'unavailable', kept: entry, sent: [] });
  });

  it('a reveal that was held back is seen as missing and sent by the next refresh', async () => {
    const txStatus = esploraTxStatus([esploraUrl()]);
    const node = esploraHistoryNode([esploraUrl()]);
    const { pair } = await signedInscribe('held back');
    const history = memoryWalletHistory();
    const entry = pendingEntry(pair);
    const { commit, reveal } = entry;
    await recordWalletHistory(history.storage, entry);
    const refresh = async () => {
      const { entries, checked } = await refreshWalletHistory(history, node);
      return [entries[0].status, checked[pair.commitTxId]?.finding];
    };
    const states = () => Promise.all([txStatus(pair.commitTxId), txStatus(pair.revealTxId)]);

    expect(await states()).toEqual(['missing', 'missing']);
    expect(await refresh()).toEqual(['commit-missing', 'missing']);

    await transport.sendTransaction(pair.commitHex);
    expect(await states()).toEqual(['mempool', 'missing']);
    expect(await refresh()).toEqual(['pending', 'waiting']);
    expect(inMempool(pair.revealTxId)).toBe(true);
    expect(await states()).toEqual(['mempool', 'mempool']);
    expect(await refresh()).toEqual(['pending', 'waiting']);

    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    expect(await states()).toEqual(['confirmed', 'confirmed']);
    expect(await refresh()).toEqual(['confirmed', 'confirmed']);
    // The signed pair stays until its block is deep enough, from then on only the ids.
    expect(history.entries).toEqual([{ ...entry, status: 'confirmed' }]);
    await waitForEsploraSync(mineBlocks(EXPORT_OBSOLETE_CONFIRMATIONS - 1));
    expect(await refresh()).toEqual(['confirmed', 'confirmed']);
    expect(history.entries).toEqual([{ ...entry, status: 'confirmed', commit: { ...commit, hex: null }, reveal: { ...reveal, hex: null } }]);
  });

  it('the same from a record in the earlier list, which moves over once it is in a block', async () => {
    const txStatus = esploraTxStatus([esploraUrl()]);
    const node = esploraHistoryNode([esploraUrl()]);
    const { pair } = await signedInscribe('held back');
    const record = inscribeHistoryRecord(
      { commit: { txid: pair.commitTxId, hex: pair.commitHex }, reveal: { txid: pair.revealTxId, hex: pair.revealHex } },
      [`${pair.revealTxId}i0`], Date.now(),
    );
    let stored: unknown = [record];
    const earlier: InscribeHistoryStorage = { load: () => stored, save: (list) => { stored = list; }, exclusive: pageQueue() };
    const own = memoryWalletHistory();
    const refresh = async () => {
      const { entries, checked } = await refreshWalletHistory({ storage: own.storage, earlier }, node);
      return [entries[0].status, checked[pair.commitTxId]?.finding];
    };
    const states = () => Promise.all([txStatus(pair.commitTxId), txStatus(pair.revealTxId)]);

    expect(await states()).toEqual(['missing', 'missing']);
    expect(await refresh()).toEqual(['commit-missing', 'missing']);

    await transport.sendTransaction(pair.commitHex);
    expect(await states()).toEqual(['mempool', 'missing']);
    expect(await refresh()).toEqual(['pending', 'waiting']);
    expect(inMempool(pair.revealTxId)).toBe(true);
    expect(await states()).toEqual(['mempool', 'mempool']);
    expect(await refresh()).toEqual(['pending', 'waiting']);
    expect([stored, own.entries]).toEqual([[{ ...record, status: 'pending' }], []]);

    await waitForEsploraSync(mineBlocks(1));
    expect(await states()).toEqual(['confirmed', 'confirmed']);
    expect(await refresh()).toEqual(['confirmed', 'confirmed']);
    await waitForEsploraSync(mineBlocks(EXPORT_OBSOLETE_CONFIRMATIONS - 1));
    expect(await refresh()).toEqual(['confirmed', 'confirmed']);
    expect(stored).toEqual([]);
    expect(own.entries).toMatchObject([{ v: 2, status: 'confirmed', commit: { txid: pair.commitTxId, hex: null }, reveal: { txid: pair.revealTxId, hex: null } }]);
  });
});
