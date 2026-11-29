import { classifyCandidateFee, resolveCandidateFees, outpointKey } from './candidate-fees.js';

/**
 * A funding model with the two shapes every cat tx has: WITH a change output
 * (larger) and WITHOUT one (smaller, leftover absorbed into the fee). The
 * absorb is what makes the realised fee differ between coins, so the model
 * has to carry it or the test cannot see the property it exists to pin.
 */
const FIXED_OUTPUTS = 546;
const DUST_FLOOR = 546;
const WITH_CHANGE_VSIZE = 150;
const NO_CHANGE_VSIZE = 110;

function simulate(candidate: { value: number }, feeSats: number) {
  const leftover = candidate.value - FIXED_OUTPUTS - feeSats;
  return leftover >= DUST_FLOOR
    ? { vsize: WITH_CHANGE_VSIZE, finalFeeSats: feeSats }
    : { vsize: NO_CHANGE_VSIZE, finalFeeSats: feeSats + leftover };
}

const utxo = (value: number, vout = 0) => ({ txid: 'a'.repeat(64), vout, value });

function feesFor(values: number[]) {
  return resolveCandidateFees(
    values.map((v, i) => utxo(v, i)),
    {
      simulate,
      feeBudgetFor: (c) => c.value - FIXED_OUTPUTS,
      feeRatePerVbyte: 1,
    },
  );
}

describe('classifyCandidateFee', () => {
  const row = (finalFeeSats: number | null, absorbedSubDustSats: number | null) =>
    ({ txid: 'a'.repeat(64), vout: 0, finalFeeSats, vsize: 1, absorbedSubDustSats });

  it('reads the four states apart, and never collapses unknown into normal', () => {
    // The collapse is the one that matters: a consumer doing `?? 0` turns "I
    // cannot see the fold" into "there was no fold", which claims a number
    // nobody measured. That is why this reading is shared rather than derived
    // per surface.
    expect([
      classifyCandidateFee(row(770, 0)),
      classifyCandidateFee(row(954, 189)),
      classifyCandidateFee(row(1_445, null)),
      classifyCandidateFee(row(null, null)),
    ]).toEqual(['normal', 'overpay', 'overpay-unknown', 'unavailable']);
  });

  it('a HAND-BUILT row with a missing field is not read as paying the plain rate', () => {
    // A consumer whose flow has no candidateFees map assembles this from its
    // own simulation; a field it forgets arrives as undefined, not null. Under
    // a strict === null that row classifies `normal`, which claims a fold
    // nobody measured. The type cannot help here: the object came from
    // somewhere else.
    const handBuilt = { txid: 'a'.repeat(64), vout: 0, finalFeeSats: 1_445, vsize: 289 };
    expect(classifyCandidateFee(handBuilt as never)).toBe('overpay-unknown');

    const noFee = { txid: 'a'.repeat(64), vout: 0, vsize: null };
    expect(classifyCandidateFee(noFee as never)).toBe('unavailable');
  });

  it('an unfundable coin is unavailable whatever the fold says', () => {
    // finalFeeSats decides first: a null fee is not a fold question.
    expect(classifyCandidateFee(row(null, 42))).toBe('unavailable');
  });
});

