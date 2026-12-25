/**
 * @test-kind chain
 * Real:   bitcoind 30, the chosen Esplora server, stock ord, cat21-ord, assets made on regtest
 * Faked:  nothing
 * Proves: what each ord and cat21-ord answer (known, unknown, not indexed yet, malformed) becomes in the SDK function that asks
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import * as btc from '@scure/btc-signer';

import { parseCatId, type CatId } from '../../src/cat21-core/cat-id';
import { lookupRuneEtching } from '../../src/cat21-mint/rune-etching';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { lookupCatNumber, lookupCatRecord } from '../../src/cat21-ord/cat-number';
import { cat21OrdFetchReader, getCatsAtOutput } from '../../src/cat21-ord/cats-at-output';
import { inspectCatUtxoViaOrd } from '../../src/cat21-ord/inspect-cat-utxo';
import { batchParentFromInscriptionId } from '../../src/inscribe/parent-resolve';
import { findRareSatsInOutputs } from '../../src/inscribe/sat-picker';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { addressHoldsCat, catsAtAddress } from '../../src/wallet/xpub/cats-at-address';
import { classifyOutpoint } from '../../src/wallet/xpub/classify-outpoint';
import {
  esploraUrl, mempoolApiUrl, ordStockUrl, ordUrl,
  makeWatchOnlyTestAccount, mineBlocks, postTx, rpc, seedInscribedCoin, seedListedCat, seedRuneCoin, seedUnindexedCoin,
  waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from '../regtest/regtest-helpers';

const UNKNOWN_TXID = '11'.repeat(32);
const UNKNOWN = `${UNKNOWN_TXID}:0`;
const newAddress = () => rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();
const outcome = <T>(p: Promise<T>) => p.then((value) => ({ value }), (e: Error & { code?: string }) => ({ rejected: e.code ?? 'error' }));
const urls = { ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES };

/** A Taproot wallet of its own, whose coins this file spends. */
const account = makeWatchOnlyTestAccount({ seed: new Uint8Array(32).fill(0x51) });
const mine = account.p2trAt(0);
/** Moves the whole coin to `to`, less a fee of 1,000 sats. */
const spend = async (from: { txid: string; vout: number; value: number }, to: string) => {
  const tx = new btc.Transaction();
  tx.addInput({ txid: from.txid, index: from.vout, witnessUtxo: { script: mine.script, amount: BigInt(from.value) }, tapInternalKey: mine.tapInternalKey });
  tx.addOutputAddress(to, BigInt(from.value - 1_000), toScureNetwork(Network.Regtest));
  const signed = btc.Transaction.fromPSBT(Buffer.from(account.signExportedPsbt(Buffer.from(tx.toPSBT()).toString('base64')), 'base64'));
  signed.finalize();
  return { txid: await postTx(signed.hex), vout: 0, value: from.value - 1_000 };
};
/** Mines one block and waits until every index has it. */
const mineAndSync = async () => {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdStockSync(tip);
  await waitForOrdSync(tip);
};

beforeAll(async () => {
  await waitForOrdReady();
  await waitForOrdStockReady();
});

describe('cat21-ord', () => {
  it('answers exactly `Accept: application/json` and refuses any other, as in production', async () => {
    const status = (accept: string) => fetch(`${ordUrl()}/blockheight`, { headers: { Accept: accept } }).then((r) => r.status);
    expect([await status('application/json'), await status('application/json, text/plain, */*'), await status('text/html'), await status('*/*')])
      .toEqual([200, 406, 406, 406]);
  });

  it('catsAtAddress of an address that never received anything is empty, and a malformed address throws', async () => {
    const address = newAddress();
    expect([
      await outcome(catsAtAddress(address, { cat21OrdApiUrl: ordUrl() })),
      await outcome(addressHoldsCat(address, { cat21OrdApiUrl: ordUrl() })),
      await outcome(catsAtAddress('not-an-address', { cat21OrdApiUrl: ordUrl() })),
    ]).toEqual([{ value: [] }, { value: false }, { rejected: 'error' }]);
  });

  it('getCatsAtOutput answers null once a block has spent the output', async () => {
    const coin = await seedInscribedCoin({ address: account.addressAt(0), valueSats: 20_000 });
    await waitForOrdSync(Number(rpc('getblockcount')));
    const read = () => getCatsAtOutput(cat21OrdFetchReader(ordUrl()), coin.txid, coin.vout);
    const before = await read();
    await spend(coin, account.addressAt(0));
    await mineAndSync();
    expect([before, await read()]).toEqual([[], null]);
  });

  it('lookupCatRecord places a known cat, and an unknown cat is null', async () => {
    const cat = await seedListedCat({ ordinalsAddress: newAddress(), valueSats: 9_000 });
    const id = parseCatId(cat.txid);
    const unknown = parseCatId(UNKNOWN_TXID);
    expect([await lookupCatRecord(ordUrl(), id), await lookupCatNumber(ordUrl(), id), await lookupCatRecord(ordUrl(), unknown), await lookupCatNumber(ordUrl(), unknown), await lookupCatRecord(ordUrl(), 'not-a-cat' as CatId)])
      .toEqual([{ number: cat.catNumber, satpoint: cat.satpoint, sat: cat.sat }, cat.catNumber, null, null, null]);
  });
});

