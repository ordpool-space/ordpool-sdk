/**
 * One-off capture, never on main: writes electrs' `/tx/<txid>/outspend/<vout>`
 * answer for an unspent output, one spent only in the mempool and one spent
 * in a block, plus both ords' `/output` for the spent one, between CAPTURE
 * markers in the job log, so the fixtures can be copied from a real run.
 */
import { beforeAll, describe, expect, it } from '@jest/globals';

import { ELECTRS_URL, ORD_STOCK_URL, ORD_URL, mineBlocks, rpc, waitForElectrsSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync } from './regtest-helpers';

const W = '-rpcwallet=ordpool-e2e';
const json = async (url: string) => {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  return { status: res.status, body: await res.text() };
};
const dump = (label: string, out: Record<string, { status: number; body: string }>) => {
  process.stdout.write(`\nCAPTURE-BEGIN ${label} ${new Date().toISOString()}\n${JSON.stringify(out)}\nCAPTURE-END ${label}\n`);
  return out;
};

describe('capture electrs outspend answers', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('unspent, spent in the mempool, spent in a block', async () => {
    const address = rpc(W, 'getnewaddress', '', 'bech32m').trim();
    const txid = rpc(W, 'sendtoaddress', address, '0.001').trim();
    let tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    const tx = JSON.parse(rpc('getrawtransaction', txid, '1')) as { vout: Array<{ n: number; scriptPubKey: { address?: string } }> };
    const vout = tx.vout.find((o) => o.scriptPubKey.address === address)!.n;
    const outpoint = `${txid}:${vout}`;
    const outspend = `${ELECTRS_URL}/tx/${txid}/outspend/${vout}`;
    const unspent = dump('outspend-unspent', { [`electrs /tx/${txid}/outspend/${vout}`]: await json(outspend) });

    const raw = rpc('createrawtransaction', JSON.stringify([{ txid, vout }]), JSON.stringify([{ [rpc(W, 'getnewaddress').trim()]: 0.0009 }])).trim();
    const signed = JSON.parse(rpc(W, 'signrawtransactionwithwallet', raw)) as { hex: string };
    const spender = rpc('sendrawtransaction', signed.hex).trim();
    let mempool = await json(outspend);
    for (let i = 0; i < 60 && !mempool.body.includes('true'); i++) { await new Promise((r) => setTimeout(r, 500)); mempool = await json(outspend); }
    const inMempool = dump('outspend-mempool', { [`electrs /tx/${txid}/outspend/${vout}`]: mempool, spender: { status: 0, body: spender } });

    tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    const inBlock = dump('outspend-block', {
      [`electrs /tx/${txid}/outspend/${vout}`]: await json(outspend),
      [`ord /output/${outpoint}`]: await json(`${ORD_STOCK_URL}/output/${outpoint}`),
      [`cat21-ord /output/${outpoint}`]: await json(`${ORD_URL}/output/${outpoint}`),
    });
    expect([unspent, inMempool, inBlock].flatMap((r) => Object.entries(r).filter(([k]) => k !== 'spender').map(([, v]) => v.status)).every((s) => s === 200)).toBe(true);
  }, 600_000);
});
