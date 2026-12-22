/**
 * @test-kind unit
 * Real:   readDescendants
 * Faked:  Esplora's two answers, from a small table in the shapes ordpool-electrs serves
 * Proves: every generation is read and its fees are summed; a pending reveal, a spend of the wallet's own output, a cat
 *         mint and a moved or unchecked asset each stop the replacement at any depth; an answer that cannot be read
 *         never counts as "nothing spends it"; the 100 transactions Core replaces include the first one
 */
import { describe, expect, it } from '@jest/globals';

import { MAX_REPLACED_TRANSACTIONS, readDescendants, type DescendantsPort, type ReplacedTransaction } from './replacement-descendants.js';

const id = (n: number) => n.toString(16).padStart(64, '0');
const ROOT = id(1);
const OWN = `0014${'aa'.repeat(20)}`;
const THEIRS = `0014${'bb'.repeat(20)}`;
/** Leaf script: <32-byte key> CHECKSIG, empty push, IF, "ord", ENDIF. */
const REVEAL = ['00'.repeat(64), `20${'11'.repeat(32)}ac0063036f726468`, `c0${'22'.repeat(32)}`];

interface Later { from: Array<[txid: string, vout: number]>; scripts?: string[]; fee?: number; locktime?: number; witness?: string[] }
/** The transactions by number; each spends outputs of the earlier ones. */
function chain(root: ReplacedTransaction, later: Record<number, Later>, tamper: Partial<DescendantsPort> = {}) {
  const asked: string[][] = [];
  const outputs = (txid: string) => (txid === root.txid ? root.outputs.length : (later[Number(`0x${txid}`)].scripts ?? [THEIRS]).length);
  const port: DescendantsPort = {
    outspends: async (txids) => {
      asked.push(txids);
      return txids.map((txid) => Array.from({ length: outputs(txid) }, (_, vout) => {
        const spender = Object.keys(later).find((n) => later[Number(n)].from.some(([t, v]) => t === txid && v === vout));
        return spender ? { spent: true, txid: id(Number(spender)), vin: 0, status: { confirmed: false } } : { spent: false };
      }));
    },
    tx: async (txid) => {
      const { from, scripts = [THEIRS], fee = 10, locktime = 0, witness = ['30', '02'] } = later[Number(`0x${txid}`)];
      return { txid, fee, locktime, vin: from.map(([t, vout]) => ({ txid: t, vout, witness, prevout: { scriptpubkey_type: witness === REVEAL ? 'v1_p2tr' : 'v0_p2wpkh' } })), vout: scripts.map((scriptpubkey) => ({ scriptpubkey })) };
    },
    ...tamper,
  };
  return { asked, read: () => readDescendants(root, new Set([OWN]), port) };
}
const root = (...outputs: Array<[script: string, carriesNothing: boolean]>): ReplacedTransaction => ({ txid: ROOT, outputs: outputs.map(([script, carriesNothing]) => ({ script, carriesNothing })) });
const EMPTY = root([THEIRS, true], [THEIRS, true]);

