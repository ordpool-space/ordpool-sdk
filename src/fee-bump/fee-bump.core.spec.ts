/**
 * @test-kind unit
 * Real:   previewFeeBump, executeFeeBump and everything below them; the transactions are built, signed and parsed for real
 * Faked:  the network: transactions, contents, later transactions and the wallet's coins come from a small world in memory
 * Proves: a replacement pays more without moving any asset, from an empty output of the wallet or from an added clean coin;
 *         on random transactions this holds when every sat is followed one by one; every refusal fires on its own case;
 *         nothing is signed when the replacement is no longer the one shown, and nothing is sent when another one was signed
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { AssetOnSat, CoinContent, RuneOnCoin } from '../cat21-core/asset-destinations.js';
import type { NamedAsset } from '../cat21-core/asset-names.js';
import { executeFeeBump, previewFeeBump, type FeeBumpPlan, type FeeBumpPreview } from './fee-bump.core.js';
import { FeeBumpChangedError, feeBumpRefusalSentence } from './fee-bump-refusal.js';
import { FOREIGN, NOTHING, ORD, PAY, paramsOf, scriptOf, World } from '../testing/fee-bump-world.js';

const named = (id: string, kind: NamedAsset['kind'] = 'inscription'): NamedAsset => ({ kind, id, name: id, link: null });
const on = (...at: Array<[id: string, offset: number | null]>): CoinContent => ({ ...NOTHING, known: true, onSats: at.map(([id, offset]): AssetOnSat => ({ asset: named(id), offset: offset === null ? null : BigInt(offset) })), runes: [], moreRareSats: false });
const RUNE: RuneOnCoin = { asset: named('RUNE', 'rune'), id: { block: 1n, tx: 1n }, amount: 10n };
const withRune: CoinContent = { known: true, onSats: [], runes: [RUNE], moreRareSats: false };

const planned = (p: FeeBumpPreview): FeeBumpPlan => { if (!p.ok) throw new Error(JSON.stringify(p.refusal)); return p; };
const refused = (p: FeeBumpPreview) => { if (p.ok) throw new Error(`not refused: ${p.way}`); return p.refusal; };
const parsed = (psbt: Uint8Array) => btc.Transaction.fromPSBT(psbt, { allowUnknownOutputs: true });
const outputsOf = (tx: btc.Transaction) => Array.from({ length: tx.outputsLength }, (_, i) => { const o = tx.getOutput(i); return [hex.encode(o.script ?? new Uint8Array()), Number(o.amount)]; });

/** A cat sent from the ordinals address, paid by a clean coin with change. */
function catTransfer(change = 90_000) {
  const w = new World();
  const cat = w.coin(546, 'ord', on(['cat', 0]));
  const fund = w.coin(546 + change);
  return { w, txid: w.send([cat, fund], [[FOREIGN.tr, 546], [PAY.address, change]], 21) };
}

