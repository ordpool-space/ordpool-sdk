/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, rbitcoin, transactions made on regtest by a wallet of its own
 * Faked:  nothing
 * Proves: electrs and rbitcoin give the same answers about the same coins: received and spent over several blocks,
 *         received and spent within one block, waiting in the mempool, and a history of more than one page; who spent
 *         the outputs of up to 50 transactions, answered in the order of the request
 */
import { randomBytes } from 'node:crypto';

import { beforeAll, describe, expect, it } from '@jest/globals';

import { describeTxFailure } from '../../src/cat21-broadcast/tx-failure-message';
import { e2eTimeoutMs } from '../e2e-timeout';
import { waitForEsploraBlock } from '../regtest/esplora-synced';
import { mineBlocks, rpc } from '../regtest/regtest-helpers';
import { stackUrl } from '../stack-ports';
import { GET_DIFFERENCES } from './esplora-differences';

const SERVERS = { electrs: stackUrl('electrs'), rbitcoin: stackUrl('rbitcoin') };
const UNKNOWN_HASH = '11'.repeat(32);
/** How many transactions a page of `/txs/chain` holds. */
const PAGE = 25;
const COIN_SATS = 20_000;
const FEE_SATS = 1_000;

/** Holds the compared addresses, so the shared funding wallet never picks one of their coins. */
const WALLET = `esplora-servers-${randomBytes(4).toString('hex')}`;
const own = (...args: string[]) => rpc(`-rpcwallet=${WALLET}`, ...args);
const btc = (sats: number) => (sats / 1e8).toFixed(8);

/** Pays `COIN_SATS` from the funding wallet to `address`; the coin's txid and output number. */
function pay(address: string): { txid: string; vout: number } {
  const txid = rpc('-rpcwallet=ordpool-e2e', '-named', 'sendtoaddress', `address=${address}`, `amount=${btc(COIN_SATS)}`, 'fee_rate=2');
  const { vout } = JSON.parse(rpc('getrawtransaction', txid, 'true')) as { vout: Array<{ n: number; scriptPubKey: { address?: string } }> };
  return { txid, vout: vout.findIndex((o) => o.scriptPubKey.address === address) };
}

/** Sends the whole coin to `address`, less the fee. */
function spend(coin: { txid: string; vout: number }, address: string): string {
  const raw = rpc('createrawtransaction', JSON.stringify([coin]), JSON.stringify([{ [address]: btc(COIN_SATS - FEE_SATS) }]));
  return rpc('sendrawtransaction', (JSON.parse(own('signrawtransactionwithwallet', raw)) as { hex: string }).hex);
}

interface Answer { status: number; body: unknown }

