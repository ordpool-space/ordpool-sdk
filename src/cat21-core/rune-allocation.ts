import { hex } from '@scure/base';

/**
 * Which output each rune on a transaction's inputs ends up on.
 *
 * Runes do not follow sats. This is a port of ord 0.27.0 (`ordinals/ord`,
 * commit 11e4cf059b7029597e8fc77c5ca892a4d5d8b937; cat21-ord carries the same
 * files): `crates/ordinals/src/runestone.rs`, `runestone/message.rs`, `varint.rs`,
 * `rune_id.rs` (the decoder) and `src/index/updater/rune_updater.rs`
 * `index_runes` (the allocation). The decoder keeps only what decides the
 * allocation: edicts, pointer, whether it is a cenotaph, and whether it mints
 * or etches.
 */

/** A rune's id: the block and the transaction index of its etching. */
export interface RuneIdParts {
  block: bigint;
  tx: bigint;
}

export interface RuneEdict {
  id: RuneIdParts;
  /** In the rune's smallest unit; 0 means all that is left. */
  amount: bigint;
  /** The output index; the number of outputs means every output that is not OP_RETURN. */
  output: number;
}

export type RunestoneReading =
  | { kind: 'none' }
  /** Malformed: every rune on the inputs is burned. */
  | { kind: 'cenotaph' }
  | { kind: 'runestone'; edicts: RuneEdict[]; pointer: number | null; mints: boolean; etches: boolean };

const U32 = 1n << 32n;
const U64 = 1n << 64n;
const U128 = 1n << 128n;

const OP_RETURN = 0x6a;
/** `Runestone::MAGIC_NUMBER`. */
const OP_PUSHNUM_13 = 0x5d;

const TAG = {
  body: 0n, flags: 2n, rune: 4n, premine: 6n, cap: 8n, amount: 10n, heightStart: 12n, heightEnd: 14n, offsetStart: 16n, offsetEnd: 18n, mint: 20n, pointer: 22n,
} as const;

type Instruction = { op: number } | { push: Uint8Array } | 'invalid';

/** rust-bitcoin's `Script::instructions`: OP_0 and every push opcode are data, a push past the end is an error and ends the script. */
function* instructionsOf(script: Uint8Array): Generator<Instruction> {
  let i = 0;
  while (i < script.length) {
    const op = script[i++];
    if (op > 0x4e) { yield { op }; continue; }
    let size = op;
    if (op >= 0x4c) {
      const lengthBytes = 1 << (op - 0x4c);
      if (i + lengthBytes > script.length) { yield 'invalid'; return; }
      size = 0;
      for (let b = 0; b < lengthBytes; b++) size += script[i + b] * 2 ** (8 * b);
      i += lengthBytes;
    }
    if (i + size > script.length) { yield 'invalid'; return; }
    yield { push: script.subarray(i, i + size) };
    i += size;
  }
}

/** `Runestone::payload`: the data of the first OP_RETURN OP_13 output; null without one, 'invalid' when it holds anything but pushes. */
function payloadOf(outputScripts: ReadonlyArray<string>): Uint8Array | 'invalid' | null {
  for (const script of outputScripts) {
    const [first, second, ...rest] = instructionsOf(hex.decode(script));
    const isOp = (x: Instruction | undefined, op: number) => x !== undefined && x !== 'invalid' && 'op' in x && x.op === op;
    if (!isOp(first, OP_RETURN) || !isOp(second, OP_PUSHNUM_13)) continue;
    const bytes: number[] = [];
    for (const x of rest) {
      if (x === 'invalid' || 'op' in x) return 'invalid';
      for (const b of x.push) bytes.push(b);
    }
    return Uint8Array.from(bytes);
  }
  return null;
}

/** `Runestone::integers`: LEB128 u128s; null when one is overlong, overflows or is unterminated. */
function integersOf(payload: Uint8Array): bigint[] | null {
  const integers: bigint[] = [];
  let n = 0n;
  let length = 0;
  for (const byte of payload) {
    if (length > 18 || (length === 18 && (byte & 0b0111_1100) !== 0)) return null;
    n |= BigInt(byte & 0x7f) << BigInt(7 * length);
    length += 1;
    if ((byte & 0x80) === 0) { integers.push(n); n = 0n; length = 0; }
  }
  return length === 0 ? integers : null;
}

/** `RuneId::next`: the id a delta leads to; null when it overflows or names a transaction in block 0. */
function nextId(id: RuneIdParts, block: bigint, tx: bigint): RuneIdParts | null {
  const next = { block: id.block + block, tx: block === 0n ? id.tx + tx : tx };
  if (next.block >= U64 || next.tx >= U32 || (next.block === 0n && next.tx > 0n)) return null;
  return next;
}

