/**
 * @test-kind chain
 * Real:   classifyReplacedInput and classifyOutpoint, bitcoind 30, the chosen Esplora server, stock ord, cat21-ord, coins, an
 *         inscription and a cat made on regtest
 * Faked:  the wallet, a throwaway key that signs both payments
 * Proves: the input of a pending payment is checked for assets although that payment spends it, and the payment is replaced
 *         at a higher fee; a coin another transaction spends, a coin nothing spends, a coin spent in a block and a coin
 *         that is itself unconfirmed are refused
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { classifyOutpoint, classifyReplacedInput, contentScanVerdictOf, NotReplacedInputError } from '../../src/wallet/xpub/classify-outpoint';
import {
  esploraUrl, fundCommonSats, getUtxos, makeWatchOnlyTestAccount, mineBlocks, ordStockUrl, ordUrl, postTx, rpc, seedCatCoin,
  seedInscribedCoin, waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from '../regtest/regtest-helpers';

const scan = { ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES };
const account = makeWatchOnlyTestAccount();
const mine = account.p2trAt(0);
const address = account.addressAt(0);
type Coin = { txid: string; vout: number; value: number };
const at = (coin: Coin) => `${coin.txid}:${coin.vout}`;
const inNode = (txid: string) => (JSON.parse(rpc('getrawmempool')) as string[]).includes(txid);

/** Pays the whole coin, less the fee, to `to` and sends it; the txid. */
async function pay(coin: Coin, feeSats: number, to = rpc('-rpcwallet=ordpool-e2e', 'getnewaddress')): Promise<string> {
  const tx = new btc.Transaction();
  tx.addInput({ txid: coin.txid, index: coin.vout, sequence: 0xfffffffd, witnessUtxo: { script: mine.script, amount: BigInt(coin.value) }, tapInternalKey: mine.tapInternalKey });
  tx.addOutputAddress(to, BigInt(coin.value - feeSats), toScureNetwork(Network.Regtest));
  const signed = btc.Transaction.fromPSBT(Buffer.from(account.signExportedPsbt(Buffer.from(tx.toPSBT()).toString('base64')), 'base64'));
  signed.finalize();
  return postTx(signed.hex);
}
const outcome = <T>(p: Promise<T>) => p.catch((e: Error) => e.message);
const plain = (coin: Coin) => outcome(classifyOutpoint(at(coin), scan).then(contentScanVerdictOf));
const replaced = (coin: Coin, replacedTxid: string) => outcome(classifyReplacedInput(at(coin), { ...scan, esploraApiUrl: esploraUrl(), replacedTxid }));
const sync = async (tip: number) => {
  await waitForEsploraSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
};

beforeAll(async () => {
  await waitForOrdReady();
  await waitForOrdStockReady();
});

describe('the input of a payment that is replaced', () => {
  it('is clean for that payment only, and the replacement takes its place in the mempool', async () => {
    await fundCommonSats(address, 0.001);
    const [coin] = await getUtxos(address);
    await sync(Number(rpc('getblockcount')));
    const other = '11'.repeat(32);
    expect([await plain(coin), await replaced(coin, other)])
      .toEqual([{ verdict: 'clean' }, `${at(coin)} is no input of the pending ${other}: nothing spends it`]);

    const first = await pay(coin, 1_000);
    expect(await plain(coin)).toContain(`${at(coin)} is already spent`);
    expect(await replaced(coin, first)).toEqual({ verdict: 'clean' });
    expect(await replaced(coin, other)).toBe(`${at(coin)} is no input of the pending ${other}: ${first} spends it`);

    const second = await pay(coin, 5_000);
    expect([inNode(first), inNode(second)]).toEqual([false, true]);
    // Now it is the replacement that spends the coin.
    expect(await replaced(coin, first)).toBe(`${at(coin)} is no input of the pending ${first}: ${second} spends it`);
    expect(await replaced(coin, second)).toEqual({ verdict: 'clean' });

    const height = mineBlocks(1);
    await sync(height);
    const err = await classifyReplacedInput(at(coin), { ...scan, esploraApiUrl: esploraUrl(), replacedTxid: second }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotReplacedInputError);
    expect(err).toMatchObject({ outpoint: at(coin), replacedTxid: second, spentBy: second, height });
  });

  it('that carries an inscription is still named with it', async () => {
    const coin = await seedInscribedCoin({ address, valueSats: 20_000 });
    const pending = await pay({ txid: coin.txid, vout: coin.vout, value: 20_000 }, 1_000);
    expect(await replaced({ txid: coin.txid, vout: coin.vout, value: 20_000 }, pending))
      .toMatchObject({ verdict: 'has-assets', assets: { inscriptionIds: [coin.inscriptionId], incomplete: false } });
    await sync(mineBlocks(1));
  });

  it('that carries a cat is still named with it and its number', async () => {
    const coin = await seedCatCoin({ ordinalsAddress: address, valueSats: 20_000 });
    const pending = await pay(coin, 1_000);
    expect(await replaced(coin, pending)).toMatchObject({
      verdict: 'has-assets',
      assets: { catIds: [coin.txid], cats: [{ catId: coin.txid, number: coin.cat.catNumber }], inscriptionIds: [], incomplete: false },
    });
    await sync(mineBlocks(1));
  });

  it('that is unconfirmed itself is refused, no ord has read it', async () => {
    await fundCommonSats(address, 0.0002);
    const coin = (await getUtxos(address)).find((u) => u.value === 20_000);
    if (!coin) throw new Error(`no 20,000 sat coin at ${address}`);
    const parent = await pay(coin, 1_000, address);
    const change = { txid: parent, vout: 0, value: 19_000 };
    const pending = await pay(change, 1_000);
    expect(await replaced(change, pending)).toBe(`content of ${at(change)} is unknown: ord has not indexed ${at(change)} yet, so its content is unknown`);
    await sync(mineBlocks(1));
  });
});
