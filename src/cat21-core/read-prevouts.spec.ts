/**
 * @test-kind unit
 * Real:   readPrevouts on raw transactions built with @scure/btc-signer
 * Faked:  the raw transaction source, a map from txid to hex (Esplora `GET /tx/<txid>/hex` answers the same: plain hex)
 * Proves: value and script come from the parent transaction, once per parent; a parent that is not the one asked for,
 *         too large, late, missing or without that output leaves the coin unread with its reason
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { isReadPrevout, readPrevouts, type RawTransactionPort } from './read-prevouts.js';

const SCRIPTS = [`0014${'11'.repeat(20)}`, `5120${'22'.repeat(32)}`];
/** A raw transaction paying `values`, with a witness, so the txid is not the hash of the whole hex. */
function rawTx(...values: bigint[]): { txid: string; hex: string } {
  const outputs = values.map((amount, i) => ({ amount, script: hex.decode(SCRIPTS[i % 2]) }));
  const input = { txid: hex.decode('33'.repeat(32)), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xfffffffd };
  const raw = btc.RawTx.encode({ version: 2, segwitFlag: true, inputs: [input], outputs, witnesses: [[new Uint8Array(64).fill(7)]], lockTime: 0 });
  return { txid: btc.Transaction.fromRaw(raw).id, hex: hex.encode(raw) };
}
const A = rawTx(1_000n, 2_000n);
const B = rawTx(3_000n);

function source(txs: Record<string, string>): RawTransactionPort & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async rawTransactionHex(txid) {
      asked.push(txid);
      if (!(txid in txs)) throw new Error('404');
      return txs[txid];
    },
  };
}

describe('readPrevouts', () => {
  it('reads value and script in the order asked, each parent once', async () => {
    const port = source({ [A.txid]: A.hex, [B.txid]: `${B.hex}\n` });
    const read = await readPrevouts(port, [{ txid: A.txid, vout: 1 }, { txid: B.txid, vout: 0 }, { txid: A.txid, vout: 0 }]);
    expect(read).toEqual([
      { txid: A.txid, vout: 1, value: 2_000n, script: SCRIPTS[1], transactionHex: A.hex },
      { txid: B.txid, vout: 0, value: 3_000n, script: SCRIPTS[0], transactionHex: B.hex },
      { txid: A.txid, vout: 0, value: 1_000n, script: SCRIPTS[0], transactionHex: A.hex },
    ]);
    expect([read.every(isReadPrevout), port.asked]).toEqual([true, [A.txid, B.txid]]);
  });

  it.each<[string, string, number, object]>([
    ['another transaction', B.hex, 0, { unread: 'wrong-transaction' }],
    ['no transaction at all', 'zz', 0, { unread: 'wrong-transaction' }],
    ['an output it does not have', A.hex, 2, { unread: 'no-such-output' }],
  ])('leaves the coin unread: %s', async (_name, answer, vout, expected) => {
    expect(await readPrevouts(source({ [A.txid]: answer }), [{ txid: A.txid, vout }])).toEqual([expect.objectContaining({ txid: A.txid, vout, ...expected })]);
  });

  it('a value changed in the raw transaction changes its hash, so the coin stays unread', async () => {
    // 1,000 sats (e803) become 60,392 (e8eb).
    const forged = A.hex.replace('e803000000000000', 'e8eb000000000000');
    expect(forged).not.toBe(A.hex);
    expect((await readPrevouts(source({ [A.txid]: forged }), [{ txid: A.txid, vout: 0 }]))[0]).toMatchObject({ unread: 'wrong-transaction' });
  });

  it('one failed parent does not take the others with it', async () => {
    const read = await readPrevouts(source({ [B.txid]: B.hex }), [{ txid: A.txid, vout: 0 }, { txid: B.txid, vout: 0 }]);
    expect(read).toEqual([{ txid: A.txid, vout: 0, unread: 'no-answer', detail: `${A.txid}: 404` }, expect.objectContaining({ value: 3_000n })]);
  });

  it('a transaction above the limit is not read, and the source is told the limit', async () => {
    const limits: number[] = [];
    const port: RawTransactionPort = { rawTransactionHex: async (_txid, { maxHexLength }) => { limits.push(maxHexLength); return A.hex; } };
    const at = A.hex.length / 2;
    const [fits] = await readPrevouts(port, [{ txid: A.txid, vout: 0 }], { maxBytes: at });
    const [over] = await readPrevouts(port, [{ txid: A.txid, vout: 0 }], { maxBytes: at - 1 });
    expect([isReadPrevout(fits), over, limits]).toEqual([true, expect.objectContaining({ unread: 'too-large' }), [2 * at, 2 * at - 2]]);
  });

  it('a source that never answers ends at the time limit, with its signal aborted', async () => {
    let signal: AbortSignal | undefined;
    const port: RawTransactionPort = { rawTransactionHex: (_txid, limits) => { signal = limits.signal; return new Promise(() => undefined); } };
    const [read] = await readPrevouts(port, [{ txid: A.txid, vout: 0 }], { timeoutMs: 5 });
    expect([read, signal?.aborted]).toEqual([expect.objectContaining({ unread: 'no-answer', detail: `${A.txid}: no answer within 5 ms` }), true]);
  });
});