/** Decodes the runestone of a transaction with these output scripts (hex), as ord's `Runestone::decipher`. */
export function readRunestone(outputScripts: ReadonlyArray<string>): RunestoneReading {
  const payload = payloadOf(outputScripts);
  if (payload === null) return { kind: 'none' };
  const integers = payload === 'invalid' ? null : integersOf(payload);
  if (integers === null) return { kind: 'cenotaph' };

  const edicts: RuneEdict[] = [];
  const fields = new Map<bigint, bigint[]>();
  for (let i = 0; i < integers.length; i += 2) {
    const tag = integers[i];
    if (tag === TAG.body) {
      let id: RuneIdParts = { block: 0n, tx: 0n };
      for (let e = i + 1; e < integers.length; e += 4) {
        if (e + 4 > integers.length) return { kind: 'cenotaph' };
        const next = nextId(id, integers[e], integers[e + 1]);
        const output = integers[e + 3];
        if (next === null || output > BigInt(outputScripts.length)) return { kind: 'cenotaph' };
        id = next;
        edicts.push({ id, amount: integers[e + 2], output: Number(output) });
      }
      break;
    }
    if (i + 1 >= integers.length) return { kind: 'cenotaph' };
    fields.set(tag, [...(fields.get(tag) ?? []), integers[i + 1]]);
  }

  /** `Tag::take`: the first `count` values if there are that many and `valid` accepts them; otherwise they stay. */
  const take = (tag: bigint, count: number, valid: (...values: bigint[]) => boolean): bigint[] | null => {
    const values = fields.get(tag);
    if (!values || values.length < count || !valid(...values.slice(0, count))) return null;
    const taken = values.splice(0, count);
    if (values.length === 0) fields.delete(tag);
    return taken;
  };
  const any = () => true;
  const u64 = (v: bigint) => v < U64;

  let flags = take(TAG.flags, 1, any)?.[0] ?? 0n;
  const takeFlag = (bit: bigint): boolean => {
    const set = (flags & (1n << bit)) !== 0n;
    if (set) flags -= 1n << bit;
    return set;
  };
  const etches = takeFlag(0n);
  let supply = 0n;
  if (etches) {
    supply = take(TAG.premine, 1, any)?.[0] ?? 0n;
    take(TAG.rune, 1, any);
    if (takeFlag(1n)) {
      const cap = take(TAG.cap, 1, any)?.[0] ?? 0n;
      for (const tag of [TAG.heightStart, TAG.heightEnd, TAG.offsetStart, TAG.offsetEnd]) take(tag, 1, u64);
      supply += cap * (take(TAG.amount, 1, any)?.[0] ?? 0n);
    }
    takeFlag(2n);
  }
  const mints = take(TAG.mint, 2, (block, tx) => block < U64 && tx < U32 && !(block === 0n && tx > 0n)) !== null;
  const pointer = take(TAG.pointer, 1, (v) => v < BigInt(outputScripts.length))?.[0];
  // Odd tags are free to ignore, an even one left over is not.
  if (supply >= U128 || flags !== 0n || [...fields.keys()].some((tag) => tag % 2n === 0n)) return { kind: 'cenotaph' };
  return { kind: 'runestone', edicts, pointer: pointer === undefined ? null : Number(pointer), mints, etches };
}

/** Where one rune's balance goes: amounts by output index, and what is burned. */
export interface RuneAllocation {
  outputs: Array<{ vout: number; amount: bigint }>;
  burned: bigint;
}

/**
 * Allocates `balance` of the rune `id` (summed over all inputs) to the outputs
 * of a transaction, as ord's `index_runes`. Null when the runestone mints or
 * etches: what it adds to a balance is not known from the transaction alone.
 */
export function allocateRune(outputScripts: ReadonlyArray<string>, id: RuneIdParts, balance: bigint): RuneAllocation | null {
  const stone = readRunestone(outputScripts);
  if (stone.kind === 'cenotaph') return { outputs: [], burned: balance };
  if (stone.kind === 'runestone' && (stone.mints || stone.etches)) return null;
  const isOpReturn = (vout: number) => outputScripts[vout].startsWith('6a');
  const spendable = outputScripts.map((_, vout) => vout).filter((vout) => !isOpReturn(vout));
  const allocated = new Map<number, bigint>();
  let left = balance;
  const allocate = (vout: number, amount: bigint) => {
    if (amount === 0n) return;
    left -= amount;
    allocated.set(vout, (allocated.get(vout) ?? 0n) + amount);
  };
  const upTo = (amount: bigint) => (amount < left ? amount : left);

  for (const edict of stone.kind === 'runestone' ? stone.edicts : []) {
    if (edict.id.block !== id.block || edict.id.tx !== id.tx) continue;
    if (edict.output < outputScripts.length) {
      allocate(edict.output, edict.amount === 0n ? left : upTo(edict.amount));
    } else if (edict.amount === 0n && spendable.length > 0) {
      const share = left / BigInt(spendable.length);
      const remainder = left % BigInt(spendable.length);
      spendable.forEach((vout, i) => allocate(vout, BigInt(i) < remainder ? share + 1n : share));
    } else {
      for (const vout of spendable) allocate(vout, upTo(edict.amount));
    }
  }
  const rest = (stone.kind === 'runestone' ? stone.pointer : null) ?? spendable.at(0);
  if (rest !== undefined) allocate(rest, left);

  const all = [...allocated].map(([vout, amount]) => ({ vout, amount })).sort((a, b) => a.vout - b.vout);
  const outputs = all.filter((o) => !isOpReturn(o.vout));
  return { outputs, burned: balance - outputs.reduce((sum, o) => sum + o.amount, 0n) };
}
