/**
 * @test-kind unit
 * Real:   assetDestinations, with the prevouts read by readPrevouts from built transactions
 * Faked:  nothing; the content of each coin is given
 * Proves: every asset gets the output and position its sat lands on, the fee, or its rune allocation; the new cat of a
 *         nLockTime-21 transaction is its own entry; what is not known is said, never guessed; and on random
 *         transactions the answer equals one found by moving every single sat
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { assetDestinations, NEW_CAT, type AssetOnSat, type ReadCoinContent, type DestinationInput, type RuneOnCoin } from './asset-destinations.js';
import type { NamedAsset } from './asset-names.js';
import { isReadPrevout, readPrevouts } from './read-prevouts.js';

const PAY = `0014${'11'.repeat(20)}`;
const ORD = `5120${'22'.repeat(32)}`;
const OP_RETURN = '6a0101';
const out = (value: number, script = PAY, address: string | null = null) => ({ value: BigInt(value), script, address });
const named = (id: string, kind: NamedAsset['kind'] = 'inscription'): NamedAsset => ({ kind, id, name: id, link: null });
const at = (id: string, offset: number | null): AssetOnSat => ({ asset: named(id), offset: offset === null ? null : BigInt(offset) });
const rune = (over: Partial<RuneOnCoin> = {}): RuneOnCoin => ({ asset: named('RUNE', 'rune'), id: { block: 1n, tx: 1n }, amount: 10n, ...over });
const has = (onSats: AssetOnSat[], runes: RuneOnCoin[] = [], moreRareSats = false): ReadCoinContent => ({ known: true, onSats, runes, moreRareSats });

async function coin(value: number, content: ReadCoinContent): Promise<DestinationInput> {
  const input = { txid: hex.decode('33'.repeat(32)), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xfffffffd };
  const raw = btc.RawTx.encode({ version: 2, segwitFlag: true, inputs: [input], outputs: [{ amount: BigInt(value), script: hex.decode(PAY) }], witnesses: [[new Uint8Array(64)]], lockTime: 0 });
  const [prevout] = await readPrevouts({ rawTransactionHex: async () => hex.encode(raw) }, [{ txid: btc.Transaction.fromRaw(raw).id, vout: 0 }]);
  if (!isReadPrevout(prevout)) throw new Error(prevout.detail);
  return { prevout, content };
}
const landings = (d: ReturnType<typeof assetDestinations>) => d.assets.map((a) => [a.asset.id, a.inputs, a.landing]);

describe('assetDestinations', () => {
  it('follows each sat over inputs and outputs, into the fee at the end', async () => {
    const d = assetDestinations({
      lockTime: 0,
      inputs: [await coin(1_000, has([at('a', 0), at('b', 999)])), await coin(1_000, has([at('c', 0), at('d', 499), at('e', 500)]))],
      outputs: [out(600, ORD, 'bc1pexample'), out(900)],
    });
    expect(landings(d)).toEqual([
      ['a', [0], { kind: 'output', vout: 0, position: 0n, script: ORD, address: 'bc1pexample' }],
      ['b', [0], { kind: 'output', vout: 1, position: 399n, script: PAY, address: null }],
      ['c', [1], { kind: 'output', vout: 1, position: 400n, script: PAY, address: null }],
      ['d', [1], { kind: 'output', vout: 1, position: 899n, script: PAY, address: null }],
      ['e', [1], { kind: 'fee' }],
    ]);
    expect(d.feeSats).toBe(500n);
  });

  it('an asset without a position has no known destination', async () => {
    const d = assetDestinations({ lockTime: 0, inputs: [await coin(1_000, has([at('a', null)]))], outputs: [out(900)] });
    expect(landings(d)).toEqual([['a', [0], { kind: 'unknown', reason: 'no-position' }]]);
  });

  it('nLockTime 21 mints a cat on the first sat; it is lost when no output takes a sat', async () => {
    const cat = async (outputs: ReturnType<typeof out>[], lockTime = 21) => landings(assetDestinations({ lockTime, inputs: [await coin(1_000, has([]))], outputs }));
    expect(await cat([out(0, OP_RETURN), out(600, ORD)])).toEqual([[NEW_CAT.id, [], { kind: 'output', vout: 1, position: 0n, script: ORD, address: null }]]);
    expect(await cat([out(0, OP_RETURN)])).toEqual([[NEW_CAT.id, [], { kind: 'fee' }]]);
    expect(await cat([out(600)], 20)).toEqual([]);
  });

  it('gives no answer for a coin whose rare sats were not all read', async () => {
    const inputs = [await coin(1_000, has([at('a', 0)], [], true))];
    expect(() => assetDestinations({ lockTime: 0, inputs, outputs: [out(900)] })).toThrow('input 0 carries more rare sats than were read');
  });

  describe('runes', () => {
    // OP_RETURN OP_13, one push of single-byte integers.
    const stone = (...n: number[]) => hex.encode(Uint8Array.from([0x6a, 0x5d, n.length, ...n]));
    const runeLandings = async (coins: RuneOnCoin[][], ...outputs: string[]) => landings(assetDestinations({
      lockTime: 0,
      inputs: await Promise.all(coins.map((runes) => coin(1_000, has([], runes)))),
      outputs: outputs.map((script) => out(script.startsWith('6a') ? 0 : 500, script)),
    }));
    const to = (vout: number, script: string, amount: bigint | null) => ({ vout, script, address: null, amount });

    it('do not follow sats: without a runestone all inputs\' balance goes to the first output that is not OP_RETURN', async () => {
      expect(await runeLandings([[rune()], [rune({ amount: 5n })]], OP_RETURN, ORD, PAY)).toEqual([['RUNE', [0, 1], { kind: 'rune', outputs: [to(1, ORD, 15n)], burned: 0n }]]);
    });
    it('follow the edicts of the runestone, over the balance of all inputs', async () => {
      expect(await runeLandings([[rune()], [rune({ amount: 5n, id: null })]], ORD, PAY, stone(0, 1, 1, 12, 1)))
        .toEqual([['RUNE', [0, 1], { kind: 'rune', outputs: [to(0, ORD, 3n), to(1, PAY, 12n)], burned: 0n }]]);
    });
    it('are burned by a cenotaph', async () => {
      expect(await runeLandings([[rune()]], ORD, stone(126, 0))).toEqual([['RUNE', [0], { kind: 'rune', outputs: [], burned: 10n }]]);
      expect(await runeLandings([[rune({ amount: null })]], ORD, stone(126, 0))).toEqual([['RUNE', [0], { kind: 'rune', outputs: [], burned: null }]]);
    });
    it('an amount that is not known matters only when edicts split the balance', async () => {
      expect(await runeLandings([[rune({ amount: null, id: null })]], ORD, PAY)).toEqual([['RUNE', [0], { kind: 'rune', outputs: [to(0, ORD, null)], burned: 0n }]]);
      expect(await runeLandings([[rune({ amount: null })]], ORD, stone(0, 1, 1, 2, 0))).toEqual([['RUNE', [0], { kind: 'unknown', reason: 'rune-not-read' }]]);
      expect(await runeLandings([[rune({ id: null })]], ORD, stone(0, 1, 1, 2, 0))).toEqual([['RUNE', [0], { kind: 'unknown', reason: 'rune-not-read' }]]);
    });
    it('a runestone that mints leaves the destination unknown', async () => {
      expect(await runeLandings([[rune()]], ORD, stone(20, 1, 20, 1))).toEqual([['RUNE', [0], { kind: 'unknown', reason: 'runestone-mints' }]]);
    });
  });

  it('equals moving every single sat, on random transactions', async () => {
    let state = 21;
    const below = (n: number) => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((state / 2_147_483_648) * n); };
    const kinds = { output: 0, fee: 0 };
    for (let round = 0; round < 300; round++) {
      const values = Array.from({ length: 1 + below(4) }, () => 1 + below(40));
      const inputs = await Promise.all(values.map((v, i) => coin(v, has(Array.from({ length: below(4) }, (_, a) => at(`${i}/${a}`, below(v)))))));
      let left = values.reduce((a, b) => a + b, 0);
      const outputs = Array.from({ length: 1 + below(4) }, () => { const v = below(left + 1); left -= v; return out(v); });
      // Every sat of the inputs, tagged with where it came from, dealt out one by one.
      const sats = values.flatMap((v, i) => Array.from({ length: v }, (_, offset) => `${i}:${offset}`));
      const dealt = new Map<string, [number, number]>();
      outputs.forEach((o, vout) => { for (let p = 0; p < Number(o.value); p++) dealt.set(sats.shift() ?? 'none', [vout, p]); });
      const expected = inputs.flatMap(({ content }, i) => (content.known ? content.onSats : []).map((a) => [a.asset.id, dealt.get(`${i}:${a.offset}`) ?? 'fee']));
      const got = assetDestinations({ lockTime: 0, inputs, outputs }).assets.map(({ asset, landing }) => {
        if (landing.kind === 'output') { kinds.output += 1; return [asset.id, [landing.vout, Number(landing.position)]]; }
        kinds.fee += 1;
        return [asset.id, landing.kind];
      });
      expect({ round, values, got }).toEqual({ round, values, got: expected });
    }
    expect(Math.min(kinds.output, kinds.fee)).toBeGreaterThan(100);
  });
});