describe('readDescendants', () => {
  it('none, and every generation with its fees, a transaction with two parents once', async () => {
    expect(await chain(EMPTY, {}).read()).toEqual({ ok: true, descendants: [], feeSats: 0 });
    const read = await chain(EMPTY, { 2: { from: [[ROOT, 0]], fee: 5 }, 3: { from: [[ROOT, 1]], fee: 7 }, 4: { from: [[id(2), 0], [id(3), 0]], fee: 11 } }).read();
    expect(read).toEqual({ ok: true, feeSats: 23, descendants: [{ txid: id(2), feeSats: 5 }, { txid: id(3), feeSats: 7 }, { txid: id(4), feeSats: 11 }] });
  });

  it.each([
    ['a reveal', { 2: { from: [[ROOT, 0]], witness: REVEAL } }, { reason: 'descendant-reveal', txid: id(2) }],
    ['a reveal in the second generation', { 2: { from: [[ROOT, 0]] }, 3: { from: [[id(2), 0]], witness: REVEAL } }, { reason: 'descendant-reveal', txid: id(3) }],
    ['a cat mint', { 2: { from: [[ROOT, 0]] }, 3: { from: [[id(2), 0]], locktime: 21 } }, { reason: 'descendant-mints-cat', txid: id(3) }],
    ['a spend of the wallet\'s output a later one paid', { 2: { from: [[ROOT, 0]], scripts: [THEIRS, OWN] }, 3: { from: [[id(2), 1]] } }, { reason: 'own-follow-up', txid: id(3) }],
    ['a coin from outside, spent on', { 2: { from: [[ROOT, 0], [id(99), 0]] }, 3: { from: [[id(2), 0]] } }, { reason: 'descendant-moves-asset', txid: id(3) }],
  ] as Array<[string, Record<number, Later>, object]>)('refuses %s', async (_, later, refusal) => {
    expect(await chain(EMPTY, later).read()).toEqual({ ok: false, refusal });
  });

  it('refuses a spend of an own output and of one that carries something, and allows the others', async () => {
    const mixed = root([THEIRS, true], [OWN, true], [THEIRS, false]);
    expect(await chain(mixed, { 2: { from: [[ROOT, 0]] } }).read()).toMatchObject({ ok: true });
    expect(await chain(mixed, { 2: { from: [[ROOT, 1]] } }).read()).toEqual({ ok: false, refusal: { reason: 'own-follow-up', txid: id(2) } });
    expect(await chain(mixed, { 2: { from: [[ROOT, 2]] } }).read()).toEqual({ ok: false, refusal: { reason: 'descendant-moves-asset', txid: id(2) } });
  });

  it('99 later transactions pass, 100 do not', async () => {
    const line = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i): [number, Later] => [i + 2, { from: [[i === 0 ? ROOT : id(i + 1), 0]] }]));
    expect(MAX_REPLACED_TRANSACTIONS).toBe(100);
    expect(await chain(EMPTY, line(99)).read()).toMatchObject({ ok: true, feeSats: 990 });
    expect(await chain(EMPTY, line(100)).read()).toEqual({ ok: false, refusal: { reason: 'too-many-replaced' } });
  });

  it('asks for at most 50 transactions at a time', async () => {
    const wide = root(...Array.from({ length: 60 }, (): [string, boolean] => [THEIRS, true]));
    const { asked, read } = chain(wide, Object.fromEntries(Array.from({ length: 60 }, (_, i): [number, Later] => [i + 2, { from: [[ROOT, i]] }])));
    expect(await read()).toMatchObject({ ok: true, feeSats: 600 });
    expect(asked.map((a) => a.length)).toEqual([1, 50, 10]);
  });

  it.each([
    ['no answer', { outspends: async () => { throw new Error('503'); } }],
    ['an empty list for a transaction it does not know', { outspends: async () => [[]] }],
    ['no list', { outspends: async () => ({}) }],
    ['a spend without a flag', { outspends: async () => [[{}, {}]] }],
    ['a confirmed spend', { outspends: async () => [[{ spent: true, txid: id(2), status: { confirmed: true } }, { spent: false }]] }],
    ['another transaction', { tx: async () => ({ txid: id(7), fee: 1, locktime: 0, vin: [], vout: [{ scriptpubkey: THEIRS }] }) }],
    ['one that spends none of these', { tx: async () => ({ txid: id(2), fee: 1, locktime: 0, vin: [{ txid: id(50), vout: 0 }], vout: [{ scriptpubkey: THEIRS }] }) }],
    ['no fee', { tx: async () => ({ txid: id(2), locktime: 0, vin: [{ txid: ROOT, vout: 0 }], vout: [{ scriptpubkey: THEIRS }] }) }],
    ['no inputs', { tx: async () => ({ txid: id(2), fee: 1, locktime: 0, vout: [{ scriptpubkey: THEIRS }] }) }],
    ['no outputs', { tx: async () => ({ txid: id(2), fee: 1, locktime: 0, vin: [{ txid: ROOT, vout: 0 }], vout: [] }) }],
  ] as Array<[string, Partial<DescendantsPort>]>)('unreadable: %s', async (_, tamper) => {
    expect(await chain(EMPTY, { 2: { from: [[ROOT, 0]] } }, tamper).read()).toMatchObject({ ok: false, refusal: { reason: 'descendants-unread' } });
  });
});
