/**
 * The inscribe broadcast against a real bitcoind behind electrs.
 *
 * The unit spec pins every branch of `broadcastCommitAndReveal` with the
 * answers it expects; this pins that the node really answers that way. The
 * claim that matters for money: a reveal the node refuses keeps the commit off
 * the network and the funding coin unspent. Bare `submitpackage` would have
 * kept the commit on its own, which is the reason the dry run exists.
 */
import { coinsOf } from '../../src/history/check-history-entry';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import type { InscribeHistoryEntry } from '../../src/history/wallet-history';
import { recordWalletHistory, refreshWalletHistory } from '../../src/history/wallet-history-store';
import { esploraTxStatus, inscribeHistoryRecord, recordInscribe, refreshInscribeHistory, type InscribeHistoryStorage } from '../../src/inscribe/inscribe-history';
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
import {
  ELECTRS_URL,
  fundUninscribed,
  mineBlocks,
  rpc,
  waitForElectrsSync,
} from './regtest-helpers';

const scureRegtest = toScureNetwork(Network.Regtest);
const transport = esploraInscribeTransport([ELECTRS_URL], { history: memoryWalletHistory() });

/** A funded inscribe whose commit is signed by the regtest wallet; nothing sent. */
async function signedInscribe(label: string) {
  const f = await fundUninscribed();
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
  const processed = JSON.parse(rpc(
    '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
    `psbt=${base64.encode(built.commitPsbt)}`, 'sign=true', 'finalize=true',
  )) as { complete: boolean; hex: string };
  expect(processed.complete).toBe(true);
  const pair: SignedCommitAndReveal = {
    commitHex: processed.hex,
    revealHex: built.revealHex,
    commitTxId: built.commitTxid,
    revealTxId: built.revealTxid,
    commitAddress: built.commitAddress,
    ephemeral: built.ephemeral,
    inscriptionCount: 1,
    recipients: [],
    payer: built.commitAddress,
  };
  return { f, built, pair };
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
  return (JSON.parse(rpc('getrawmempool')) as string[]).includes(txid);
}

/** The funding coin as the node sees it, mempool included; '' once spent. */
function fundingCoin(f: { utxo: { txid: string; vout: number } }): string {
  return rpc('gettxout', f.utxo.txid, String(f.utxo.vout), 'true').trim();
}

describe('inscribe package broadcast on regtest (bitcoind behind electrs)', () => {
  beforeAll(async () => {
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
  });

  it('sends a valid commit and reveal together', async () => {
    const { pair } = await signedInscribe('valid');
    await broadcastCommitAndReveal(transport, pair);
    expect([inMempool(pair.commitTxId), inMempool(pair.revealTxId)]).toEqual([true, true]);
    // electrs serves both at once, not only after its next mempool sync: a page
    // links to the reveal the moment the package is in.
    const lookups = await Promise.all([pair.commitTxId, pair.revealTxId].map(async (txid) => (await fetch(`${ELECTRS_URL}/tx/${txid}`)).status));
    expect(lookups).toEqual([200, 200]);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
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
    const entry = JSON.parse(rpc('getmempoolentry', pair.commitTxId)) as { fees: { base: number } };
    expect(Math.round(entry.fees.base * 1e8)).toBe(built.fees.commitFeeSats);
    expect(fundingCoin(f)).toBe('');

    // A retry now meets `txn-already-in-mempool` on the commit and finishes by
    // sending the valid reveal alone.
    await broadcastCommitAndReveal(transport, pair);
    expect(inMempool(pair.revealTxId)).toBe(true);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
  });

  it('a reveal that was held back is seen as missing and sent by the next refresh', async () => {
    const txStatus = esploraTxStatus([ELECTRS_URL]);
    const node = esploraHistoryNode([ELECTRS_URL]);
    const { pair } = await signedInscribe('held back');
    const history = memoryWalletHistory();
    const [commit, reveal] = [{ txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex }];
    const entry: InscribeHistoryEntry = {
      v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [], payer: null, commit, reveal,
      inscriptionIds: [`${pair.revealTxId}i0`], commitInputs: coinsOf(commit), status: 'pending',
    };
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
    await waitForElectrsSync(tip);
    expect(await states()).toEqual(['confirmed', 'confirmed']);
    expect(await refresh()).toEqual(['confirmed', 'confirmed']);
    // From then on only the ids are kept.
    expect(history.entries).toEqual([{ ...entry, status: 'confirmed', commit: { ...commit, hex: null }, reveal: { ...reveal, hex: null } }]);
  });

  it('the same from a record in the earlier list', async () => {
    const txStatus = esploraTxStatus([ELECTRS_URL]);
    const { pair } = await signedInscribe('held back');
    let stored: unknown = null;
    const history: InscribeHistoryStorage = { load: () => stored, save: (list) => { stored = list; } };
    await recordInscribe(history, inscribeHistoryRecord(
      { commit: { txid: pair.commitTxId, hex: pair.commitHex }, reveal: { txid: pair.revealTxId, hex: pair.revealHex } },
      [`${pair.revealTxId}i0`], Date.now(),
    ));
    const refresh = async () => {
      const { history: records, results } = await refreshInscribeHistory(history, { txStatus, sendTransaction: (h) => transport.sendTransaction(h) });
      return [records[0].status, results[pair.commitTxId]?.decision.action];
    };
    const states = () => Promise.all([txStatus(pair.commitTxId), txStatus(pair.revealTxId)]);

    expect(await states()).toEqual(['missing', 'missing']);
    expect(await refresh()).toEqual(['commit-missing', 'check-wallet']);

    await transport.sendTransaction(pair.commitHex);
    expect(await states()).toEqual(['mempool', 'missing']);
    expect(await refresh()).toEqual(['pending', 'resend']);
    expect(inMempool(pair.revealTxId)).toBe(true);
    expect(await states()).toEqual(['mempool', 'mempool']);
    expect(await refresh()).toEqual(['pending', 'wait']);

    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    expect(await states()).toEqual(['confirmed', 'confirmed']);
    expect(await refresh()).toEqual(['confirmed', 'done']);
  });
});
