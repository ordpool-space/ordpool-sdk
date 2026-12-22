/**
 * @test-kind unit
 * Real:   readRunestone, allocateRune, ordpool-parser's runestone decoder (as the second opinion)
 * Faked:  nothing
 * Proves: the decoder answers ord's own test cases (all of `crates/ordinals/src/runestone.rs` at 0.27.0 but
 *         `runestone_size`, which measures only ord's encoder) as ord does and agrees with
 *         ordpool-parser on many random runestones, damaged ones included; the allocation follows `index_runes`: edicts first, "all
 *         outputs", the pointer, the first output that is not OP_RETURN, burns
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import { isRunestone, tryDecodeRunestone } from 'ordpool-parser';

import { allocateRune, readRunestone } from './rune-allocation.js';

const varint = (n: bigint): number[] => {
  const out: number[] = [];
  while (n >> 7n > 0n) { out.push(Number(n & 0x7fn) | 0x80); n >>= 7n; }
  return [...out, Number(n)];
};
const push = (bytes: number[]): number[] => {
  if (bytes.length === 0) return [0];
  if (bytes.length <= 75) return [bytes.length, ...bytes];
  if (bytes.length <= 255) return [0x4c, bytes.length, ...bytes];
  return [0x4d, bytes.length & 0xff, bytes.length >> 8, ...bytes];
};
const script = (...bytes: number[]) => hex.encode(Uint8Array.from(bytes));
const stone = (...integers: (number | bigint)[]) => script(0x6a, 0x5d, ...push(integers.flatMap((n) => varint(BigInt(n)))));
const P2WPKH = `0014${'11'.repeat(20)}`;
const P2TR = `5120${'22'.repeat(32)}`;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

const NONE = { kind: 'none' };
const CENOTAPH = { kind: 'cenotaph' };
const runestone = (over: object = {}) => ({ kind: 'runestone', edicts: [], pointer: null, mints: false, etches: false, ...over });
const EDICT = { edicts: [{ id: { block: 1n, tx: 1n }, amount: 2n, output: 0 }] };
const ETCHED = runestone({ ...EDICT, etches: true });

describe('readRunestone answers ord\'s own test cases', () => {
  it.each<[string, string[], object]>([
    ['decipher_returns_none_if_first_opcode_is_malformed', [script(4)], NONE],
    ['deciphering_transaction_with_no_outputs_returns_none', [], NONE],
    ['deciphering_transaction_with_non_op_return_output_returns_none', [script(0)], NONE],
    ['deciphering_transaction_with_bare_op_return_returns_none', [script(0x6a)], NONE],
    ['deciphering_transaction_with_non_matching_op_return_returns_none', [script(0x6a, 4, 0x46, 0x4f, 0x4f, 0x4f)], NONE],
    ['deciphering_valid_runestone_with_invalid_script_postfix_returns_invalid_payload', [script(0x6a, 0x5d, 4)], CENOTAPH],
    ['outputs_with_non_pushdata_opcodes_are_cenotaph', [script(0x6a, 0x5d, 0x69, 1, 0, 1, 1, 1, 1, 2, 2, 0), script(0x6a, 0x5d, 1, 0, 1, 1, 1, 2, 2, 3, 0)], CENOTAPH],
    ['pushnum_opcodes_in_runestone_produce_cenotaph', [script(0x6a, 0x5d, 0x51)], CENOTAPH],
    ['deciphering_empty_runestone_is_successful', [script(0x6a, 0x5d)], runestone()],
    ['invalid_input_scripts_are_skipped_when_searching_for_runestone', [script(0x6a, 9, 0x5d, 4), stone(20, 1, 20, 1)], runestone({ mints: true })],
    ['deciphering_non_empty_runestone_is_successful', [stone(0, 1, 1, 2, 0)], runestone(EDICT)],
    ['decipher_etching', [stone(2, 1, 0, 1, 1, 2, 0)], ETCHED],
    ['decipher_etching_with_rune', [stone(2, 1, 4, 4, 0, 1, 1, 2, 0)], ETCHED],
    ['terms_flag_without_etching_flag_produces_cenotaph', [stone(2, 2, 0, 0, 0, 0, 0)], CENOTAPH],
    ...[6, 4, 8, 10, 16, 18, 12, 14].map((tag) => [`recognized_fields_without_flag_produces_cenotaph, tag ${tag}`, [stone(tag, 0)], CENOTAPH] as [string, string[], object]),
    ...[8, 10, 16, 18, 12, 14].map((tag) => [`recognized_fields_without_flag_produces_cenotaph, etching without terms, tag ${tag}`, [stone(2, 1, tag, 0)], CENOTAPH] as [string, string[], object]),
    ['decipher_etching_with_term', [stone(2, 3, 18, 4, 0, 1, 1, 2, 0)], ETCHED],
    ['decipher_etching_with_amount', [stone(2, 3, 10, 4, 0, 1, 1, 2, 0)], ETCHED],
    ['invalid_varint_produces_cenotaph', [script(0x6a, 0x5d, 1, 128)], CENOTAPH],
    ['duplicate_even_tags_produce_cenotaph', [stone(2, 1, 4, 4, 4, 5, 0, 1, 1, 2, 0)], CENOTAPH],
    ['duplicate_odd_tags_are_ignored', [stone(2, 1, 1, 4, 1, 5, 0, 1, 1, 2, 0)], ETCHED],
    ['unrecognized_odd_tag_is_ignored', [stone(127, 100, 0, 1, 1, 2, 0)], runestone(EDICT)],
    ['runestone_with_unrecognized_even_tag_is_cenotaph', [stone(126, 0, 0, 1, 1, 2, 0)], CENOTAPH],
    ['runestone_with_unrecognized_flag_is_cenotaph', [stone(2, 1n << 127n, 0, 1, 1, 2, 0)], CENOTAPH],
    ['runestone_with_edict_id_with_zero_block_and_nonzero_tx_is_cenotaph', [stone(0, 0, 1, 2, 0)], CENOTAPH],
    ['runestone_with_overflowing_edict_id_delta_is_cenotaph, block', [stone(0, 1, 0, 0, 0, U64_MAX, 0, 0, 0)], CENOTAPH],
    ['runestone_with_overflowing_edict_id_delta_is_cenotaph, tx', [stone(0, 1, 1, 0, 0, 0, U64_MAX, 0, 0)], CENOTAPH],
    ['runestone_with_output_over_max_is_cenotaph', [stone(0, 1, 1, 2, 2)], CENOTAPH],
    ['tag_with_no_value_is_cenotaph', [stone(2, 1, 2)], CENOTAPH],
    ['trailing_integers_in_body_is_cenotaph, 1', [stone(0, 1, 1, 2, 0, 0)], CENOTAPH],
    ['trailing_integers_in_body_is_cenotaph, 2', [stone(0, 1, 1, 2, 0, 0, 0)], CENOTAPH],
    ['trailing_integers_in_body_is_cenotaph, 3', [stone(0, 1, 1, 2, 0, 0, 0, 0)], CENOTAPH],
    ['deciphering_runestone_with_truncated_varint_succeeds', [script(0x6a, 0x5d, 1, 128)], CENOTAPH],
    ['decipher_etching_with_divisibility', [stone(2, 1, 4, 4, 1, 5, 0, 1, 1, 2, 0)], ETCHED],
    ['divisibility_above_max_is_ignored', [stone(2, 1, 4, 4, 1, 39, 0, 1, 1, 2, 0)], ETCHED],
    ['decipher_etching_with_symbol', [stone(2, 1, 4, 4, 5, 97, 0, 1, 1, 2, 0)], ETCHED],
    ['decipher_etching_with_all_etching_tags', [stone(2, 7, 4, 4, 1, 1, 3, 5, 5, 97, 18, 2, 10, 3, 6, 8, 8, 9, 22, 0, 20, 1, 20, 1, 0, 1, 1, 2, 0)], runestone({ ...EDICT, etches: true, mints: true, pointer: 0 })],
    ['recognized_even_etching_fields_produce_cenotaph_if_etching_flag_is_not_set', [stone(4, 4)], CENOTAPH],
    ['decipher_etching_with_divisibility_and_symbol', [stone(2, 1, 4, 4, 1, 1, 5, 97, 0, 1, 1, 2, 0)], ETCHED],
    ['tag_values_are_not_parsed_as_tags', [stone(2, 1, 1, 0, 0, 1, 1, 2, 0)], ETCHED],
    ['runestone_may_contain_multiple_edicts', [stone(0, 1, 1, 2, 0, 0, 3, 5, 0)], runestone({ edicts: [...EDICT.edicts, { id: { block: 1n, tx: 4n }, amount: 5n, output: 0 }] })],
    ['runestones_with_invalid_rune_id_blocks_are_cenotaph', [stone(0, 1, 1, 2, 0, U128_MAX, 1, 0, 0)], CENOTAPH],
    ['runestones_with_invalid_rune_id_txs_are_cenotaph', [stone(0, 1, 1, 2, 0, 1, U128_MAX, 0, 0)], CENOTAPH],
    ['payload_pushes_are_concatenated', [script(0x6a, 0x5d, ...[2, 1, 1, 5, 0, 1, 1, 2, 0].flatMap((n) => [1, n]))], ETCHED],
    ['runestone_may_be_in_second_output', ['', stone(0, 1, 1, 2, 0)], runestone(EDICT)],
    ['runestone_may_be_after_non_matching_op_return', [script(0x6a, 3, 0x46, 0x4f, 0x4f), stone(0, 1, 1, 2, 0)], runestone(EDICT)],
    ['etching_with_term_greater_than_maximum_is_still_an_etching', [stone(2, 1, 18, U64_MAX + 1n)], CENOTAPH],
    ['encipher, default', [script(0x6a, 0x5d)], runestone()],
    // ord's case has one output and points an edict at output 1, "every output".
    ['encipher, every field', [stone(2, 7, 4, 9, 1, 7, 3, 10, 5, 64, 6, 8, 10, 14, 8, 11, 12, 12, 14, 13, 16, 15, 18, 16, 20, 17, 20, 18, 22, 0, 0, 2, 3, 1, 0, 3, 6, 4, 1)],
      runestone({ etches: true, mints: true, pointer: 0, edicts: [{ id: { block: 2n, tx: 3n }, amount: 1n, output: 0 }, { id: { block: 5n, tx: 6n }, amount: 4n, output: 1 }] })],
    ['encipher, a named etching', [stone(2, 1, 4, 3)], runestone({ etches: true })],
    ['encipher, an etching without a name', [stone(2, 1)], runestone({ etches: true })],
    ...[129, 130].map((n) => [`runestone_payloads_are_not_chunked, ${n} edicts in one push`, [stone(0, ...Array<number>(4 * n).fill(0))], runestone({ edicts: Array(n).fill({ id: { block: 0n, tx: 0n }, amount: 0n, output: 0 }) })] as [string, string[], object]),
    ['edict_output_greater_than_32_max_produces_cenotaph', [stone(0, 1, 1, 1, 1n << 32n)], CENOTAPH],
    ['partial_mint_produces_cenotaph', [stone(20, 1)], CENOTAPH],
    ['invalid_mint_produces_cenotaph', [stone(20, 0, 20, 1)], CENOTAPH],
    ['invalid_deadline_produces_cenotaph', [stone(18, U128_MAX)], CENOTAPH],
    ['invalid_default_output_produces_cenotaph, 1', [stone(22, 1)], CENOTAPH],
    ['invalid_default_output_produces_cenotaph, max', [stone(22, U128_MAX)], CENOTAPH],
    ['invalid_divisibility_does_not_produce_cenotaph', [stone(1, U128_MAX)], runestone()],
    ['min_and_max_runes_are_not_cenotaphs, min', [stone(2, 1, 4, 0)], runestone({ etches: true })],
    ['min_and_max_runes_are_not_cenotaphs, max', [stone(2, 1, 4, U128_MAX)], runestone({ etches: true })],
    ['invalid_spacers_does_not_produce_cenotaph', [stone(3, U128_MAX)], runestone()],
    ['invalid_symbol_does_not_produce_cenotaph', [stone(5, U128_MAX)], runestone()],
    ['invalid_term_produces_cenotaph', [stone(18, U128_MAX)], CENOTAPH],
    ['invalid_supply_produces_cenotaph, exactly the maximum is valid', [stone(2, 3, 8, 1, 10, U128_MAX)], runestone({ etches: true })],
    ['invalid_supply_produces_cenotaph, twice the maximum', [stone(2, 3, 8, 2, 10, U128_MAX)], CENOTAPH],
    ['invalid_supply_produces_cenotaph, one above', [stone(2, 3, 8, 2, 10, U128_MAX / 2n + 1n)], CENOTAPH],
    ['invalid_supply_produces_cenotaph, by the premine', [stone(2, 3, 6, 1, 8, 1, 10, U128_MAX)], CENOTAPH],
    ['invalid_scripts_in_op_returns_without_magic_number_are_ignored', [script(0x6a, 4)], NONE],
    ['invalid_scripts_in_op_returns_without_magic_number_are_ignored, a runestone follows', [script(0x6a, 4), script(0x6a, 0x5d)], runestone()],
    ['invalid_scripts_in_op_returns_with_magic_number_produce_cenotaph', [script(0x6a, 0x5d, 4)], CENOTAPH],
    ['symbol_above_max_is_ignored', [stone(2, 1, 5, 0x110000, 0, 1, 1, 2, 0)], ETCHED],
  ])('%s', (_name, scripts, expected) => {
    expect(readRunestone(scripts)).toEqual(expected);
  });

  it('all_pushdata_opcodes_are_valid', () => {
    for (let i = 0; i < 79; i++) {
      const data = i > 75 ? Array<number>(1 << (i - 76)).fill(0) : [...Array.from({ length: i }, (_, j) => (j % 2 === 0 ? 1 : 0)), ...(i % 2 === 1 ? [1, 1] : [])];
      expect({ i, read: readRunestone([script(0x6a, 0x5d, i, ...data)]) }).toEqual({ i, read: runestone() });
    }
  });

  it('all_non_pushdata_opcodes_are_invalid', () => {
    for (let i = 79; i <= 255; i++) expect({ i, read: readRunestone([script(0x6a, 0x5d, i)]) }).toEqual({ i, read: CENOTAPH });
  });

  it('a pointer counts only when it names an output, and one past the end is a cenotaph', () => {
    expect([readRunestone([P2TR, stone(22, 0)]), readRunestone([P2TR, stone(22, 2)])]).toEqual([runestone({ pointer: 0 }), CENOTAPH]);
  });

  it('a supply above u128 is a cenotaph', () => {
    expect(readRunestone([stone(2, 3, 8, (1n << 127n), 10, 2)])).toEqual(CENOTAPH);
  });
});

/** A small seeded generator (mulberry32), so a failing case can be run again. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('readRunestone against ordpool-parser', () => {
  it('both decoders agree on random runestones: valid, malformed and with damaged bytes', () => {
    const seed = 21;
    const next = random(seed);
    const below = (n: number) => Math.floor(next() * n);
    const pick = <T>(list: readonly T[]) => list[below(list.length)];
    const values = [0n, 1n, 2n, 3n, 7n, 100n, (1n << 32n) - 1n, 1n << 32n, U64_MAX, U64_MAX + 1n, (1n << 128n) - 1n];
    const tags = [1n, 2n, 3n, 4n, 5n, 6n, 8n, 10n, 12n, 14n, 16n, 18n, 20n, 22n, 126n, 127n];
    /** Cuts the end off, changes a byte after OP_RETURN OP_13, or appends one. */
    const damaged = (stoneHex: string): string => {
      const bytes = [...hex.decode(stoneHex)];
      const how = below(3);
      if (how === 0) return script(...bytes.slice(0, 2 + below(bytes.length - 1)));
      if (how === 1 && bytes.length > 2) bytes[2 + below(bytes.length - 2)] = below(256);
      else bytes.push(below(256));
      return script(...bytes);
    };
    const seen = { cenotaph: 0, runestone: 0 };
    for (let round = 0; round < 20_000; round++) {
      const integers: bigint[] = [];
      for (let f = below(4); f > 0; f--) integers.push(pick(tags), pick(values));
      if (below(3) === 0) integers.push(20n, BigInt(1 + below(5)), 20n, BigInt(below(5)));
      if (below(3) > 0) {
        integers.push(0n);
        for (let e = below(4); e > 0; e--) integers.push(BigInt(below(3)), BigInt(below(3)), pick(values), BigInt(below(5)));
      }
      if (below(10) === 0) integers.push(pick(values));
      const outputs = [P2TR, P2WPKH, below(4) === 0 ? damaged(stone(...integers)) : stone(...integers)].slice(below(3));
      const ours = readRunestone(outputs);
      const theirs = tryDecodeRunestone({ vout: outputs.map((scriptpubkey) => ({ scriptpubkey })) });
      if (theirs === null) throw new Error('ordpool-parser found no runestone');
      const expected = isRunestone(theirs)
        ? runestone({
          edicts: (theirs.edicts ?? []).map((e) => ({ id: { block: e.id.block, tx: BigInt(e.id.tx) }, amount: e.amount, output: e.output })),
          pointer: theirs.pointer ?? null, mints: theirs.mint !== undefined, etches: theirs.etching !== undefined,
        })
        : CENOTAPH;
      expect({ seed, round, outputs, read: ours }).toEqual({ seed, round, outputs, read: expected });
      if (ours.kind !== 'none') seen[ours.kind] += 1;
    }
    expect(Math.min(seen.cenotaph, seen.runestone)).toBeGreaterThan(1_000);
  });
});

