/**
 * @test-kind unit
 * Real:   waitForNodeMempool, both mineBlocks, postTx
 * Faked:  the server's list and bitcoind's mempool; for mineBlocks what `docker` and `curl` answer
 * Proves: a block is mined only once bitcoind knows every transaction the server accepted; one that never arrives is
 *         named instead of left out of the block, and later waits of the run fail with it at once; a sent transaction
 *         is handed back once bitcoind knows it
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

/** What bitcoind was asked for, in order. It knows the transaction from the second question on. */
const mockCalls: string[] = [];
let mockIsLost = false;
const mockRun = (command: string): string => {
  if (command.startsWith('curl ')) return command.endsWith('/tx/a/hex') ? '00ff\n' : '["a"]';
  if (command.endsWith('testmempoolaccept ["00ff"]')) return 'refused: why';
  if (command.endsWith('getpeerinfo')) throw new Error('no answer');
  if (command.endsWith('getmempoolinfo')) return 'its limits';
  if (command.includes('getrawmempool')) return mockCalls.push('asks') < 2 || mockIsLost ? '[]' : '["a"]';
  if (command.includes('generatetoaddress')) mockCalls.push('mines');
  return command.includes('getblockcount') ? '7' : 'address';
};
jest.mock('node:child_process', () => ({
  ...(jest.requireActual('node:child_process') as object),
  execFileSync: (file: string, args: string[]) => mockRun([file, ...args].join(' ')),
  execSync: (command: string) => mockRun(command),
}));

import { mineBlocks as mineInConsumerStack, type ConsumerEnvironmentUrls } from './playwright/consumer-environment';
import { slotEnv } from './stack-ports';
import { waitForNodeMempool } from './regtest/node-mempool';
import { mineBlocks, postTx } from './regtest/regtest-helpers';

/** Answers in turn, the last one from then on. */
const inTurn = (answers: string[][]) => {
  let asked = 0;
  return Object.assign(() => answers[Math.min(asked++, answers.length - 1)], { asked: () => asked });
};
const wait = (accepted: () => string[], known: () => string[], timeoutMs = 1_000) => waitForNodeMempool({ accepted, known, timeoutMs, pollMs: 1 });

describe('waitForNodeMempool', () => {
  it('waits for a transaction that reaches bitcoind after the server has accepted it', () => {
    const known = inTurn([['a'], ['a'], ['a', 'b']]);
    wait(() => ['a', 'b'], known);
    expect(known.asked()).toBe(3);
  });

  it('waits until a mined transaction has left the list of the server', () => {
    const accepted = inTurn([['a'], ['a'], []]);
    wait(accepted, () => []);
    expect(accepted.asked()).toBe(3);
  });

  it('nothing accepted: bitcoind is not asked', () => {
    const known = inTurn([[]]);
    wait(() => [], known);
    expect(known.asked()).toBe(0);
  });

  it('one that never arrives is named', () => {
    expect(() => wait(() => ['a', 'b'], () => ['a'], 5)).toThrow('bitcoind does not know what the Esplora server accepted, after 5ms: b');
  });
});

describe('mineBlocks and postTx', () => {
  const before = { ...process.env };
  beforeEach(() => {
    mockCalls.length = 0;
    mockIsLost = false;
    Object.assign(process.env, slotEnv(0, 'regtest', 'rbitcoin'), { ORDPOOL_E2E_TIMEOUT_MS: '5000' });
  });
  afterEach(() => { process.env = { ...before }; });

  it.each<[string, () => void]>([
    ['the regtest helper', () => { mineBlocks(1); }],
    ['the helper of a consumer stack', () => mineInConsumerStack({
      bitcoind: { container: 'c', rpcUser: 'u', rpcPassword: 'p' }, esplora: { httpUrl: 'http://127.0.0.1:1' }, fundedAddress: 'address',
    } as ConsumerEnvironmentUrls)],
  ])('%s mines only once bitcoind knows what the server accepted', (_name, mine) => {
    mine();
    expect(mockCalls).toEqual(['asks', 'asks', 'mines']);
  });

  it('one lost transaction: the first wait takes its time and tells what bitcoind says about it, and every later one of the run fails at once', () => {
    const folder = mkdtempSync(join(tmpdir(), 'loss-'));
    Object.assign(process.env, { ORDPOOL_E2E_TIMEOUT_MS: '120', ORDPOOL_E2E_LOSS_FILE: join(folder, 'loss') });
    const lost = 'bitcoind does not know what the Esplora server accepted, after 120ms: a';
    try {
      mockIsLost = true;
      expect(() => mineBlocks(1)).toThrow(new Error([
        lost, 'testmempoolaccept a: refused: why', 'getmempoolinfo: its limits', 'getpeerinfo: could not be asked, no answer',
      ].join('\n')));
      const asked = mockCalls.length;
      expect(asked).toBeGreaterThan(1);
      expect(() => mineBlocks(1)).toThrow(new Error(`${lost} (found earlier in this run, so nothing was waited for here)`));
      expect(mockCalls).toHaveLength(asked);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it('postTx answers once bitcoind knows the transaction', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('a'));
    await expect(postTx('00')).resolves.toBe('a');
    fetchMock.mockRestore();
    expect(mockCalls).toEqual(['asks', 'asks']);
  });
});
