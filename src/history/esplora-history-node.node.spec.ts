/**
 * @jest-environment node
 * @test-kind unit
 * Real:   esploraHistoryNode
 * Faked:  fetch, with answers in the shape electrs gives on regtest (e2e/chain/server-calls-esplora.chain.spec.ts)
 * Proves: what each answer is read as, that an answer without its spender or height is none, and that the next endpoint is asked
 */
import { describe, expect, it } from '@jest/globals';

import { esploraHistoryNode } from './esplora-history-node.js';

const BY = 'ef'.repeat(32);
const COIN = `${'ab'.repeat(32)}:1`;
const node = (...answers: Array<[number, string]>) => {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    const [status, body] = answers[asked.length - 1];
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { asked, ports: esploraHistoryNode(answers.map((_, i) => `https://${i}/`), { fetchImpl }) };
};
const told = <T>(p: Promise<T>) => p.catch(() => 'rejected');

describe('spenderOf', () => {
  it.each<[string, number, unknown, unknown]>([
    ['unspent', 200, { spent: false }, { by: null }],
    ['spent in the mempool', 200, { spent: true, txid: BY, vin: 0, status: { confirmed: false } }, { by: BY, height: null }],
    ['spent in a block', 200, { spent: true, txid: BY, vin: 0, status: { confirmed: true, block_height: 7 } }, { by: BY, height: 7 }],
    ['spent, by whom is missing', 200, { spent: true, status: { confirmed: false } }, 'rejected'],
    ['spent in a block, which one is missing', 200, { spent: true, txid: BY, status: { confirmed: true } }, 'rejected'],
    ['spent, its state is missing', 200, { spent: true, txid: BY }, 'rejected'],
    ['a 404', 404, 'Transaction not found', 'rejected'],
    ['null', 200, null, 'rejected'],
  ])('%s', async (_, status, body, expected) => {
    const n = node([status, JSON.stringify(body)]);
    expect([await told(n.ports.spenderOf(COIN)), n.asked]).toEqual([expected, [`https://0/tx/${'ab'.repeat(32)}/outspend/1`]]);
  });

  it('asks the next endpoint after one without an answer', async () => {
    const n = node([502, 'bad gateway'], [200, '{"spent":false}']);
    expect([await n.ports.spenderOf(COIN), n.asked.length]).toEqual([{ by: null }, 2]);
  });
});

it('txHex and tipHeight read their text, and nothing else', async () => {
  expect([
    await told(node([200, '02ab\n']).ports.txHex(BY)), await told(node([200, '<html>']).ports.txHex(BY)),
    await told(node([200, '812']).ports.tipHeight()), await told(node([200, '']).ports.tipHeight()),
  ]).toEqual(['02ab', 'rejected', 812, 'rejected']);
});

it.each<[string, number, string, unknown]>([
  ['in a block', 200, '{"txid":"x","status":{"confirmed":true,"block_height":812}}', 812],
  ['in the mempool', 200, '{"txid":"x","status":{"confirmed":false}}', null],
  ['in a block without a height', 200, '{"status":{"confirmed":true}}', 'rejected'],
  ['without a status', 200, '{}', 'rejected'],
  ['unknown', 404, 'Transaction not found', 'rejected'],
])('blockHeightOf a transaction %s', async (_, code, text, expected) => {
  const n = node([code, text]);
  expect([await told(n.ports.blockHeightOf(BY)), n.asked]).toEqual([expected, [`https://0/tx/${BY}`]]);
});

describe('refusalOf', () => {
  it.each<[string, number, unknown, unknown]>([
    ['would be taken', 200, [{ txid: BY, allowed: true }], null],
    ['is known', 200, [{ txid: BY, allowed: false, 'reject-reason': 'txn-already-known' }], 'txn-already-known'],
    ['is refused without a reason', 200, [{ txid: BY, allowed: false }], 'rejected'],
    ['an empty list', 200, [], 'rejected'],
    ['a server error', 502, 'bad gateway', 'rejected'],
  ])('%s', async (_, status, body, expected) => {
    const n = node([status, JSON.stringify(body)]);
    expect([await told(n.ports.refusalOf('02ab')), n.asked]).toEqual([expected, ['https://0/txs/test']]);
  });
});
