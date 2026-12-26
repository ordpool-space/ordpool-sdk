/**
 * @test-kind chain
 * Real: the ordpool backend, rbitcoin, bitcoind and ord of the regtest stack.
 * Faked: nothing. The peer connection between bitcoind and rbitcoin is cut for the first case.
 * Proves: the backend answers from rbitcoin, the server a page sends to, and does not wait for bitcoind;
 *         its main loop takes in a mempool and a block over rbitcoin without an error.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { spawnSync } from 'node:child_process';

import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { Network, toScureNetwork } from '../../src/network';
import { e2eTimeoutMs } from '../e2e-timeout';
import { PREFIX_ENV, stackUrl } from '../stack-ports';
import { esploraUrl, fundUninscribed, inscriptionId, mineBlocks, rpc, rpcJson, waitForOrdReady, waitForOrdStockReady } from './regtest-helpers';

const BODY = `read from the server the page asks ${hex.encode(schnorr.utils.randomPrivateKey())}`;
const backend = (path: string) => fetch(`${stackUrl('ordpoolBackend')}${path}`);

async function until(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + e2eTimeoutMs();
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`not reached: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const peers = () => Number(rpc('getconnectioncount'));
const nodeMempool = () => rpcJson<string[]>('getrawmempool');

/** A signed commit and its reveal, nothing sent. */
async function signedPair(): Promise<Array<{ txid: string; raw: string }>> {
  const coin = await fundUninscribed();
  const built = createInscribeTransactions({
    paymentOutput: { ...coin.utxo, status: { confirmed: true } },
    paymentPublicKey: coin.fundingPubkey,
    paymentAddress: coin.fundingAddr,
    recipientAddress: btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, toScureNetwork(Network.Regtest), true).address!,
    body: new TextEncoder().encode(BODY),
    contentType: 'text/plain;charset=utf-8',
    feeRatePerVbyte: 2,
    network: Network.Regtest,
  });
  const signed = rpcJson<{ complete: boolean; hex: string }>('-rpcwallet=ordpool-e2e', 'walletprocesspsbt', base64.encode(built.commitPsbt));
  expect(signed.complete).toBe(true);
  return [{ txid: built.commitTxid, raw: signed.hex }, { txid: built.revealTxid, raw: built.revealHex }];
}

/**
 * What went wrong in the backend since `since`: lines at priority `err`
 * (`<timestamp> [<pid>] ERR: …`) and failed rounds of the main loop, which it
 * logs at `debug` until they repeat.
 */
function backendErrorsSince(since: string): string[] {
  const { status, stdout, stderr } = spawnSync('docker', ['logs', '--since', since, `${process.env[PREFIX_ENV]}-ordpool-backend`], { encoding: 'utf8' });
  if (status !== 0) throw new Error(`the backend's log cannot be read: ${stderr}`);
  const lines = `${stdout}${stderr}`.split('\n');
  if (!lines.some((line) => line.includes('] DEBUG:'))) throw new Error('the backend logs no debug lines, so a failed round would not be seen');
  return lines.filter((line) => line.includes('] ERR:') || line.includes('Exception in runMainUpdateLoop'));
}

describe('the ordpool backend of the stack', () => {
  let pair: Array<{ txid: string; raw: string }>;
  let since: string;

  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
    pair = await signedPair();
    since = new Date().toISOString();
    rpc('setnetworkactive', 'false');
    await until('bitcoind has no peer', () => peers() === 0);
  });

  /** Runs whatever failed before: the next spec needs the two nodes connected and of one mind. */
  afterAll(async () => { await reconnect(); });
  async function reconnect(): Promise<void> {
    rpc('setnetworkactive', 'true');
    await until('bitcoind has its peer again', () => peers() > 0);
    // What was sent while they were apart is not announced again.
    const atRbitcoin = await (await fetch(`${esploraUrl()}/mempool/txids`)).json() as string[];
    for (const { txid, raw } of pair ?? []) {
      if (atRbitcoin.includes(txid) && !nodeMempool().includes(txid)) rpc('sendrawtransaction', raw);
    }
  }

  it('shows an inscription at once that only rbitcoin knows', async () => {
    for (const { txid, raw } of pair) {
      const sent = await fetch(`${esploraUrl()}/tx`, { method: 'POST', body: raw });
      expect([sent.status, await sent.text()]).toEqual([200, txid]);
    }
    const answer = await backend(`/content/${inscriptionId(pair[1].txid)}`);
    expect([answer.status, await answer.text()]).toEqual([200, BODY]);
    expect(nodeMempool()).toEqual([]);
  });

  it('takes in the mempool and the next block without an error', async () => {
    await reconnect();
    await until('the backend projects a block with both transactions', async () => {
      const projected = await (await backend('/api/v1/fees/mempool-blocks')).json() as Array<{ nTx: number }>;
      return projected.reduce((sum, block) => sum + block.nTx, 0) === pair.length;
    });
    const height = mineBlocks(1);
    await until(`the backend lists block ${height}`, async () => {
      const [tip] = await (await backend('/api/v1/blocks')).json() as Array<{ height: number; tx_count: number }>;
      return tip?.height === height && tip.tx_count === pair.length + 1;
    });
    expect(backendErrorsSince(since)).toEqual([]);
  });
});