describe('resolveCandidateFees', () => {
  it('charges each coin its own realised fee, not one figure for the pool', () => {
    // 100000 and 1200 both cover the spend, and they cost DIFFERENT amounts:
    // the roomy coin pays the with-change fee, the dust-cliff coin hands its
    // whole remaining budget to the miner because the change would be sub-dust.
    const [roomy, cliff] = feesFor([100_000, 1_200]);

    expect(roomy.finalFeeSats).toBe(WITH_CHANGE_VSIZE);
    expect(cliff.finalFeeSats).toBe(1_200 - FIXED_OUTPUTS);
    expect(cliff.finalFeeSats).toBeGreaterThan(roomy.finalFeeSats as number);
  });

  it('separates a coin that over-pays from one that cannot pay at all', () => {
    // Three distinct situations the picker must not collapse into two:
    //   roomy  - emits change, pays the rate, nothing folded
    //   cliff  - CAN fund, but its leftover is sub-dust and goes to the miner
    //   broke  - cannot meet the rate at any fee
    // A user can act on the middle one; lumping it with `broke` hides a usable
    // coin, and lumping it with `roomy` hides an over-pay.
    const [roomy, cliff, broke] = feesFor([100_000, 1_200, 600]);

    expect(roomy.absorbedSubDustSats).toBe(0);
    // The whole budget goes to the miners on the 110 vB no-change build; at
    // 1 sat/vB that size pays 110, so 544 of it is over the rate.
    expect(cliff.absorbedSubDustSats).toBe(1_200 - FIXED_OUTPUTS - NO_CHANGE_VSIZE);
    expect(broke.absorbedSubDustSats).toBeNull();
    expect(broke.finalFeeSats).toBeNull();
  });

  it('reports what goes to the miners over the rate, measured at the built size', () => {
    // A coin under the with-change fee, one whose change is one sat under the
    // dust floor, one whose change is exactly the floor, and one that pays the
    // no-change rate with nothing left over. This model's floor (546) is above
    // its with-change fee (150), so the first coin is folded too; the branch
    // that spends the whole budget on a no-change build is pinned on the real
    // builder in mint.core.spec.ts, where the floor (294) is below that fee.
    const noRoomForChange = FIXED_OUTPUTS + WITH_CHANGE_VSIZE - 1; // budget 149
    const oneUnderDust = FIXED_OUTPUTS + WITH_CHANGE_VSIZE + DUST_FLOOR - 1;
    const atDust = FIXED_OUTPUTS + WITH_CHANGE_VSIZE + DUST_FLOOR;
    const noChangeFloor = FIXED_OUTPUTS + NO_CHANGE_VSIZE;
    const rows = feesFor([noRoomForChange, oneUnderDust, atDust, noChangeFloor]);
    expect(rows.map((r) => ({ fee: r.finalFeeSats, vsize: r.vsize, overRate: r.absorbedSubDustSats }))).toEqual([
      { fee: 149, vsize: NO_CHANGE_VSIZE, overRate: 39 },
      { fee: 695, vsize: NO_CHANGE_VSIZE, overRate: 585 },
      { fee: 150, vsize: WITH_CHANGE_VSIZE, overRate: 0 },
      { fee: 110, vsize: NO_CHANGE_VSIZE, overRate: 0 },
    ]);
    expect(rows.map(classifyCandidateFee)).toEqual(['overpay', 'overpay', 'normal', 'normal']);
  });

  it('prices a no-change coin at its whole budget', () => {
    // 700 leaves 154 sats of budget: too little for a change output, enough to
    // clear the no-change size at 1 sat/vB. The fee is the whole 154.
    const [tight] = feesFor([700]);
    expect(tight.finalFeeSats).toBe(154);
    expect(tight.vsize).toBe(NO_CHANGE_VSIZE);
  });

  it('reports a coin that cannot meet the rate as unfundable, not as free', () => {
    // 600 leaves 54 sats against a 110 vB floor: no fee clears the rate.
    const [tooSmall] = feesFor([600]);
    expect(tooSmall.finalFeeSats).toBeNull();
    expect(tooSmall.vsize).toBeNull();
  });

  it('a coin the builder refuses is one unfundable ROW, not a failed pool', () => {
    // Pricing every coin means one coin the builder cannot handle would take
    // down the recommendation for every other coin, and a caller catching
    // around the whole computation then shows a disabled control with nothing
    // to explain it. The poison coin is reported unfundable; its neighbours
    // keep their real prices.
    const poison = utxo(2_000, 7);
    const rows = resolveCandidateFees([utxo(100_000, 0), poison, utxo(1_200, 1)], {
      simulate: (candidate, feeSats) => {
        if (candidate.vout === 7) throw new Error('builder refuses this script');
        return simulate(candidate, feeSats);
      },
      feeBudgetFor: (c) => c.value - FIXED_OUTPUTS,
      feeRatePerVbyte: 1,
    });

    expect(rows.map((r) => r.finalFeeSats)).toEqual([
      WITH_CHANGE_VSIZE,
      null,
      1_200 - FIXED_OUTPUTS,
    ]);
  });

  it('keeps the outpoint so a picker can key rows against the recommendation', () => {
    const rows = feesFor([100_000, 1_200]);
    expect(rows.map((r) => outpointKey(r))).toEqual([`${'a'.repeat(64)}:0`, `${'a'.repeat(64)}:1`]);
  });

  it('sizes the budget per coin, so a rich neighbour cannot make a poor coin look fundable', () => {
    // 600 sats cannot meet the rate on its own budget, and its verdict must not
    // change because a 100 000-sat coin sits beside it in the same pool. This is
    // the case that separates a per-candidate budget from a shared one: with the
    // pool's largest budget applied to every row, the 600-sat coin is accepted
    // and priced at 54 sats instead of being reported unfundable.
    const [rich, poor] = feesFor([100_000, 600]);
    expect(rich.finalFeeSats).toBe(WITH_CHANGE_VSIZE);
    expect(poor.finalFeeSats).toBeNull();
  });
});

describe('a builder throw is carried, not swallowed', () => {
  const candidate = { txid: 'a'.repeat(64), vout: 0, value: 50_000 };

  it('reports the builder message on the row and still yields ONE unfundable row', () => {
    const rows = resolveCandidateFees([candidate], {
      feeRatePerVbyte: 10,
      feeBudgetFor: () => 50_000,
      simulate: () => { throw new Error('missing transactionHex for a legacy input'); },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].finalFeeSats).toBeNull();
    expect(rows[0].unavailableReason).toContain('missing transactionHex');
  });

  it('leaves unavailableReason null when the coin was priced normally', () => {
    const rows = resolveCandidateFees([candidate], {
      feeRatePerVbyte: 10,
      feeBudgetFor: () => 50_000,
      simulate: (_c: typeof candidate, feeSats: number) => ({
        vsize: 150,
        finalFeeSats: feeSats,
        absorbedSubDustSats: 0,
      }),
    });
    expect(rows[0].unavailableReason ?? null).toBeNull();
  });
});