describe('allocateRune', () => {
  const ID = { block: 1n, tx: 1n };
  const at = (...amounts: [number, bigint][]) => amounts.map(([vout, amount]) => ({ vout, amount }));
  it.each<[string, string[], bigint, object | null]>([
    ['no runestone: the first output that is not OP_RETURN', [script(0x6a, 1, 1), P2TR, P2WPKH], 10n, { outputs: at([1, 10n]), burned: 0n }],
    ['only OP_RETURN outputs: burned', [script(0x6a, 1, 1)], 10n, { outputs: [], burned: 10n }],
    ['a cenotaph burns everything', [P2TR, stone(126, 0)], 10n, { outputs: [], burned: 10n }],
    ['an edict takes its amount, the rest goes to the first output', [P2TR, P2WPKH, stone(0, 1, 1, 4, 1)], 10n, { outputs: at([0, 6n], [1, 4n]), burned: 0n }],
    ['an edict takes at most what is there', [P2TR, P2WPKH, stone(0, 1, 1, 40, 1)], 10n, { outputs: at([1, 10n]), burned: 0n }],
    ['amount 0 takes all that is left', [P2TR, P2WPKH, stone(0, 1, 1, 0, 1)], 10n, { outputs: at([1, 10n]), burned: 0n }],
    ['the rest follows the pointer', [P2TR, P2WPKH, stone(22, 1, 0, 1, 1, 4, 0)], 10n, { outputs: at([0, 4n], [1, 6n]), burned: 0n }],
    ['a pointer to an OP_RETURN burns the rest', [P2TR, stone(22, 1)], 10n, { outputs: [], burned: 10n }],
    ['an edict to an OP_RETURN burns its amount', [P2TR, stone(0, 1, 1, 4, 1)], 10n, { outputs: at([0, 6n]), burned: 4n }],
    ['all outputs, split: the remainder goes to the first ones', [P2TR, P2WPKH, P2TR, stone(0, 1, 1, 0, 4)], 11n, { outputs: at([0, 4n], [1, 4n], [2, 3n]), burned: 0n }],
    ['all outputs, an amount each, until nothing is left', [P2TR, P2WPKH, P2TR, stone(0, 1, 1, 4, 4)], 10n, { outputs: at([0, 4n], [1, 4n], [2, 2n]), burned: 0n }],
    ['an edict for another rune changes nothing', [P2TR, P2WPKH, stone(0, 1, 2, 4, 1)], 10n, { outputs: at([0, 10n]), burned: 0n }],
    ['a mint: not known', [P2TR, stone(20, 1, 20, 1)], 10n, null],
    ['an etching: not known', [P2TR, stone(2, 1)], 10n, null],
  ])('%s', (_name, scripts, balance, expected) => {
    expect(allocateRune(scripts, ID, balance)).toEqual(expected);
  });

  it('an output appended at the end turns "all outputs" into that one output', () => {
    const outputs = [P2TR, P2WPKH, stone(0, 1, 1, 0, 3)];
    expect([allocateRune(outputs, ID, 10n)?.outputs, allocateRune([...outputs, P2WPKH], ID, 10n)?.outputs]).toEqual([at([0, 5n], [1, 5n]), at([3, 10n])]);
  });
});
