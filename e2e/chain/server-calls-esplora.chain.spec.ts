/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, both ords, transactions made on regtest
 * Faked:  the ordpool backend in front of electrs in the second run: the stub opens the routes that backend opens
 * Proves: what each esplora answer (known, unknown, malformed; mempool and block) becomes in the SDK function that asks
 */
import { randomBytes } from 'node:crypto';

import { beforeAll, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Cat21Service } from '../../src/cat21-mint/cat21.service';
import { readOutspend } from '../../src/cat21-ord/inspect-cat-utxo';
import { checkHistoryEntry } from '../../src/history/check-history-entry';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';
import { e2eTimeoutMs } from '../e2e-timeout';
import {
  electrsUrl, mempoolApiUrl, ordStockUrl, ordUrl,
  fundCommonSats, makeWatchOnlyTestAccount, mineBlocks, rpc, seedListedCat, waitForElectrsSync, waitForLeftMempool, waitForOrdReady, waitForOrdStockReady, waitForUtxoMatching,
} from '../regtest/regtest-helpers';

/** A server that answers the esplora paths. Status and shape are the contract, an error text never is. */
interface EsploraServer {
  name: string;
  /** The esplora root. */
  url: string;
  /** The same server under `/api`, as production serves it. */
  mempoolApiUrl: string;
}

const SERVERS: EsploraServer[] = [
  { name: 'electrs', url: electrsUrl(), mempoolApiUrl: mempoolApiUrl() },
  { name: 'electrs behind the routes ordpool.space opens', url: `${mempoolApiUrl()}/api`, mempoolApiUrl: mempoolApiUrl() },
];

const UNKNOWN_TXID = '11'.repeat(32);
const wallet = (...args: string[]) => rpc('-rpcwallet=ordpool-e2e', ...args).trim();
const newAddress = () => wallet('getnewaddress', '', 'bech32m');
/** The last character changed: right network, wrong checksum. */
const brokenAddress = (address: string) => address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q');
/** The value, or `rejected` with whether the error says anything. */
const outcome = <T>(p: Promise<T>) => p.then((value) => ({ value }), (e: Error) => ({ rejected: e.message.length > 0 }));

/** A signed transaction of the funding wallet that nobody has seen. */
function signedUnsent(address: string): { hex: string; txid: string; unsigned: string } {
  const funded = JSON.parse(wallet('-named', 'fundrawtransaction', `hexstring=${rpc('createrawtransaction', '[]', JSON.stringify([{ [address]: 0.0002 }])).trim()}`, 'options={"fee_rate":2}')) as { hex: string };
  const signed = JSON.parse(wallet('signrawtransactionwithwallet', funded.hex)) as { hex: string };
  return { hex: signed.hex, unsigned: funded.hex, txid: (JSON.parse(rpc('decoderawtransaction', signed.hex)) as { txid: string }).txid };
}

describe.each(SERVERS)('esplora answers of $name', ({ url, mempoolApiUrl }) => {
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
    inBlock = (await waitForUtxoMatching(holder, (u) => u.value === 100_000, 'the confirmed coin')).txid;
    inMempool = wallet('sendtoaddress', holder, '0.0005');
    await waitForUtxoMatching(holder, (u) => u.txid === inMempool, 'the coin in the mempool');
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
    await waitForElectrsSync(mineBlocks(1));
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

  it('esploraHistoryNode reads an unspent coin, the hex and the tip', async () => {
    const node = esploraHistoryNode([url]);
    const before = Number(rpc('getblockcount'));
    const read = [await node.tipHeight(), await node.spenderOf(`${inBlock}:${(await waitForUtxoMatching(holder, (u) => u.txid === inBlock, 'the confirmed coin')).vout}`), await node.txHex(inBlock)];
    await waitForElectrsSync(mineBlocks(1));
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
    await waitForElectrsSync(height);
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
    await waitForElectrsSync(mineBlocks(1));
    const inABlock = await seen();
    // Every output goes on, so none of them says any more that the transaction exists.
    const { vout } = JSON.parse(rpc('decoderawtransaction', hex)) as { vout: Array<{ value: number; n: number }> };
    const sats = vout.reduce((sum, o) => sum + Math.round(o.value * 1e8), 0) - 2_000;
    const next = rpc('createrawtransaction', JSON.stringify(vout.map(({ n }) => ({ txid, vout: n }))), JSON.stringify([{ [newAddress()]: (sats / 1e8).toFixed(8) }])).trim();
    await node.sendTransaction((JSON.parse(wallet('signrawtransactionwithwallet', next)) as { hex: string }).hex);
    await waitForElectrsSync(mineBlocks(1));
    expect({ unsent, inABlock, spentOn: await seen(), malformed: await outcome(node.refusalOf('00')) }).toEqual({
      unsent: [null, 'missing', { ...entry, status: 'missing' }],
      inABlock: ['txn-already-known', 'unavailable', entry],
      spentOn: [expect.stringMatching(/missing-inputs|missingorspent/), 'unavailable', entry],
      malformed: { rejected: true },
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
    await waitForUtxoMatching(recipient, (u) => u.txid === mint, 'the mint in the mempool');
    const waiting = await firstValueFrom(service().pendingMints$([recipient]));
    await waitForElectrsSync(mineBlocks(1));
    await waitForLeftMempool(recipient, mint);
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
