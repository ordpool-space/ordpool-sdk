/**
 * @test-kind chain
 * Real:   makeWatchOnlyProbe, scanWatchOnly, selectFunding, classifyOutpoint, UtxoContentScanner, electrs, ord, cat21-ord
 * Faked:  nothing
 * Proves: a wallet with 100 coins gets an answer for every one of them, from the watch-only search, the coin
 *         selection and the scanner alike: the same answers as when each coin is asked about on its own
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { HDKey } from '@scure/bip32';
import { randomBytes } from '@noble/hashes/utils';

import { Network } from '../../src/network';
import type { ContentScanPort } from '../../src/cat21-core/ports';
import { selectFunding } from '../../src/cat21-core/select-funding';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { classifyOutpoint } from '../../src/wallet/xpub/classify-outpoint';
import { deriveWatchOnlyAddresses } from '../../src/wallet/xpub/derive-watch-only';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';
import { scanWatchOnly } from '../../src/wallet/xpub/scan-watch-only';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { ElectrsUtxo, ELECTRS_URL, getUtxos, mineIndexed, ORD_STOCK_URL, ORD_URL, rpc } from './regtest-helpers';

const urls = { ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES };
const COIN_SATS = 10_000;

describe('a wallet with 100 coins', () => {
  const scan = {
    extendedPublicKey: HDKey.fromMasterSeed(randomBytes(32), { private: 0x04358394, public: 0x043587cf }).derive("m/86'/1'/0'").publicExtendedKey,
    network: Network.Regtest, scriptType: 'p2tr' as const,
  };
  const addresses = deriveWatchOnlyAddresses({ ...scan, count: 20 }).map((a) => a.address);
  let coins: ElectrsUtxo[];
  /** What each coin is, asked one after the other. */
  let alone: Array<'clean' | 'assets'>;

  beforeAll(async () => {
    for (let i = 0; i < 5; i++) {
      rpc('-rpcwallet=ordpool-e2e', 'sendmany', '', JSON.stringify(Object.fromEntries(addresses.map((a) => [a, '0.0001']))));
    }
    await mineIndexed();
    coins = [];
    for (const a of addresses) coins.push(...await getUtxos(a));
    expect(coins.map((c) => c.value)).toEqual(new Array(100).fill(COIN_SATS));
    alone = [];
    for (const c of coins) alone.push((await classifyOutpoint(`${c.txid}:${c.vout}`, urls)).clean ? 'clean' : 'assets');
  });

  it('the watch-only search counts every clean coin', async () => {
    const { scanned } = await scanWatchOnly({ ...scan, gapLimit: 20, probe: makeWatchOnlyProbe({ ...urls, esploraApiUrl: ELECTRS_URL }) });
    expect(scanned.reduce((sum, a) => sum + (a.probe.fundedSats ?? 0), 0)).toBe(COIN_SATS * alone.filter((a) => a === 'clean').length);
  });

  it.each([
    ['classifyOutpoint', (): ContentScanPort => ({ classify: async (o) => ((await classifyOutpoint(o, urls)).clean ? 'clean' : 'has-assets') })],
    ['UtxoContentScanner', (): ContentScanPort => new UtxoContentScanner({ ...urls, mempoolApiUrl: '', cat21ApiUrl: '' })],
  ] as const)('the coin selection has an answer for every coin, through %s', async (_name, port) => {
    const { candidates } = await selectFunding(coins, COIN_SATS / 2, port());
    const bucketOf = new Map(candidates.map((c) => [`${c.txid}:${c.vout}`, c.bucket]));
    expect(coins.map((c) => bucketOf.get(`${c.txid}:${c.vout}`))).toEqual(alone);
  });
});
