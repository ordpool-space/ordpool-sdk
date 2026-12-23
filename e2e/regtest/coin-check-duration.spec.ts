/**
 * @test-kind chain
 * Real:   scanWatchOnly, makeWatchOnlyProbe, selectFunding, classifyOutpoint, electrs, ord, cat21-ord
 * Faked:  nothing
 * Proves: how long the watch-only search over 20 addresses and the coin selection over 100 coins take
 */
import { describe, expect, it } from '@jest/globals';
import { HDKey } from '@scure/bip32';
import { randomBytes } from '@noble/hashes/utils';

import { Network } from '../../src/network';
import { selectFunding } from '../../src/cat21-core/select-funding';
import { classifyOutpoint } from '../../src/wallet/xpub/classify-outpoint';
import { deriveWatchOnlyAddresses } from '../../src/wallet/xpub/derive-watch-only';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';
import { scanWatchOnly } from '../../src/wallet/xpub/scan-watch-only';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { ELECTRS_URL, getUtxos, mineIndexed, ORD_STOCK_URL, ORD_URL, rpc } from './regtest-helpers';

const urls = { ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES };

async function median(work: () => Promise<unknown>): Promise<string> {
  const ms: number[] = [];
  for (let i = 0; i < 7; i++) {
    const from = performance.now();
    await work();
    ms.push(performance.now() - from);
  }
  ms.sort((a, b) => a - b);
  return `median ${ms[3].toFixed(0)} ms, lowest ${ms[0].toFixed(0)}, highest ${ms[6].toFixed(0)}`;
}

describe('duration of coin checks', () => {
  it('watch-only search and coin selection', async () => {
    const account = HDKey.fromMasterSeed(randomBytes(32), { private: 0x04358394, public: 0x043587cf }).derive("m/86'/1'/0'").publicExtendedKey;
    const scan = { extendedPublicKey: account, network: Network.Regtest, scriptType: 'p2tr' as const };
    const addresses = deriveWatchOnlyAddresses({ ...scan, count: 20 }).map((a) => a.address);
    for (let i = 0; i < 5; i++) {
      rpc('-rpcwallet=ordpool-e2e', 'sendmany', '', JSON.stringify(Object.fromEntries(addresses.map((a) => [a, '0.0001']))));
    }
    await mineIndexed(1);
    const coins = (await Promise.all(addresses.map((a) => getUtxos(a)))).flat();
    expect(coins).toHaveLength(100);

    const probe = makeWatchOnlyProbe({ ...urls, esploraApiUrl: ELECTRS_URL });
    const search = await median(async () => expect((await scanWatchOnly({ ...scan, gapLimit: 20, probe })).scanned.map((a) => a.probe.funded)).toEqual(new Array(20).fill(true)));
    const port = { classify: async (o: string) => ((await classifyOutpoint(o, urls)).clean ? 'clean' as const : 'has-assets' as const) };
    const select = await median(async () => expect((await selectFunding(coins, 5_000, port)).status).toBe('auto'));
    process.stdout.write(`DURATION watch-only search, 20 addresses with 5 coins each: ${search}\nDURATION coin selection, 100 coins: ${select}\n`);
  });
});