async function ask(server: string, path: string): Promise<Answer> {
  const res = await fetch(`${server}${path}`);
  const text = await res.text();
  // An error text is no contract, its status is.
  if (!res.ok) return { status: res.status, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
}

const both = async (path: string) => ({ electrs: await ask(SERVERS.electrs, path), rbitcoin: await ask(SERVERS.rbitcoin, path) });

/** Mines a block and waits until both servers have read it, its address history included. */
async function mineForBoth(): Promise<string> {
  const height = mineBlocks(1);
  const blockHash = rpc('getblockhash', String(height));
  await Promise.all(Object.values(SERVERS).map((url) => waitForEsploraBlock({ esploraUrl: url, height, blockHash, timeoutMs: e2eTimeoutMs() })));
  return blockHash;
}

/** Waits until both servers list `txid` in the mempool of `address` and answer for the transaction itself. */
async function waitingAtBoth(address: string, txid: string): Promise<void> {
  const deadline = Date.now() + e2eTimeoutMs();
  for (const [name, url] of Object.entries(SERVERS)) {
    for (;;) {
      const { body } = await ask(url, `/address/${address}/txs/mempool`);
      if (Array.isArray(body) && body.some((tx: { txid: string }) => tx.txid === txid) && (await ask(url, `/tx/${txid}`)).status === 200) break;
      if (Date.now() > deadline) throw new Error(`${name} does not list ${txid} in the mempool of ${address}, or not the transaction itself`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

describe('electrs and rbitcoin answer alike', () => {
  /** What the paths below name in braces. */
  const at: Record<string, string> = {};
  const fill = (path: string) => path.replace(/\{(\w+)\}/g, (_, name: string) => at[name] ?? `no-${name}`);

  beforeAll(async () => {
    rpc('createwallet', WALLET);
    const address = () => own('getnewaddress', '', 'bech32m');
    Object.assign(at, { active: address(), next: address(), paged: address(), empty: address() });

    // Three coins in two blocks, one spent in the second, one in the third.
    const [first, second] = [pay(at.active), pay(at.active)];
    await mineForBoth();
    const third = pay(at.active);
    at.spentLater = first.txid;
    at.spentLaterVout = String(first.vout);
    at.spend = spend(first, at.next);
    at.twoBlocks = await mineForBoth();
    spend(second, at.next);
    // Received and spent in this one block.
    const passing = pay(at.active);
    at.passing = passing.txid;
    at.passingVout = String(passing.vout);
    at.passingSpend = spend(passing, at.next);
    at.block = await mineForBoth();
    at.height = rpc('getblockcount');

    // More transactions than one page holds, in two blocks.
    for (let i = 0; i < PAGE + 5; i++) {
      const coin = pay(at.paged);
      if (i === 0) Object.assign(at, { open: coin.txid, openVout: String(coin.vout) });
      if (i === 9) await mineForBoth();
    }
    await mineForBoth();

    // One coin on its way in, one on its way out.
    at.arriving = pay(at.active).txid;
    at.leaving = spend(third, at.next);
    at.leavingFrom = third.txid;
    at.leavingFromVout = String(third.vout);
    await waitingAtBoth(at.active, at.arriving);
    await waitingAtBoth(at.active, at.leaving);
    await waitingAtBoth(at.next, at.leaving);
  });

  it.each([
    '/blocks/tip/height', '/blocks/tip/hash', '/block-height/{height}',
    '/block/{block}', '/block/{block}/status', '/block/{block}/header', '/block/{block}/txids', '/block/{block}/txs/0', '/block/{block}/txid/0',
    '/tx/{spend}', '/tx/{spend}/hex', '/tx/{spend}/status', '/tx/{passingSpend}', '/tx/{arriving}', '/tx/{arriving}/hex', '/tx/{arriving}/status',
    '/tx/{spentLater}/outspend/{spentLaterVout}', '/tx/{passing}/outspend/{passingVout}', '/tx/{passing}/outspend/999',
    '/tx/{leaving}/outspend/0', '/txs/outspends?txids={spentLater},{passing},{arriving}',
    '/address/{active}', '/address/{next}', '/address/{paged}', '/address/{empty}',
    '/address/{active}/txs/chain', '/address/{next}/txs/chain', '/address/{empty}/txs/chain', '/address/{empty}/txs/mempool',
    '/address/{active}/txs/summary', '/address/{paged}/txs/summary',
  ])('%s', async (path) => {
    const { electrs, rbitcoin } = await both(fill(path));
    expect(electrs.status).toBe(200);
    expect(rbitcoin).toEqual(electrs);
  });

  // cat21-wallet asks this for the coins of every request it signs, and reads `spent`, `txid` and `status.confirmed`.
  describe('who spent the outputs of several transactions', () => {
    type Outspend = { spent: boolean; txid?: string; status?: { confirmed: boolean } };
    /** A transaction no server knows, a different one per `n`. */
    const unknown = (n: number) => (n + 1).toString(16).padStart(64, '0');
    const outspends = (txids: string[]) => both(`/txs/outspends?txids=${txids.join(',')}`);

    /** What both servers have to say about each known transaction: one coin still open, one spent in the mempool, one in a block. */
    const known = () => [
      { txid: at.open, vout: Number(at.openVout), says: { spent: false } },
      { txid: at.leavingFrom, vout: Number(at.leavingFromVout), says: { spent: true, txid: at.leaving, status: { confirmed: false } } },
      { txid: at.spentLater, vout: Number(at.spentLaterVout), says: { spent: true, txid: at.spend, status: { confirmed: true } } },
    ];

    /** Asks both for `coins` in the given order (`null`: an unknown transaction) and checks each answer at its own place. */
    async function expectInOrder(coins: Array<ReturnType<typeof known>[number] | null>): Promise<void> {
      const { electrs, rbitcoin } = await outspends(coins.map((coin, i) => coin?.txid ?? unknown(i)));
      expect(electrs.status).toBe(200);
      expect(rbitcoin).toEqual(electrs);
      const answers = electrs.body as Outspend[][];
      expect(answers).toHaveLength(coins.length);
      coins.forEach((coin, i) => {
        if (coin === null) expect(answers[i]).toEqual([]);
        else expect(answers[i][coin.vout]).toMatchObject(coin.says);
      });
    }

    it('open, spent in the mempool and spent in a block, with an unknown one between them', async () => {
      const [open, waiting, mined] = known();
      await expectInOrder([open, null, waiting, mined]);
    });

    it('the same in another order: the answers follow the request', async () => {
      const [open, waiting, mined] = known();
      await expectInOrder([mined, waiting, null, open]);
    });

    it('an unknown transaction alone', () => expectInOrder([null]));

    it('50 transactions in one request', async () => {
      const [open, waiting, mined] = known();
      const coins = Array.from({ length: 50 }, (_, i) => (i === 0 ? mined : i === 24 ? open : i === 49 ? waiting : null));
      await expectInOrder(coins);
    });

    it('51 are refused', async () => {
      const { electrs, rbitcoin } = await outspends(Array.from({ length: 51 }, (_, i) => unknown(i)));
      expect(electrs.status).toBe(400);
      expect(rbitcoin).toEqual(electrs);
    });
  });

  it.each(['active', 'next', 'paged', 'empty'])('the unspent coins of the address "%s", in any order', async (name) => {
    const { electrs, rbitcoin } = await both(`/address/${at[name]}/utxo`);
    const sorted = ({ status, body }: Answer) => ({
      status,
      coins: (body as Array<{ txid: string; vout: number }>).slice().sort((a, b) => `${a.txid}:${a.vout}`.localeCompare(`${b.txid}:${b.vout}`)),
    });
    expect(electrs.status).toBe(200);
    expect(sorted(rbitcoin)).toEqual(sorted(electrs));
  });

  // The waiting ones stand first. electrs takes new ones out of a hash set (`Mempool::update` in
  // `src/new_index/mempool.rs`), so two it reads at once stand in either order.
  it.each([['active', 2], ['next', 1], ['empty', 0]] as const)(
    'every transaction of the address "%s": %i waiting in any order, then the confirmed ones in the same order', async (name, waiting) => {
      const { electrs, rbitcoin } = await both(`/address/${at[name]}/txs`);
      const parts = ({ status, body }: Answer) => {
        const txs = body as Array<{ txid: string; status: { confirmed: boolean } }>;
        return { status, waiting: txs.slice(0, waiting).sort((a, b) => a.txid.localeCompare(b.txid)), confirmed: txs.slice(waiting) };
      };
      expect(electrs.status).toBe(200);
      expect(parts(electrs).waiting.map((tx) => tx.status.confirmed)).toEqual(Array(waiting).fill(false));
      expect(parts(electrs).confirmed.filter((tx) => !tx.status.confirmed)).toEqual([]);
      expect(parts(rbitcoin)).toEqual(parts(electrs));
    });

  it('the transactions waiting at an address, in any order', async () => {
    const { electrs, rbitcoin } = await both(`/address/${at.active}/txs/mempool`);
    const sorted = ({ status, body }: Answer) => ({ status, txs: (body as Array<{ txid: string }>).slice().sort((a, b) => a.txid.localeCompare(b.txid)) });
    expect(sorted(electrs).txs.map((tx) => tx.txid)).toEqual([at.arriving, at.leaving].sort());
    expect(sorted(rbitcoin)).toEqual(sorted(electrs));
  });

  it('every page of a long history, page by page', async () => {
    const pages = async (server: string) => {
      const found: string[][] = [];
      for (let last = ''; ;) {
        const { status, body } = await ask(server, `/address/${at.paged}/txs/chain${last}`);
        expect(status).toBe(200);
        const txids = (body as Array<{ txid: string }>).map((tx) => tx.txid);
        if (txids.length === 0) return found;
        found.push(txids);
        last = `/${txids[txids.length - 1]}`;
      }
    };
    const electrs = await pages(SERVERS.electrs);
    expect(electrs.map((p) => p.length)).toEqual([PAGE, 5]);
    expect(await pages(SERVERS.rbitcoin)).toEqual(electrs);
  });

  it.each([
    `/tx/${UNKNOWN_HASH}`, `/tx/${UNKNOWN_HASH}/hex`, `/tx/${UNKNOWN_HASH}/status`, '/tx/not-a-txid', '/tx/not-a-txid/hex', '/tx/not-a-txid/outspend/0',
    `/block/${UNKNOWN_HASH}`, `/block/${UNKNOWN_HASH}/txids`, '/block-height/99999999', '/address/not-an-address', '/address/not-an-address/utxo',
  ])('a refusal of %s has the same status', async (path) => {
    const { electrs, rbitcoin } = await both(path);
    expect(rbitcoin).toEqual(electrs);
  });

  it.each(GET_DIFFERENCES)('$path: $electrs.status from electrs, $rbitcoin.status from rbitcoin', async ({ path, electrs, rbitcoin }) => {
    expect(await both(path)).toEqual({
      electrs: { status: electrs.status, body: expect.objectContaining(electrs.body) },
      rbitcoin: { status: rbitcoin.status, body: null },
    });
  });

  it.each([`/tx/${UNKNOWN_HASH}`, `/tx/${UNKNOWN_HASH}/hex`, '/tx/not-a-txid/hex', '/address/not-an-address/utxo'])(
    'the text of a refused %s is never read as a reason why a sending failed', async (path) => {
      const codes = await Promise.all(Object.values(SERVERS).map(async (server) => describeTxFailure(await (await fetch(`${server}${path}`)).text()).code));
      expect(codes).toEqual(['unknown', 'unknown']);
    });
});