describe('previewFeeBump', () => {
  it('the wallet\'s empty change pays; everything else is the same transaction', async () => {
    const { w, txid } = catTransfer();
    const p = planned(await previewFeeBump(paramsOf(txid), w.ports()));
    const tx = parsed(p.psbt);
    expect([p.way, p.feeSats.before, p.payingOutput.vout, p.payingOutput.address, p.addedCoin]).toEqual(['smaller-output', 546, 1, PAY.address, null]);
    expect(p.feeSats.after).toBe(Math.ceil(p.vsize * 20));
    expect(outputsOf(tx)).toEqual([[scriptOf(FOREIGN.tr), 546], [scriptOf(PAY.address), 90_000 + 546 - p.feeSats.after]]);
    expect([tx.lockTime, tx.getInput(0).sequence, tx.getInput(1).sequence]).toEqual([21, 0xfffffffd, 0xfffffffd]);
    expect(p.signers.map((s) => s.address)).toEqual([ORD.address, PAY.address]);
    expect(p.assets.map((a) => [a.asset.id, a.before, a.after])).toEqual(['cat', 'new'].map((id) => {
      const landing = { kind: 'output', vout: 0, position: 0n, script: scriptOf(FOREIGN.tr), address: FOREIGN.tr };
      return [id, landing, landing];
    }));
  });

  it('without change that can pay, the smallest clean confirmed coin joins last and its change goes last', async () => {
    const { w, txid } = catTransfer(600);
    w.free(4_000);
    w.free(30_000, on(['x', 5]));
    w.free(40_000, withRune);
    w.free(50_000, { ...NOTHING, known: true, onSats: [], runes: [], moreRareSats: true });
    w.free(60_000, NOTHING, false);
    const coin = w.free(70_000);
    w.free(80_000);
    const p = planned(await previewFeeBump(paramsOf(txid), w.ports()));
    const tx = parsed(p.psbt);
    expect([p.way, p.addedCoin]).toEqual(['added-coin', { txid: coin.txid, vout: 0, value: 70_000 }]);
    expect(hex.encode(tx.getInput(2).txid ?? new Uint8Array())).toBe(coin.txid);
    expect(outputsOf(tx)).toEqual([[scriptOf(FOREIGN.tr), 546], [scriptOf(PAY.address), 600], [scriptOf(PAY.address), 70_000 + 546 - p.feeSats.after]]);
    expect(p.payingOutput).toEqual({ vout: 2, address: PAY.address, before: 0, after: 70_000 + 546 - p.feeSats.after });
  });

  it('change that would fall below its dust limit does not pay; at the limit it does', async () => {
    const rich = catTransfer();
    const { feeSats } = planned(await previewFeeBump(paramsOf(rich.txid), rich.w.ports()));
    const extra = feeSats.after - feeSats.before;
    const at = catTransfer(extra + 294);
    expect(planned(await previewFeeBump(paramsOf(at.txid), at.w.ports())).payingOutput).toMatchObject({ vout: 1, after: 294 });
    const below = catTransfer(extra + 293);
    expect(refused(await previewFeeBump(paramsOf(below.txid), below.w.ports()))).toMatchObject({ reason: 'no-coin' });
  });

  it('an amount sent to another account of the wallet stays as entered; everything sent there pays from itself', async () => {
    const other = { address: FOREIGN.wpkh, publicKey: PAY.publicKey };
    const over = { ownAddresses: [PAY, ORD, other] };
    const w = new World();
    const amount = w.send([w.coin(91_000)], [[other.address, 90_000], [PAY.address, 600]]);
    expect(refused(await previewFeeBump(paramsOf(amount, over), w.ports()))).toMatchObject({ reason: 'no-coin' });
    w.free(20_000);
    expect(planned(await previewFeeBump(paramsOf(amount, over), w.ports()))).toMatchObject({ way: 'added-coin', payingOutput: { vout: 2, address: PAY.address } });
    const all = w.send([w.coin(91_000)], [[other.address, 90_000]]);
    expect(planned(await previewFeeBump(paramsOf(all, over), w.ports()))).toMatchObject({ way: 'smaller-output', payingOutput: { vout: 0, address: other.address } });
  });

  it('of two outputs that look like change neither is touched, because one may be an amount somebody entered', async () => {
    const w = new World();
    const txid = w.send([w.coin(91_000, 'ord'), w.coin(50_000)], [[ORD.address, 90_000], [PAY.address, 49_000]]);
    expect(refused(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ reason: 'no-coin' });
    w.free(20_000);
    expect(planned(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ way: 'added-coin', payingOutput: { vout: 2 } });
  });

  it('change that went back to the address of an input pays, also when that is not the payment address', async () => {
    const w = new World();
    const txid = w.send([w.coin(91_000, 'ord')], [[FOREIGN.wpkh, 1_000], [ORD.address, 89_000]]);
    expect(planned(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ way: 'smaller-output', payingOutput: { vout: 1, address: ORD.address } });
  });

  it('an output of the wallet with an asset never gets smaller', async () => {
    const w = new World();
    const txid = w.send([w.coin(50_000, 'pay', on(['a', 40_000]))], [[FOREIGN.wpkh, 1_000], [PAY.address, 48_500]]);
    expect(refused(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ reason: 'no-coin' });
    w.free(20_000);
    expect(planned(await previewFeeBump(paramsOf(txid), w.ports())).way).toBe('added-coin');
  });

  it('an empty output before an asset is left alone, because the asset would move', async () => {
    const w = new World();
    const txid = w.send([w.coin(50_000), w.coin(1_000, 'ord', on(['a', 0]))], [[PAY.address, 50_000], [FOREIGN.tr, 600]]);
    expect(refused(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ reason: 'no-coin' });
    w.free(20_000);
    expect(planned(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ way: 'added-coin', payingOutput: { vout: 2 } });
  });

  it('an asset in the old fee comes home on a change that holds it, and is refused without one', async () => {
    const make = () => {
      const w = new World();
      // Sat 9_900 of 10_000; the outputs take 9_000, so it is number 900 of the fee.
      return { w, txid: w.send([w.coin(10_000, 'pay', on(['a', 9_900]))], [[FOREIGN.wpkh, 9_000]]) };
    };
    const without = make();
    expect(refused(await previewFeeBump(paramsOf(without.txid), without.w.ports()))).toMatchObject({ reason: 'asset-lost', assets: [{ id: 'a' }] });
    const { w, txid } = make();
    // Pays the fee with change above dust, but that change ends before sat 900 of the old fee.
    const short = w.free(3_900);
    const big = w.free(9_000);
    const p = planned(await previewFeeBump(paramsOf(txid), w.ports()));
    expect(p.assets).toMatchObject([{ asset: { id: 'a' }, before: { kind: 'fee' }, after: { kind: 'output', vout: 1, position: 900n, address: PAY.address } }]);
    expect(short.value - (p.feeSats.after - p.feeSats.before)).toBeGreaterThan(294);
    expect(p.addedCoin?.txid).toBe(big.txid);
  });

  it('a rune keeps its output and amount; what would change with one more output is refused', async () => {
    const stone = (...n: number[]) => hex.encode(Uint8Array.from([0x6a, 0x5d, n.length, ...n]));
    const send = (script: string | null, change: number) => {
      const w = new World();
      w.free(50_000);
      return { w, txid: w.send([w.coin(546, 'ord', withRune), w.coin(1_546 + change)], [[FOREIGN.tr, 546], [PAY.address, change], ...(script ? [[script, 0] as [string, number]] : [])]) };
    };
    const kept = send(null, 600);
    expect(planned(await previewFeeBump(paramsOf(kept.txid), kept.w.ports()))).toMatchObject({ way: 'added-coin', assets: [{ before: { outputs: [{ vout: 0, amount: 10n }], burned: 0n }, after: { outputs: [{ vout: 0, amount: 10n }], burned: 0n } }] });
    // body, id 1:1, amount 0, output 3: the number of outputs, so every output shares it.
    const all = send(stone(0, 1, 1, 0, 3), 600);
    expect(refused(await previewFeeBump(paramsOf(all.txid), all.w.ports()))).toMatchObject({ reason: 'no-coin' });
    for (const script of [stone(22, 9), stone(20, 1, 20, 1)]) {
      const odd = send(script, 90_000);
      expect(refused(await previewFeeBump(paramsOf(odd.txid), odd.w.ports()))).toEqual({ reason: 'runestone' });
    }
  });

  it('a rune the waiting transaction burns is named, not burned again', async () => {
    const w = new World();
    // Pointer 1: the OP_RETURN output itself.
    const txid = w.send([w.coin(60_000, 'pay', withRune)], [[PAY.address, 59_000], [hex.encode(Uint8Array.from([0x6a, 0x5d, 2, 22, 1])), 0]]);
    expect(refused(await previewFeeBump(paramsOf(txid), w.ports()))).toEqual({ reason: 'asset-lost', assets: [RUNE.asset] });
  });

  it('a rune on the change keeps that change from paying', async () => {
    const w = new World();
    const txid = w.send([w.coin(60_000, 'pay', withRune)], [[PAY.address, 50_000]]);
    expect(refused(await previewFeeBump(paramsOf(txid), w.ports()))).toMatchObject({ reason: 'fee-too-low' });
    expect(refused(await previewFeeBump(paramsOf(txid, { feeRatePerVbyte: 200 }), w.ports()))).toMatchObject({ reason: 'no-coin' });
  });

  describe('refuses', () => {
    const of = async (w: World, txid: string, over: Parameters<typeof paramsOf>[1] = {}) => refused(await previewFeeBump(paramsOf(txid, over), w.ports()));

    it('a confirmed one, an unknown one, and a rate no fee field accepts', async () => {
      const { w, txid } = catTransfer();
      expect(await of(w, 'ab'.repeat(32))).toMatchObject({ reason: 'transaction-unread' });
      for (const feeRatePerVbyte of [0, Number.NaN, 1_001]) expect(await of(w, txid, { feeRatePerVbyte })).toEqual({ reason: 'fee-rate-invalid', feeRatePerVbyte });
      w.confirmed.add(txid);
      expect(await of(w, txid)).toEqual({ reason: 'already-confirmed' });
    });

    it('a rate below what the network replaces for, later transactions included, naming one that passes', async () => {
      const { w, txid } = catTransfer();
      const low = await of(w, txid, { feeRatePerVbyte: 2 });
      if (low.reason !== 'fee-too-low') throw new Error(low.reason);
      expect(low.minimumFeeSats).toBeGreaterThan(546);
      expect(planned(await previewFeeBump(paramsOf(txid, { feeRatePerVbyte: low.minimumFeeRatePerVbyte }), w.ports())).feeSats.after).toBeGreaterThanOrEqual(low.minimumFeeSats);
      const later = w.descendant(txid, [0], { fee: 50_000 });
      // Output 0 carries the cat, so its spend is refused before any fee is compared.
      expect(await of(w, txid)).toEqual({ reason: 'descendant-moves-asset', txid: later });
    });

    it('the fees of later transactions count into the least fee', async () => {
      const w = new World();
      const txid = w.send([w.coin(100_000)], [[FOREIGN.wpkh, 10_000], [PAY.address, 89_500]]);
      const later = w.descendant(txid, [0], { fee: 7_000 });
      const low = await of(w, txid);
      expect(low).toMatchObject({ reason: 'fee-too-low' });
      expect(low.reason === 'fee-too-low' && low.minimumFeeSats).toBeGreaterThan(7_500);
      expect(planned(await previewFeeBump(paramsOf(txid, { feeRatePerVbyte: 80 }), w.ports())).descendants).toEqual([{ txid: later, feeSats: 7_000 }]);
    });

    it('a coin that is not the wallet\'s, and one from an unconfirmed transaction', async () => {
      const w = new World();
      expect(await of(w, w.send([w.coin(50_000), w.coin(50_000, 'foreign')], [[PAY.address, 99_000]]))).toEqual({ reason: 'foreign-input' });
      expect(await of(w, w.send([w.coin(50_000), w.coin(50_000, 'pay', NOTHING, false)], [[PAY.address, 99_000]]))).toEqual({ reason: 'unconfirmed-input' });
    });

    it('content that is unknown, too much to follow, or without a position', async () => {
      const send = (content: CoinContent) => { const w = new World(); return { w, txid: w.send([w.coin(50_000, 'pay', content)], [[PAY.address, 49_000]]) }; };
      const cases: Array<[CoinContent, object]> = [
        [{ known: false, detail: 'timeout' }, { reason: 'content-unknown', detail: 'timeout' }],
        [{ known: true, onSats: [], runes: [], moreRareSats: true }, { reason: 'many-rare-sats' }],
        [on(['a', null]), { reason: 'position-unknown', assets: [named('a')] }],
      ];
      for (const [content, refusal] of cases) { const { w, txid } = send(content); expect(await of(w, txid)).toEqual(refusal); }
    });

    it('a coin that could have paid and could not be checked is not reported as missing', async () => {
      const { w, txid } = catTransfer(600);
      w.free(70_000, { known: false, detail: 'timeout' });
      expect(await of(w, txid)).toEqual({ reason: 'coins-unchecked', detail: 'timeout' });
    });

    it('what a website or an unknown source built, when an output could wait for a follow-up', async () => {
      const pays = (to: string) => { const w = new World(); return { w, txid: w.send([w.coin(100_000)], [[to, 10_000], [PAY.address, 89_000]]) }; };
      for (const origin of ['website', 'unknown'] as const) {
        for (const to of [FOREIGN.tr, FOREIGN.wsh, FOREIGN.sh]) { const { w, txid } = pays(to); expect(await of(w, txid, { origin })).toEqual({ reason: 'follow-up-possible' }); }
        for (const to of [FOREIGN.wpkh, FOREIGN.pkh, ORD.address]) { const { w, txid } = pays(to); expect(planned(await previewFeeBump(paramsOf(txid, { origin }), w.ports())).ok).toBe(true); }
      }
      for (const origin of ['wallet-dialog', 'wallet-agent'] as const) { const { w, txid } = pays(FOREIGN.tr); expect(planned(await previewFeeBump(paramsOf(txid, { origin }), w.ports())).ok).toBe(true); }
    });
  });

  it('150 random transactions: following every sat one by one, each asset ends where it was, or home from the fee', async () => {
    let seed = 21;
    const random = (n: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
    const ways: Record<string, number> = {};
    for (let round = 0; round < 150; round++) {
      const w = new World();
      const coins = Array.from({ length: 1 + random(3) }, (_, i) => {
        const value = 3_000 + random(6_000);
        return { value, assets: Array.from({ length: random(3) }, (_, k): [string, number] => [`${i}-${k}`, random(value)]) };
      });
      const total = coins.reduce((s, c) => s + c.value, 0);
      let left = total - 300 - random(700);
      const outputs: Array<[string, number]> = [];
      while (left > 600 && outputs.length < 4) {
        const value = outputs.length === 3 ? left : Math.min(left, 600 + random(5_000));
        outputs.push([[PAY.address, ORD.address, FOREIGN.wpkh, FOREIGN.tr][random(4)], value]);
        left -= value;
      }
      const txid = w.send(coins.map((c) => w.coin(c.value, random(2) ? 'pay' : 'ord', on(...c.assets))), outputs, random(2) ? 21 : 0);
      if (random(2)) w.free(3_000 + random(15_000));
      const p = await previewFeeBump(paramsOf(txid, { feeRatePerVbyte: 8 + random(8) }), w.ports());
      ways[p.ok ? p.way : p.refusal.reason] = (ways[p.ok ? p.way : p.refusal.reason] ?? 0) + 1;
      if (!p.ok) continue;

      // One pass over every sat: which output takes it, and as which one there.
      const lay = (values: number[]) => values.flatMap((v, vout) => Array.from({ length: v }, (_, at) => [vout, at]));
      const before = lay(outputs.map(([, v]) => v));
      const after = lay(outputsOf(parsed(p.psbt)).map(([, v]) => Number(v)));
      const starts = coins.map((_, i) => coins.slice(0, i).reduce((sum, c) => sum + c.value, 0));
      for (const sat of [0, ...coins.flatMap((c, i) => c.assets.map(([, offset]) => starts[i] + offset))]) {
        if (before[sat]) expect([round, sat, after[sat]]).toEqual([round, sat, before[sat]]);
        else if (coins.some((c, i) => c.assets.some(([, offset]) => starts[i] + offset === sat))) expect([round, sat, after[sat]?.[0]]).toEqual([round, sat, outputs.length]);
      }
    }
    // Each way and the refusals are met often enough to mean something.
    expect(ways['smaller-output']).toBeGreaterThan(10);
    expect(ways['added-coin']).toBeGreaterThan(10);
    expect(ways['no-coin']).toBeGreaterThan(10);
  });
});

describe('executeFeeBump', () => {
  it('signs and sends exactly what was shown', async () => {
    const { w, txid } = catTransfer();
    const shown = planned(await previewFeeBump(paramsOf(txid), w.ports()));
    const sent = await executeFeeBump(paramsOf(txid), w.ports(), shown);
    expect(sent).toEqual({ txid: btc.Transaction.fromRaw(hex.decode(w.sent[0])).id, channel: 'mempool', feeSats: shown.feeSats.after });
    expect(outputsOf(btc.Transaction.fromRaw(hex.decode(w.sent[0])))).toEqual(outputsOf(parsed(shown.psbt)));
  });

  it('a later transaction that appeared since stops it before signing, changed or refused', async () => {
    const make = () => { const w = new World(); return { w, txid: w.send([w.coin(100_000)], [[FOREIGN.wpkh, 10_000], [PAY.address, 89_500]]) }; };
    const run = async (after: (w: World, txid: string) => void) => {
      const { w, txid } = make();
      const params = paramsOf(txid, { feeRatePerVbyte: 80 });
      const shown = planned(await previewFeeBump(params, w.ports()));
      after(w, txid);
      let signed = 0;
      const ports = { ...w.ports(), sign: { sign: async () => { signed++; return { hex: '', weight: 0 }; } } };
      const error = await executeFeeBump(params, ports, shown).catch((e: Error) => e);
      expect([signed, w.sent]).toEqual([0, []]);
      return error;
    };
    expect(await run((w, txid) => { w.descendant(txid, [0]); })).toBeInstanceOf(FeeBumpChangedError);
    expect(await run((w, txid) => { w.descendant(txid, [1]); })).toMatchObject({ name: 'FeeBumpRefusedError', refusal: { reason: 'own-follow-up' } });
  });

  it('a different transaction from the signer is not sent', async () => {
    const { w, txid } = catTransfer();
    const ports = w.ports();
    const shown = planned(await previewFeeBump(paramsOf(txid), ports));
    const other = catTransfer(80_000);
    const foreign = other.w.raw.get(other.txid) ?? '';
    await expect(executeFeeBump(paramsOf(txid), { ...ports, sign: { sign: async () => ({ hex: foreign, weight: 0 }) } }, shown)).rejects.toThrow('a different transaction');
    expect(w.sent).toEqual([]);
  });
});

it('a refusal names its transaction, asset and amounts', () => {
  const NB = '\u00a0';
  expect(feeBumpRefusalSentence({ reason: 'own-follow-up', txid: 'abc' }).text).toBe('Your later transaction abc spends a coin from this one and would disappear with a higher fee here. Raise the fee of that later transaction instead.');
  expect(feeBumpRefusalSentence({ reason: 'no-coin', requiredSats: 1234 }).text).toContain(`at least${NB}1${NB}234${NB}sat.`);
  expect(feeBumpRefusalSentence({ reason: 'asset-lost', assets: Array.from({ length: 11 }, (_, i) => named(`i${i}`)) }).counts).toHaveLength(1);
});