describe('an output the ords do not know', () => {
  /** Everything in the SDK that reads the content of an output. */
  const readAll = async (outpoint: string) => {
    const [txid, vout] = [outpoint.split(':')[0], Number(outpoint.split(':')[1])];
    const scanner = new UtxoContentScanner({ ...urls, mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: mempoolApiUrl() });
    const [sat] = await findRareSatsInOutputs([{ txid, vout }], { ordBaseUrl: ordStockUrl(), scan: scanner });
    return {
      classify: await classifyOutpoint(outpoint, urls).then((c) => ({ clean: c.clean, indexed: c.indexed }), () => 'throws'),
      scanner: await scanner.classify(outpoint).then((c) => c, () => 'throws'),
      cats: await outcome(getCatsAtOutput(cat21OrdFetchReader(ordUrl()), txid, vout)),
      sat: { status: sat.status, lines: sat.contentLines.map((l) => l.text) },
    };
  };

  it('an unknown output is never clean, and the sat picker does not call it scanned', async () => {
    expect(await readAll(UNKNOWN)).toEqual({ classify: 'throws', scanner: 'throws', cats: { value: null }, sat: { status: 'unknown', lines: [] } });
  });

  it('an output in the mempool is never clean, and the sat picker does not call it scanned', async () => {
    const coin = await seedUnindexedCoin({ address: newAddress(), valueSats: 20_000 });
    const read = await readAll(`${coin.txid}:${coin.vout}`);
    await waitForEsploraSync(mineBlocks(1));
    expect(read).toEqual({ classify: { clean: false, indexed: false }, scanner: 'throws', cats: { rejected: 'error' }, sat: { status: 'unknown', lines: [] } });
  });

  it('an output in the mempool: both ords name its value already', async () => {
    const coin = await seedUnindexedCoin({ address: newAddress(), valueSats: 20_000 });
    const outpoint = `${coin.txid}:${coin.vout}`;
    const valueAt = async (url: string) => {
      const { value, indexed } = (await (await fetch(`${url}/output/${outpoint}`, { headers: { Accept: 'application/json' } })).json()) as { value?: unknown; indexed?: unknown };
      return { value, indexed };
    };
    const read = { ord: await valueAt(ordStockUrl()), cat21Ord: await valueAt(ordUrl()), sdk: (await classifyOutpoint(outpoint, urls)).valueSats };
    await waitForEsploraSync(mineBlocks(1));
    expect(read).toEqual({ ord: { value: 20_000, indexed: false }, cat21Ord: { value: 20_000, indexed: false }, sdk: 20_000 });
  });

  it('a malformed outpoint throws, and is unknown to the sat picker', async () => {
    expect(await readAll('nope:0')).toEqual({ classify: 'throws', scanner: 'throws', cats: { rejected: 'error' }, sat: { status: 'unknown', lines: [] } });
  });
});

describe('lookupRuneEtching against stock ord', () => {
  it('an etched rune has its transaction, an unknown name is unknown, a text that is no name is unavailable', async () => {
    const rune = await seedRuneCoin({ address: newAddress() });
    const ask = (name: string) => lookupRuneEtching(name, { ordBaseUrl: ordStockUrl() });
    expect([await ask(rune.runeName), await ask('ZZZZZZZZZZZZZZZZ'), await ask('not a rune')])
      .toEqual([{ kind: 'etched', txid: rune.etchingTxid }, { kind: 'unknown' }, { kind: 'unavailable' }]);
  });
});

describe('batchParentFromInscriptionId against stock ord', () => {
  const resolve = (id: string) => batchParentFromInscriptionId(id, { ordBaseUrl: ordStockUrl(), ordinalsPublicKey: mine.tapInternalKey, network: Network.Regtest });

  it('an unknown parent is parent-not-found', async () => {
    expect(await outcome(resolve(`${UNKNOWN_TXID}i0`))).toEqual({ rejected: 'parent-not-found' });
  });

  it('names the coin the parent sits on, follows it, and refuses it once it belongs to someone else', async () => {
    const coin = await seedInscribedCoin({ address: account.addressAt(0), valueSats: 20_000 });
    const parent = await resolve(coin.inscriptionId);
    expect({ ...parent, utxo: { ...parent.utxo, scriptPubKey: Buffer.from(parent.utxo.scriptPubKey), tapInternalKey: Buffer.from(parent.utxo.tapInternalKey) } }).toEqual({
      id: coin.inscriptionId,
      returnAddress: account.addressAt(0),
      utxo: { txid: coin.txid, vout: coin.vout, value: 20_000, scriptPubKey: Buffer.from(mine.script), tapInternalKey: Buffer.from(mine.tapInternalKey) },
    });

    // On the coin, `inspectCatUtxoViaOrd` names the inscription and where it sits.
    const seen = await inspectCatUtxoViaOrd(`${coin.txid}:${coin.vout}`, { ...urls, esploraApiUrl: esploraUrl() });
    expect(seen.assets.map((a) => [a.kind, a.kind === 'inscription' ? a.inscriptionId : '', a.satpoint, a.sat])).toEqual([['inscription', coin.inscriptionId, coin.satpoint, coin.sat]]);

    const mine2 = await spend(coin, account.addressAt(0));
    // ord reads blocks only, so it still names the coin the mempool has spent.
    const whileMoving = await resolve(coin.inscriptionId);
    await mineAndSync();
    const moved = await resolve(coin.inscriptionId);
    await spend(mine2, newAddress());
    await mineAndSync();
    expect([whileMoving.utxo.txid, [moved.utxo.txid, moved.utxo.value], await outcome(resolve(coin.inscriptionId))])
      .toEqual([coin.txid, [mine2.txid, 19_000], { rejected: 'parent-not-owned' }]);
  });
});
