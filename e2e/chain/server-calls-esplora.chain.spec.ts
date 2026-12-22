/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, both ords, transactions made on regtest
 * Faked:  nothing
 * Proves: what each esplora answer (known, unknown, malformed; mempool and block) becomes in the SDK function that asks
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Cat21Service } from '../../src/cat21-mint/cat21.service';
import { readOutspend } from '../../src/cat21-ord/inspect-cat-utxo';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryInscribeHistory } from '../../src/testing/inscribe-transport';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';
import {
  ELECTRS_URL, MEMPOOL_API_URL, ORD_STOCK_URL, ORD_URL,
  fundCommonSats, mineBlocks, rpc, seedListedCat, waitForElectrsSync, waitForOrdReady, waitForOrdStockReady, waitForUtxoMatching,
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
  { name: 'electrs', url: ELECTRS_URL, mempoolApiUrl: MEMPOOL_API_URL },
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
    { mempoolApiUrl, cat21ApiUrl: mempoolApiUrl, ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES },
    Network.Regtest,
  );
  const transport = esploraInscribeTransport([url], { history: memoryInscribeHistory() });
  /** Holds one coin in a block and one in the mempool. */
  let holder: string;
  let inBlock: string;
  let inMempool: string;

  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
    holder = newAddress();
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
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(holder)).toEqual({ funded: true, fundedSats: 100_000, hasCat: false });
  });

  it('makeWatchOnlyProbe of an address that never received anything is unfunded', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(newAddress())).toEqual({ funded: false, fundedSats: 0, hasCat: false });
  });

  it('makeWatchOnlyProbe of a malformed address throws', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES });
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
    expect([{ ...waiting, mints: waiting.mints.map((m) => [m.txid, m.recipientAddress]) }, await firstValueFrom(service().pendingMints$([recipient]))])
      .toEqual([{ mints: [[mint, recipient]], complete: true }, { mints: [], complete: true }]);
  });

  it('pendingMints$ says that an address the server refuses was not read', async () => {
    expect(await firstValueFrom(service().pendingMints$([holder, brokenAddress(holder)]))).toEqual({ mints: [], complete: false });
  });

  it('makeWatchOnlyProbe sees the cat, and leaves its coin out of the funds', async () => {
    const owner = newAddress();
    await seedListedCat({ ordinalsAddress: owner, valueSats: 9_000 });
    const probe = makeWatchOnlyProbe({ esploraApiUrl: url, ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES });
    expect(await probe(owner)).toEqual({ funded: false, fundedSats: 0, hasCat: true });
  });
});
