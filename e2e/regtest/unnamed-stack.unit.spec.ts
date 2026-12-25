/**
 * @test-kind unit
 * Real:   every function regtest-helpers exports, called as a spec calls it, with no stack named and with half of one
 * Faked:  child_process and fetch, which only record that they were asked
 * Proves: without the names of its own stack a run starts no process and opens no connection, and says what is missing
 */
import * as childProcess from 'node:child_process';

import { slotEnv } from '../stack-ports';
import * as helpers from './regtest-helpers';

jest.mock('node:child_process', () => ({ execFile: jest.fn(), execFileSync: jest.fn(), spawn: jest.fn(), spawnSync: jest.fn() }));

const STACK = Object.keys(slotEnv(0));
const URLS = ['REGTEST_ESPLORA_URL', 'REGTEST_ORD_URL', 'REGTEST_ORD_STOCK_URL'];
const TXID = 'a'.repeat(64);
const ADDRESS = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';

/** Arguments for the helpers whose first ones are not a string; every other one gets strings. */
const ARGS: Record<string, unknown[]> = {
  fundWithFreshCoinbase: [ADDRESS], mineBlocks: [1], mineBlockWithRawTxs: [['00']], waitForEsploraSync: [1], mineIndexed: [1], waitForOrdSync: [1], waitForOrdStockSync: [1],
  waitForUtxoMatching: [ADDRESS, () => true, 'x'], sendFromCleanFunderCoin: [{ [ADDRESS]: '1' }],
  getStockOrdSat: [1], isFewDigitPalindrome: [1], firstFewDigitPalindrome: [1, 9], getStockOrdSatPlace: [1], writeCat21OrdFile: ['/x', new Uint8Array(1)], writeOrdStockFile: ['/x', new Uint8Array(1)],
  seedDirtyCoin: [{ address: ADDRESS, valueSats: 10_000, asset: 'inscription' }], regtestServiceUrls: [], getFundedAccount: [], ordCreateBid: [{}], ordAcceptBid: [{}], ordWalletSend: [{}],
};
/** Helpers that work on what they are given, or read the funder's own two variables. */
const NEED_NO_STACK = ['regtestServiceUrls', 'getFundedAccount', 'cat21OrdKeyOfMint', 'ordCliErrorSays', 'assertCatLandsAtRecipient', 'assertAllInputsSighashAll',
  'inscriptionId', 'isFewDigitPalindrome', 'firstFewDigitPalindrome', 'makeWatchOnlyTestAccount'];
/** Every exported function but `ordBatchOutputs`, which asks the URL its caller passes. */
const functions = Object.entries(helpers as unknown as Record<string, unknown>).filter((e): e is [string, (...a: unknown[]) => unknown] => typeof e[1] === 'function' && e[0] !== 'ordBatchOutputs');

describe.each([
  ['no stack named', {}],
  ['only the containers', { REGTEST_BITCOIND_CONTAINER: 'x', REGTEST_ORD_CONTAINER: 'x', REGTEST_ORD_STOCK_CONTAINER: 'x' }],
  ['only the ports', { E2E_ESPLORA_HOST_PORT: '1', E2E_ORD_HOST_PORT: '1', E2E_ORD_STOCK_HOST_PORT: '1' }],
])('%s', (_what, given) => {
  const before = { ...process.env };
  const connect = jest.fn(async () => { throw new Error('a connection was opened'); });
  const fetchBefore = globalThis.fetch;
  beforeEach(() => {
    for (const name of [...STACK, ...URLS]) delete process.env[name];
    Object.assign(process.env, given);
    globalThis.fetch = connect as never;
  });
  afterEach(() => { process.env = { ...before }; globalThis.fetch = fetchBefore; jest.clearAllMocks(); });

  it('no helper starts a process or opens a connection', async () => {
    const outcomes: Record<string, string> = {};
    for (const [name, call] of functions) {
      const args = ARGS[name] ?? [TXID, TXID, TXID];
      outcomes[name] = await Promise.resolve().then(() => call(...args)).then(() => 'returned', (e: Error) => e.message.split(':')[0]);
    }
    const asked = [childProcess.execFile, childProcess.execFileSync, childProcess.spawn, childProcess.spawnSync, connect].map((f) => (f as unknown as jest.Mock).mock.calls.length);
    expect(asked).toEqual([0, 0, 0, 0, 0]);
    expect(Object.keys(outcomes).filter((n) => outcomes[n] !== 'No regtest stack named')).toEqual(NEED_NO_STACK);
  });
});
