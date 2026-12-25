/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, rbitcoin, both ords, transactions made on regtest
 * Faked:  the ordpool backend in front of each server in its second run: the stub opens the routes that backend opens
 * Proves: what each esplora answer (known, unknown, malformed; mempool and block) becomes in the SDK function that asks
 */
import { randomBytes } from 'node:crypto';

import { beforeAll, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { sendUnlessOut } from '../../src/cat21-broadcast/send-unless-out';
import { Cat21Service } from '../../src/cat21-mint/cat21.service';
import { readOutspend } from '../../src/cat21-ord/inspect-cat-utxo';
import { checkHistoryEntry } from '../../src/history/check-history-entry';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { broadcastCommitAndReveal, esploraInscribeTransport, type SignedCommitAndReveal } from '../../src/inscribe/inscribe-package-broadcast';
import { Network } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';
import { e2eTimeoutMs } from '../e2e-timeout';
import {
  electrsUrl, ordStockUrl, ordUrl,
  fundCommonSats, makeWatchOnlyTestAccount, mineBlocks, rpc, seedListedCat, waitForOrdReady, waitForOrdStockReady, type ElectrsUtxo,
} from '../regtest/regtest-helpers';
import { waitForElectrsBlock } from '../regtest/electrs-synced';
import { stackUrl } from '../stack-ports';
import { SPENT_ON_REFUSAL } from './esplora-differences';

/** A server that answers the esplora paths. Status and shape are the contract, an error text never is. */
interface EsploraServer {
  name: string;
  /** The esplora root. */
  url: string;
  /** The same server under `/api`, as production serves it. */
  mempoolApiUrl: string;
  /** The server itself, with every route it has: what the waits ask. */
  own: string;
  /** Why it refuses a transaction of a block whose outputs are all spent. */
  spentOn: { tested: string; sent: string };
}

const SERVERS: EsploraServer[] = [
  { name: 'electrs', own: electrsUrl(), stub: stackUrl('feesStub'), spentOn: SPENT_ON_REFUSAL.electrs },
  { name: 'rbitcoin', own: stackUrl('rbitcoin'), stub: stackUrl('rbitcoinStub'), spentOn: SPENT_ON_REFUSAL.rbitcoin },
].flatMap(({ name, own, stub, spentOn }) => [
  { name, url: own, mempoolApiUrl: stub, own, spentOn },
  { name: `${name} behind the routes ordpool.space opens`, url: `${stub}/api`, mempoolApiUrl: stub, own, spentOn },
]);

const UNKNOWN_TXID = '11'.repeat(32);
const wallet = (...args: string[]) => rpc('-rpcwallet=ordpool-e2e', ...args).trim();
const newAddress = () => wallet('getnewaddress', '', 'bech32m');
/** The last character changed: right network, wrong checksum. */
const brokenAddress = (address: string) => address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q');
/** The value, or `rejected` with whether the error says anything. */
const outcome = <T>(p: Promise<T>) => p.then((value) => ({ value }), (e: Error) => ({ rejected: e.message.length > 0 }));

/**
 * Resolves once bitcoind holds `txid` in its mempool. electrs hands a sent
 * transaction to bitcoind itself; rbitcoin checks it on its own and passes it on
 * over p2p, so a block mined or a coin picked right after the send could miss it.
 */
async function inNode(txid: string): Promise<void> {
  const deadline = Date.now() + e2eTimeoutMs();
  while (!(JSON.parse(rpc('getrawmempool')) as string[]).includes(txid)) {
    if (Date.now() > deadline) throw new Error(`bitcoind never got ${txid}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** A signed transaction of the funding wallet that nobody has seen. */
function signedUnsent(address: string): { hex: string; txid: string; unsigned: string } {
  const funded = JSON.parse(wallet('-named', 'fundrawtransaction', `hexstring=${rpc('createrawtransaction', '[]', JSON.stringify([{ [address]: 0.0002 }])).trim()}`, 'options={"fee_rate":2}')) as { hex: string };
  const signed = JSON.parse(wallet('signrawtransactionwithwallet', funded.hex)) as { hex: string };
  return { hex: signed.hex, unsigned: funded.hex, txid: (JSON.parse(rpc('decoderawtransaction', signed.hex)) as { txid: string }).txid };
}

interface SignedTx { hex: string; txid: string }

/** Signs `inputs` of the funding wallet to one new address, 2,000 sats less than they hold. */
function signedSweep(inputs: Array<{ txid: string; vout: number }>, sats: number, prevtxs: unknown[] = []): SignedTx {
  const raw = rpc('createrawtransaction', JSON.stringify(inputs), JSON.stringify([{ [newAddress()]: ((sats - 2_000) / 1e8).toFixed(8) }])).trim();
  const { hex } = JSON.parse(wallet('signrawtransactionwithwallet', raw, JSON.stringify(prevtxs))) as { hex: string };
  return { hex, txid: (JSON.parse(rpc('decoderawtransaction', hex)) as { txid: string }).txid };
}

interface DecodedTx { vin: Array<{ txid: string; vout: number }>; vout: Array<{ value: number; n: number; scriptPubKey: { hex: string } }> }
const decoded = (hex: string) => JSON.parse(rpc('decoderawtransaction', hex)) as DecodedTx;
const outputSats = ({ vout }: DecodedTx) => vout.reduce((sum, o) => sum + Math.round(o.value * 1e8), 0);

/** The transaction that spends every output of `parent`, which nobody needs to have seen. */
function spendingAllOf(parent: SignedTx): SignedTx {
  const tx = decoded(parent.hex);
  const outputs = tx.vout.map((o) => ({ txid: parent.txid, vout: o.n, scriptPubKey: o.scriptPubKey.hex, amount: o.value }));
  return signedSweep(outputs.map(({ txid, vout }) => ({ txid, vout })), outputSats(tx), outputs);
}

/** Another transaction over the very coins of `tx`, which pays a higher fee. */
function rivalOf(tx: SignedTx): SignedTx {
  const { vin, vout } = decoded(tx.hex);
  return signedSweep(vin.map(({ txid, vout: n }) => ({ txid, vout: n })), outputSats({ vin, vout }));
}

describe.each(SERVERS)('esplora answers of $name', ({ url, mempoolApiUrl, own, spentOn }) => {
  /** Resolves once this server has read the block at `height`, its address history included. */
  const synced = (height: number) =>
    waitForElectrsBlock({ electrsUrl: own, height, blockHash: rpc('getblockhash', String(height)).trim(), timeoutMs: e2eTimeoutMs() });
  /** Asks this server for `path` until `done` accepts the answer, and returns what it made of it. */
  async function answered<T, R>(path: string, done: (body: T) => R | undefined, what: string): Promise<R> {
    const deadline = Date.now() + e2eTimeoutMs();
    for (;;) {
      const res = await fetch(`${own}${path}`);
      const text = await res.text();
      const found = res.ok ? done(JSON.parse(text) as T) : undefined;
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`${what}: ${own}${path} still answers ${res.status} ${text.slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const coinAt = (address: string, fits: (u: ElectrsUtxo) => boolean, what: string) =>
    answered<ElectrsUtxo[], ElectrsUtxo>(`/address/${address}/utxo`, (coins) => coins.find(fits), what);
  const leftMempool = (address: string, txid: string) =>
    answered<Array<{ txid: string }>, true>(`/address/${address}/txs/mempool`, (txs) => (txs.some((t) => t.txid === txid) ? undefined : true), `${txid} leaves the mempool`);
  const service = () => new Cat21Service(
    { mempoolApiUrl, cat21ApiUrl: mempoolApiUrl, ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES },
    Network.Regtest,
  );
  const transport = esploraInscribeTransport([url], { history: memoryWalletHistory() });
  /** Holds one coin in a block and one in the mempool; no address of the paying wallet, whose coin selection could spend them. */
  let holder: string;
  let inBlock: string;
  let inMempool: string;

  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
    holder = makeWatchOnlyTestAccount({ seed: randomBytes(32) }).addressAt(0);
    await fundCommonSats(holder, 0.001);
    inBlock = (await coinAt(holder, (u) => u.value === 100_000, 'the confirmed coin')).txid;
    inMempool = wallet('sendtoaddress', holder, '0.0005');
    await coinAt(holder, (u) => u.txid === inMempool, 'the coin in the mempool');
  });

  it('getUtxos lists the coins of an address, in a block and in the mempool', async () => {
    const utxos = await firstValueFrom(service().getUtxos(holder));
    expect(utxos.map((u) => [u.txid, u.value, u.status.confirmed]).sort()).toEqual([[inBlock, 100_000, true], [inMempool, 50_000, false]].sort());
  });

  it('getUtxos of an address that never received anything is an empty list', async () => {
    expect(await firstValueFrom(service().getUtxos(newAddress()))).toEqual([]);
  });

  it('getUtxos of a malformed address is an error', async () => {
    expect(await outcome(firstValueFrom(service().getUtxos(brokenAddress(holder))))).toEqual({ rejected: true });
  });

  it('getTransactionHex gives the hex, in the mempool and in a block', async () => {
    const s = service();
    expect([await firstValueFrom(s.getTransactionHex(inMempool)), await firstValueFrom(s.getTransactionHex(inBlock))])
      .toEqual([rpc('getrawtransaction', inMempool).trim(), (JSON.parse(wallet('gettransaction', inBlock)) as { hex: string }).hex]);
  });

  it('getTransactionHex of an unknown transaction and of a malformed txid is an error', async () => {
    const s = service();
    expect([await outcome(firstValueFrom(s.getTransactionHex(UNKNOWN_TXID))), await outcome(firstValueFrom(s.getTransactionHex('not-a-txid')))])
      .toEqual([{ rejected: true }, { rejected: true }]);
  });

  it('esploraTxStatus of a malformed txid throws', async () => {
    expect(await outcome(esploraTxStatus([url])('not-a-txid'))).toEqual({ rejected: true });
  });

  it('esploraTxStatus tells unknown, mempool and block apart', async () => {
    const status = esploraTxStatus([url]);
    expect(await Promise.all([status(UNKNOWN_TXID), status(inMempool), status(inBlock)])).toEqual(['missing', 'mempool', 'confirmed']);
  });

  it('readOutspend of an unknown transaction never says spent', async () => {
    // electrs answers 200 with spent false, rbitcoin 404; the code reads both as not known to be spent.
    const { status } = await fetch(`${url}/tx/${UNKNOWN_TXID}/outspend/0`);
    expect([200, 404]).toContain(status);
    expect(await outcome(readOutspend(url, `${UNKNOWN_TXID}:0`))).toEqual(status === 200 ? { value: false } : { rejected: true });
  });

  it('readOutspend of an output the transaction does not have says not spent', async () => {
    expect(await outcome(readOutspend(url, `${inBlock}:999`))).toEqual({ value: false });
  });

  it('makeWatchOnlyProbe counts a clean coin, and leaves out one no ord has indexed', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(holder)).toEqual({ funded: true, fundedSats: 100_000, hasCat: false });
  });

  it('makeWatchOnlyProbe of an address that never received anything is unfunded', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(newAddress())).toEqual({ funded: false, fundedSats: 0, hasCat: false });
  });

  it('makeWatchOnlyProbe of a malformed address throws', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await outcome(probe(brokenAddress(holder)))).toEqual({ rejected: true });
  });

  // From here on the tests send transactions and mine.

  it('postTransaction sends, and tells a body that is no transaction', async () => {
    const tx = signedUnsent(newAddress());
    expect([await outcome(firstValueFrom(service().postTransaction(tx.hex))), await outcome(firstValueFrom(service().postTransaction('00')))])
      .toEqual([{ value: tx.txid }, { rejected: true }]);
    await inNode(tx.txid);
  });

  it('a transaction the node refuses is an error on every way to send it', async () => {
    const { unsigned } = signedUnsent(newAddress());
    const ways = [unsigned, '00'].flatMap((body) => [firstValueFrom(service().postTransaction(body)), transport.sendTransaction(body)]);
    expect(await Promise.all(ways.map(outcome))).toEqual(ways.map(() => ({ rejected: true })));
  });

  it('the same transaction sent again, in the mempool and in a block', async () => {
    const tx = signedUnsent(newAddress());
    await transport.sendTransaction(tx.hex);
    const again = await transport.sendTransaction(tx.hex).then((txid) => `sent ${txid}`, (e: Error) => e.message);
    const posted = await outcome(firstValueFrom(service().postTransaction(tx.hex)));
    const tested = await transport.testPackage([tx.hex]).then((r) => JSON.stringify(r), (e: Error) => e.message);
    await inNode(tx.txid);
    await synced(mineBlocks(1));
    const inABlock = await transport.sendTransaction(tx.hex).then((txid) => `sent ${txid}`, (e: Error) => e.message);
    const postedInABlock = await outcome(firstValueFrom(service().postTransaction(tx.hex)));
    expect({ again, posted, tested, inABlock, postedInABlock }).toEqual({
      again: `sent ${tx.txid}`,
      posted: { value: tx.txid },
      tested: expect.stringContaining('txn-already-in-mempool'),
      inABlock: expect.stringContaining('already'),
      postedInABlock: { rejected: true },
    });
  });

  it('esploraHistoryNode reads the height of the block a transaction is in', async () => {
    const node = esploraHistoryNode([url]);
    const { blockhash } = JSON.parse(wallet('gettransaction', inBlock)) as { blockhash: string };
    const { height } = JSON.parse(rpc('getblockheader', blockhash)) as { height: number };
    const waiting = wallet('sendtoaddress', newAddress(), '0.0003');
    await answered<{ txid: string }, true>(`/tx/${waiting}`, (tx) => tx.txid === waiting || undefined, `${waiting} reaches the mempool`);
    expect(await Promise.all([node.blockHeightOf(inBlock), node.blockHeightOf(waiting)])).toEqual([height, null]);
    await expect(node.blockHeightOf(UNKNOWN_TXID)).rejects.toThrow('HTTP 404');
    await expect(node.blockHeightOf('nonsense')).rejects.toThrow('unavailable');
  });

  it('esploraHistoryNode reads an unspent coin, the hex and the tip', async () => {
    const node = esploraHistoryNode([url]);
    const before = Number(rpc('getblockcount'));
    const read = [await node.tipHeight(), await node.spenderOf(`${inBlock}:${(await coinAt(holder, (u) => u.txid === inBlock, 'the confirmed coin')).vout}`), await node.txHex(inBlock)];
    await synced(mineBlocks(1));
    expect([...read, await node.tipHeight()]).toEqual([before, { by: null }, (JSON.parse(wallet('gettransaction', inBlock)) as { hex: string }).hex, before + 1]);
  });

  it('esploraHistoryNode of an unknown and of a malformed transaction', async () => {
    const node = esploraHistoryNode([url]);
    const { status } = await fetch(`${url}/tx/${UNKNOWN_TXID}/outspend/0`);
    expect({
      spender: await outcome(node.spenderOf(`${UNKNOWN_TXID}:0`)), hex: await outcome(node.txHex(UNKNOWN_TXID)),
      badSpender: await outcome(node.spenderOf('not-a-txid:0')), badHex: await outcome(node.txHex('not-a-txid')),
    }).toEqual({
      spender: status === 200 ? { value: { by: null } } : { rejected: true }, hex: { rejected: true },
      badSpender: { rejected: true }, badHex: { rejected: true },
    });
  });

  it('a replaced transaction: unknown itself, its coin names the one that took its place, in the mempool and in a block', async () => {
    const node = esploraHistoryNode([url]);
    const { txid, hex } = signedUnsent(newAddress());
    await transport.sendTransaction(hex);
    await inNode(txid);
    const entry = { v: 2 as const, kind: 'cat-mint' as const, createdAt: 1, recipients: [], payer: null, tx: { txid, hex }, status: 'pending' as const };
    const finding = async () => (await checkHistoryEntry(entry, node)).finding;
    const waiting = await finding();
    // The same coins at a higher fee: every coin of the first one is spent by the second.
    const { vin } = JSON.parse(rpc('decoderawtransaction', hex)) as { vin: Array<{ txid: string; vout: number }> };
    const by = (JSON.parse(wallet('-named', 'bumpfee', `txid=${txid}`, 'options={"fee_rate":20}')) as { txid: string }).txid;
    const coin = `${vin[0].txid}:${vin[0].vout}`;
    const readUntil = async (done: (s: Awaited<ReturnType<typeof node.spenderOf>>) => boolean) => {
      const deadline = Date.now() + e2eTimeoutMs();
      for (;;) {
        const spender = await node.spenderOf(coin);
        if (done(spender)) return spender;
        if (Date.now() > deadline) throw new Error(`the spender of ${coin} stays ${JSON.stringify(spender)}`);
        await new Promise((r) => setTimeout(r, 300));
      }
    };
    const inPool = await readUntil((s) => s.by === by);
    const replaced = await finding();
    const height = mineBlocks(1);
    await synced(height);
    const mined = await readUntil((s) => s.by === by && s.height !== null);
    expect({ waiting, inPool, replaced, mined, gone: await finding() }).toEqual({
      waiting: 'waiting', inPool: { by, height: null }, replaced: 'replaced-unconfirmed', mined: { by, height }, gone: 'replaced-confirmed',
    });
  });

  it('a transaction the node never saw is missing, and is waiting once it is sent again', async () => {
    const node = esploraHistoryNode([url]);
    const { txid, hex } = signedUnsent(newAddress());
    const entry = { v: 2 as const, kind: 'cat-mint' as const, createdAt: 1, recipients: [], payer: null, tx: { txid, hex }, status: 'pending' as const };
    const before = (await checkHistoryEntry(entry, node)).finding;
    await node.sendTransaction(hex);
    await inNode(txid);
    expect([before, (await checkHistoryEntry(entry, node)).finding]).toEqual(['missing', 'waiting']);
  });

  it('a transaction of a block the index does not show yet is never missing, its outputs unspent or spent', async () => {
    const node = esploraHistoryNode([url]);
    // What the index says between the block leaving the node's mempool and its own reading of the block.
    const behind = { ...node, txStatus: async () => 'missing' as const, spenderOf: async () => ({ by: null }) };
    const address = newAddress();
    const { txid, hex } = signedUnsent(address);
    const entry = { v: 2 as const, kind: 'cat-mint' as const, createdAt: 1, recipients: [], payer: null, tx: { txid, hex }, status: 'pending' as const };
    const seen = async () => {
      const { entry: kept, finding } = await checkHistoryEntry(entry, behind);
      return [await node.refusalOf(hex), finding, kept];
    };
    const unsent = await seen();
    await node.sendTransaction(hex);
    await inNode(txid);
    await synced(mineBlocks(1));
    const inABlock = await seen();
    // Every output goes on, so none of them says any more that the transaction exists.
    await inNode(await node.sendTransaction(spendingAllOf({ hex, txid }).hex));
    await synced(mineBlocks(1));
    expect({ unsent, inABlock, spentOn: await seen(), malformed: await outcome(node.refusalOf('00')) }).toEqual({
      unsent: [null, 'missing', { ...entry, status: 'missing' }],
      inABlock: ['txn-already-known', 'unavailable', entry],
      spentOn: [spentOn.tested, 'unavailable', entry],
      malformed: { rejected: true },
    });
  });

  /** What each way to send makes of a pair signed earlier, and what reached the node on the way. */
  async function sendAgain(commit: SignedTx, reveal: SignedTx) {
    const send = [transport.sendTransaction, (hex: string) => firstValueFrom(service().postTransaction(hex))];
    const refusals = await Promise.all(send.map((way) => way(commit.hex).then((txid) => `sent ${txid}`, (e: Error) => e.message)));
    const mints: unknown[] = [];
    for (const way of send) {
      mints.push(await sendUnlessOut(commit.hex, 'mint', { send: way, txStatus: transport.txStatus }).catch((e: Error) => e.name));
    }
    const carried: string[] = [];
    const counting = {
      ...transport, history: memoryWalletHistory(),
      submitPackage: async (hexes: readonly string[]) => { carried.push(...hexes); return transport.submitPackage(hexes); },
      sendTransaction: async (hex: string) => { carried.push(hex); return transport.sendTransaction(hex); },
    };
    const pair: SignedCommitAndReveal = {
      commitHex: commit.hex, revealHex: reveal.hex, commitTxId: commit.txid, revealTxId: reveal.txid, commitAddress: holder,
      ephemeral: { privKey: new Uint8Array(32), pubkeyXonly: new Uint8Array(32) }, inscriptionCount: 1, recipients: [holder], payer: holder, walletType: KnownOrdinalWalletType.xverse,
    };
    const inscribe = await broadcastCommitAndReveal(counting, pair).then(() => 'both out', (e: Error & { code?: string }) => e.code ?? e.message);
    return { refusals, mints, inscribe, carried };
  }
  const waitingInNode = () => (JSON.parse(rpc('getrawmempool')) as string[]).sort();

  it('a transaction of a block whose outputs are all spent counts as sent, and nothing goes out a second time', async () => {
    const commit: SignedTx = signedUnsent(newAddress());
    const reveal = spendingAllOf(commit);
    for (const tx of [commit, reveal, spendingAllOf(reveal)]) await inNode(await transport.sendTransaction(tx.hex));
    await synced(mineBlocks(1));
    const before = waitingInNode();
    const { refusals, ...told } = await sendAgain(commit, reveal);
    expect(refusals).toEqual([expect.stringContaining(spentOn.sent), expect.stringContaining(spentOn.sent)]);
    expect({ ...told, status: await transport.txStatus(commit.txid), waiting: waitingInNode() })
      .toEqual({ mints: [commit.txid, commit.txid], inscribe: 'both out', carried: [], status: 'confirmed', waiting: before });
  });

  it('a transaction whose coins another one spent in a block never counts as sent', async () => {
    const node = esploraHistoryNode([url]);
    const commit: SignedTx = signedUnsent(newAddress());
    const reveal = spendingAllOf(commit);
    await inNode(await transport.sendTransaction(rivalOf(commit).hex));
    await synced(mineBlocks(1));
    const entry = { v: 2 as const, kind: 'cat-mint' as const, createdAt: 1, recipients: [], payer: null, tx: { txid: commit.txid, hex: commit.hex }, status: 'pending' as const };
    const before = waitingInNode();
    const { refusals, ...told } = await sendAgain(commit, reveal);
    // The same words from both servers: neither knows the transaction.
    expect(refusals).toEqual([expect.stringContaining('bad-txns-inputs-missingorspent'), expect.stringContaining('bad-txns-inputs-missingorspent')]);
    expect({
      ...told, tested: await node.refusalOf(commit.hex), finding: (await checkHistoryEntry(entry, node)).finding,
      status: await transport.txStatus(commit.txid), waiting: waitingInNode(),
    }).toEqual({
      mints: ['CoinSpentUnsureError', 'CoinSpentUnsureError'], inscribe: 'commit-outcome-unknown', carried: [],
      tested: 'missing-inputs', finding: 'replaced-confirmed', status: 'missing', waiting: before,
    });
  });

  it('a package with an entry that is no transaction is refused by the check and by the send', async () => {
    const tx = signedUnsent(newAddress());
    const sent = await transport.submitPackage([tx.hex, '00']);
    expect({ tested: await outcome(transport.testPackage([tx.hex, '00'])), sent: sent.map((o) => o.kind) }).toEqual({ tested: { rejected: true }, sent: ['failed'] });
  });

  it('pendingMints$ shows a mint in the mempool, and none once it is in a block', async () => {
    const recipient = newAddress();
    const raw = rpc('createrawtransaction', '[]', JSON.stringify([{ [recipient]: 0.00000546 }]), '21').trim();
    const funded = JSON.parse(wallet('-named', 'fundrawtransaction', `hexstring=${raw}`, 'options={"fee_rate":2,"changePosition":1}')) as { hex: string };
    const signed = JSON.parse(wallet('signrawtransactionwithwallet', funded.hex)) as { hex: string };
    const mint = rpc('sendrawtransaction', signed.hex).trim();
    await coinAt(recipient, (u) => u.txid === mint, 'the mint in the mempool');
    const waiting = await firstValueFrom(service().pendingMints$([recipient]));
    await synced(mineBlocks(1));
    await leftMempool(recipient, mint);
    expect([{ ...waiting, mints: waiting.mints.map((m) => [m.txid, m.recipientAddress]) }, await firstValueFrom(service().pendingMints$([recipient]))])
      .toEqual([{ mints: [[mint, recipient]], complete: true }, { mints: [], complete: true }]);
  });

  it('pendingMints$ says that an address the server refuses was not read', async () => {
    expect(await firstValueFrom(service().pendingMints$([holder, brokenAddress(holder)]))).toEqual({ mints: [], complete: false });
  });

  it('makeWatchOnlyProbe sees the cat, and leaves its coin out of the funds', async () => {
    const owner = newAddress();
    await seedListedCat({ ordinalsAddress: owner, valueSats: 9_000 });
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(owner)).toEqual({ funded: false, fundedSats: 0, hasCat: true });
  });
});
