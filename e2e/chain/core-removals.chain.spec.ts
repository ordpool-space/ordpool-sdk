/**
 * @test-kind chain
 * Real:   bitcoind and two rbitcoin following it, one with --core-zmq-sequence and one without
 * Faked:  bitcoind's clock, moved past its mempool expiry
 * Proves: a transaction bitcoind drops leaves the rbitcoin that hears bitcoind's reports, and what bitcoind still has
 *         stays; the rbitcoin without the reports still lists the dropped one at that moment, so the reports are the reason
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import * as path from 'node:path';

import { e2eTimeoutMs } from '../e2e-timeout';

const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', '-f', path.join(__dirname, '../core-removals/docker-compose.yml'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const cli = (...args: string[]) =>
  compose('exec', '-T', 'bitcoind', 'bitcoin-cli', '-regtest', '-rpcuser=ordpool', '-rpcpassword=ordpool', ...args);
const cliJson = <T>(...args: string[]) => JSON.parse(cli(...args)) as T;

/** A little over the hour of -mempoolexpiry=1. */
const PAST_EXPIRY_SECS = 3_700;
const WITH = 'rbitcoin';
const WITHOUT = 'rbitcoin-without-reports';

const urls = new Map<string, string>();
async function ask<T>(server: string, route: string): Promise<T> {
  const res = await fetch(`${urls.get(server)}${route}`);
  if (!res.ok) throw new Error(`${server} answered ${res.status} to ${route}`);
  return await res.json() as T;
}
const listed = async (server: string) => (await ask<string[]>(server, '/mempool/txids')).sort();

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + e2eTimeoutMs(); !(await holds());) {
    if (Date.now() > end) throw new Error(`${what}: not within ${e2eTimeoutMs()} ms`);
    await new Promise((r) => setTimeout(r, 250));
  }
}
const same = (a: string[], b: string[]) => a.join() === [...b].sort().join();
const peerIds = () => cliJson<Array<{ id: number }>>('getpeerinfo').map(({ id }) => id);
const logOf = (server: string) => compose('logs', '--no-color', '--no-log-prefix', server);

/** Two signed transactions that spend a coin each and nothing of the other. */
function twoPayments(): [string, string] {
  cli('createwallet', 'payer');
  const address = cli('getnewaddress');
  cli('generatetoaddress', '102', address);
  const coins = cliJson<Array<{ txid: string; vout: number; amount: number }>>('listunspent');
  expect(coins).toHaveLength(2);
  const [first, second] = coins.map(({ txid, vout, amount }) => {
    const raw = cli('createrawtransaction', JSON.stringify([{ txid, vout }]), JSON.stringify({ [address]: (amount - 0.0001).toFixed(8) }));
    return cliJson<{ hex: string }>('signrawtransactionwithwallet', raw).hex;
  });
  // An open wallet sends its own transactions again once the clock has moved.
  cli('unloadwallet', 'payer');
  return [first, second];
}

describe('what bitcoind drops from its mempool', () => {
  beforeAll(() => {
    compose('up', '-d', '--no-build', '--wait');
    for (const server of [WITH, WITHOUT]) urls.set(server, `http://${compose('port', server, '3000')}`);
  });
  // The volumes go with it, and with them the moved clock.
  afterAll(() => {
    const logs = spawnSync('docker', ['compose', '-f', path.join(__dirname, '../core-removals/docker-compose.yml'), 'logs', '--no-color', WITH, WITHOUT], { encoding: 'utf8' });
    process.stdout.write(logs.stdout.split('\n').filter((line) => /core removals|mempool check|mempool reply/.test(line)).join('\n') + '\n');
    compose('down', '-v');
  });

  it('leaves the rbitcoin that hears of it, and nothing else does', async () => {
    const [firstHex, secondHex] = twoPayments();
    for (const server of [WITH, WITHOUT]) await until(`${server} at block 102`, async () => await ask<number>(server, '/blocks/tip/height') === 102);
    await until('subscribed to the reports', async () => logOf(WITH).includes('core removals: subscribed to'));
    expect(logOf(WITHOUT)).not.toContain('core removals');

    const first = cli('sendrawtransaction', firstHex);
    for (const server of [WITH, WITHOUT]) await until(`${server} lists the first`, async () => same(await listed(server), [first]));

    const peers = peerIds();
    expect(peers.length).toBeGreaterThanOrEqual(2);
    // bitcoind looks for expired transactions when it takes the next one.
    cli('setmocktime', String(Math.floor(Date.now() / 1000) + PAST_EXPIRY_SECS));
    const second = cli('sendrawtransaction', secondHex);
    expect(cliJson<string[]>('getrawmempool')).toEqual([second]);
    for (const server of [WITH, WITHOUT]) await until(`${server} lists both`, async () => same(await listed(server), [first, second]));

    await until(`${WITH} lists the second alone`, async () => same(await listed(WITH), [second]));
    expect(await listed(WITHOUT)).toEqual([first, second].sort());

    // No connection was made anew and no comparison removed anything: only the report is left as the reason.
    expect(peerIds().filter((id) => !peers.includes(id))).toEqual([]);
    expect(logOf(WITH)).not.toMatch(/mempool check against .* removed [1-9]/);
    expect(cliJson<string[]>('getrawmempool')).toEqual([second]);
  });
});
