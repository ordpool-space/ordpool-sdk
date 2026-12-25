import { FundingSelectionChangedError } from '../cat21-fee/funding-selection-changed-error.js';
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { changeDustFloor } from '../cat21-script/address-format.js';
import { CAT21_MINT_POSTAGE_SATS } from '../cat21-mint/cat21-mint.helper.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { BroadcastPort, ContentScanPort, CoreFundingUtxo, SignPort, UtxoClassification, UtxosPort } from './ports.js';
import { MintCoreParams, executeMint, simulateMint } from './mint.core.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { inscriptionOffFirstSatPort, OFF_FIRST_SAT_ID } from './cat-utxo-content.fixtures.js';

// Plain NODE unit test — no jsdom.

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
// A legacy P2PKH payer, whose change must clear 546 rather than segwit's 294.
const LEGACY_PAYMENT_ADDR = btc.p2pkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK).address!;

const coin = (id: string, value: number): CoreFundingUtxo => ({ txid: id.repeat(64).slice(0, 64), vout: 0, value });
/** A coin of the legacy payer with the transaction it comes from, which it is held against. */
const legacyCoin = (value: number): CoreFundingUtxo => ({ ...transactionPaying([{ script: btc.p2pkh(PAYMENT_PUB, btc.NETWORK).script, amount: BigInt(value) }]), vout: 0, value });
const op = (u: { txid: string; vout: number }) => `${u.txid}:${u.vout}`;

const params = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_ADDR,
  recipientAddress: ORDINALS_ADDR,
  feeRatePerVbyte: 10,
  ...over,
});

const utxosPort = (coins: CoreFundingUtxo[]): UtxosPort => ({ spendableUtxos: async () => coins });
const scanPort = (verdicts: Record<string, UtxoClassification> = {}): ContentScanPort => ({
  classify: async (outpoint) => verdicts[outpoint] ?? 'clean',
});
/**
 * A `has-assets` verdict that NAMES what it found, which is what a coin needs to
 * stand behind a notice. A bare `'has-assets'` blocks on every topology.
 */
const NAMED_DETAIL = { inscriptionIds: [OFF_FIRST_SAT_ID], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};
const NAMED: UtxoClassification = { verdict: 'has-assets', assets: NAMED_DETAIL };
const signPort = () => {
  const calls: Array<'all' | number[]> = [];
  return { calls, port: { sign: async (_p: Uint8Array, i: 'all' | number[]) => { calls.push(i); return { hex: 'mintsigned', weight: 500 }; } } as SignPort };
};
const broadcastPort = () => {
  const calls: string[] = [];
  return { calls, port: { broadcast: async (h: string) => { calls.push(h); return { txid: 'mint-txid', channel: 'mempool' as const }; } } as BroadcastPort };
};

describe('mint.core — simulateMint', () => {
  it('the picker grid prices change against the PER-ADDRESS dust floor, not a flat 546', async () => {
    // The grid is built here; the signed transaction is built by
    // cat21.service.helper, which passes getMinimumUtxoSize(paymentAddress).
    // A flat 546 here puts the two out of step across the band
    // [per-address floor, 546): the grid folds the leftover into the fee and
    // flags an over-pay while the broadcast transaction emits it as change.
    // bc1q is 294, so the band is 252 sats wide on any segwit payer.
    const LEFTOVER = 400; // inside [294, 546): kept by bc1q, dust to P2PKH.

    // Measure the coin size that leaves exactly LEFTOVER, rather than assuming
    // a vsize. The probe emits change under either floor, so its fee is the
    // same fee the band coin pays.
    const probeRow = async (paymentAddress: string, value: number) => {
      const sim = await simulateMint(
        params({ paymentAddress }),
        { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([paymentAddress === LEGACY_PAYMENT_ADDR ? legacyCoin(value) : coin('c', value)]), scan: scanPort() },
      );
      const row = sim.candidateFees[0];
      const fee = row.finalFeeSats;
      if (fee === null) throw new Error(`coin ${value} did not price on ${paymentAddress}`);
      return { fee, absorbed: row.absorbedSubDustSats, vsize: row.vsize };
    };

    const segwitProbe = await probeRow(PAYMENT_ADDR, 100_000);
    expect(segwitProbe.absorbed).toBe(0);
    const segwitBandCoin = segwitProbe.fee + CAT21_MINT_POSTAGE_SATS + LEFTOVER;

    const segwitBand = await probeRow(PAYMENT_ADDR, segwitBandCoin);
    expect(segwitBand.absorbed).toBe(0);
    expect(segwitBand.fee).toBe(segwitProbe.fee);

    // Control: a P2PKH payer's own floor IS 546, so the same leftover is dust
    // there. That is what makes this a per-address floor and not a lowered one.
    const legacyProbe = await probeRow(LEGACY_PAYMENT_ADDR, 100_000);
    const legacyBandCoin = legacyProbe.fee + CAT21_MINT_POSTAGE_SATS + LEFTOVER;
    const legacyBand = await probeRow(LEGACY_PAYMENT_ADDR, legacyBandCoin);
    // Folded: no change output, so the fee is over the rate by the leftover
    // plus what the missing change output would have cost at the rate.
    expect(legacyBand.absorbed).toBe(LEFTOVER + legacyProbe.fee - feeSatsAtRate(legacyBand.vsize ?? 0, 10));
    expect((legacyBand.absorbed ?? 0) > LEFTOVER).toBe(true);
    expect(changeDustFloor(LEGACY_PAYMENT_ADDR)).toBe(546);
    expect(changeDustFloor(PAYMENT_ADDR)).toBe(294);
  });

  it('reports what a coin pays over the rate when it gets no change output (real builder, 2 sat/vB)', async () => {
    // Sizes measured from the builder: the with-change fee from a roomy coin,
    // the no-change size from a coin with nothing left over.
    const rate = 2;
    const row = async (value: number) =>
      (await simulateMint(params({ feeRatePerVbyte: rate }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', value)]), scan: scanPort() })).candidateFees[0];
    const roomy = await row(100_000);
    const withChangeFee = roomy.finalFeeSats ?? 0;
    const floor = changeDustFloor(PAYMENT_ADDR);

    // Change 0: the with-change fee does not fit, so the whole budget is the fee.
    const noRoom = await row(CAT21_MINT_POSTAGE_SATS + withChangeFee - 1);
    // Change one sat under the dust floor: folded into the fee.
    const underDust = await row(CAT21_MINT_POSTAGE_SATS + withChangeFee + floor - 1);
    // Change at the dust floor: it comes back.
    const atDust = await row(CAT21_MINT_POSTAGE_SATS + withChangeFee + floor);

    const shape = (r: typeof roomy) => ({ fee: r.finalFeeSats, vsize: r.vsize, overRate: r.absorbedSubDustSats });
    expect([shape(noRoom), shape(underDust), shape(atDust)]).toEqual([
      { fee: withChangeFee - 1, vsize: noRoom.vsize, overRate: withChangeFee - 1 - feeSatsAtRate(noRoom.vsize ?? 0, rate) },
      { fee: withChangeFee + floor - 1, vsize: noRoom.vsize, overRate: withChangeFee + floor - 1 - feeSatsAtRate(noRoom.vsize ?? 0, rate) },
      { fee: withChangeFee, vsize: roomy.vsize, overRate: 0 },
    ]);
    // The measured numbers, so a builder change shows up here as a diff.
    expect({ withChangeFee, noChangeVsize: noRoom.vsize, overRate: [noRoom.absorbedSubDustSats, underDust.absorbedSubDustSats] })
      .toEqual({ withChangeFee: 306, noChangeVsize: 122, overRate: [61, 355] });
  });

  it('AUTO: a clean covering coin => ready with a positive fee', async () => {
    const clean = coin('c', 100_000);
    const sim = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([clean]), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.fundingUtxo?.txid).toBe(clean.txid);
    expect(sim.feeSats).toBeGreaterThan(0);
  });

  // Fee-estimator rates are fractional (0.85, 1.83, 3.51); 0.1 is Core's
  // minimum relay fee. The fee in sats is whole and never below vsize x rate,
  // so the effective rate never drops under the chosen one.
  it.each([0.1, 0.85, 1.5, 1.501, 3.51])('a fractional rate %s => a whole fee at or above vsize x rate', async (rate) => {
    const clean = coin('c', 100_000);
    const sim = await simulateMint(params({ feeRatePerVbyte: rate }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([clean]), scan: scanPort() });
    if (sim.vsize === null || sim.feeSats === null) throw new Error(`no measurement: ${sim.status}`);
    const milli = Math.round(rate * 1000);
    expect({
      status: sim.status,
      whole: Number.isInteger(sim.feeSats),
      coversRate: sim.feeSats * 1000 >= milli * sim.vsize,
      underOneSatOver: sim.feeSats * 1000 - milli * sim.vsize < 1000,
    }).toEqual({ status: 'ready', whole: true, coversRate: true, underOneSatOver: true });
  });

  // The coverage threshold at a fractional rate, on the one coin where rounding
  // decides: worth exactly the threshold rounded to the nearest sat, which is
  // one sat short of what the no-change mint must pay rounded up. That coin
  // cannot mint at the rate, so the answer is insufficient, not a pick.
  it('a coin one sat under the rounded-up threshold at a fractional rate is insufficient', async () => {
    const PROBE = coin('e', 100_000);
    // The no-change vsize, measured: at 1 sat/vB the threshold is 546 + vsize.
    const atOne = await simulateMint(params({ feeRatePerVbyte: 1 }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([PROBE]), scan: scanPort() });
    const vsize = atOne.fundingRequirementSats - 546;
    // A rate whose fee for that vsize lands below .5, so round-to-nearest is
    // one sat under rounding up. Found from the measured vsize, not assumed.
    let milli = 1_001;
    while ((milli * vsize) % 1000 === 0 || (milli * vsize) % 1000 >= 500) milli++;
    const rate = milli / 1000;
    const roundedUpFee = Math.floor((milli * vsize + 999) / 1000);
    const nearestFee = Math.round((milli * vsize) / 1000);
    expect(roundedUpFee - nearestFee).toBe(1);

    const short = coin('d', 546 + nearestFee);
    const sim = await simulateMint(params({ feeRatePerVbyte: rate }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([short]), scan: scanPort() });
    expect({ status: sim.status, requirementSats: sim.fundingRequirementSats, fundingUtxo: sim.fundingUtxo })
      .toEqual({ status: 'insufficient', requirementSats: 546 + roundedUpFee, fundingUtxo: null });
  });

  it('EXPERT-REQUIRED: only an asset coin covers', async () => {
    const asset = coin('d', 100_000);
    const sim = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: 'has-assets' }) });
    expect(sim.status).toBe('expert-required');
    expect(sim.fundingUtxo).toBeNull();
  });

  it('INSUFFICIENT: a coin too small for postage + fee', async () => {
    const sim = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 600)]), scan: scanPort() });
    expect(sim.status).toBe('insufficient');
  });

  it('mints a "danger-band" coin the old fixed-200 ceiling wrongly rejected', async () => {
    // value 2200 < the old coverage target (546 + 200*10 = 2546), so the fixed
    // vB ceiling reported insufficient — but the coin fits a real mint (the
    // with-change fee's leftover is sub-dust, so it settles as no-change/absorb).
    const small = coin('c', 2200);
    const sim = await simulateMint(params({ feeRatePerVbyte: 10 }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([small]), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.fundingUtxo?.txid).toBe(small.txid);
    // Real fee, and never more than the coin's spendable surplus (no over-charge).
    expect(sim.feeSats!).toBeGreaterThan(0);
    expect(sim.feeSats!).toBeLessThanOrEqual(2200 - 546);
  });

  it('a coin below the true no-change floor is still insufficient (no false-mint)', async () => {
    const sim = await simulateMint(params({ feeRatePerVbyte: 10 }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 1000)]), scan: scanPort() });
    expect(sim.status).toBe('insufficient');
  });
});

describe('mint.core — executeMint', () => {
  it('signs "all" and broadcasts', async () => {
    const sign = signPort();
    const broadcast = broadcastPort();
    const out = await executeMint(params(), {
      catUtxoContent: inscriptionOffFirstSatPort,
      utxos: utxosPort([coin('c', 100_000)]),
      scan: scanPort(),
      sign: sign.port,
      broadcast: broadcast.port,
    },
      { assetSpend: 'after-notice' });
    expect(out).toMatchObject({ txid: 'mint-txid', channel: 'mempool' });
    expect(out.feeSats).toBeGreaterThan(0);
    expect(sign.calls).toEqual(['all']);
    expect(broadcast.calls).toEqual(['mintsigned']);
  });

  it('EXPERT-REQUIRED: refuses, does not sign', async () => {
    const asset = coin('d', 100_000);
    const sign = signPort();
    const broadcast = broadcastPort();
    await expect(
      executeMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: 'has-assets' }), sign: sign.port, broadcast: broadcast.port }, { assetSpend: 'after-notice' }),
    ).rejects.toThrow(/Select a funding UTXO/);
    expect(sign.calls).toHaveLength(0);
  });

  it('EXPERT-REQUIRED on a separate-payment-address wallet when the only covering coin failed its scan', async () => {
    const unknown = coin('e', 100_000);
    const sign = signPort();
    const broadcast = broadcastPort();
    const failingScan: ContentScanPort = { classify: async () => { throw new Error('ord unreachable'); } };
    await expect(
      executeMint(params({ fundingTopology: 'separate-payment-address' }), {
        catUtxoContent: inscriptionOffFirstSatPort,
        utxos: utxosPort([unknown]), scan: failingScan, sign: sign.port, broadcast: broadcast.port,
      },
        { assetSpend: 'after-notice' }),
    ).rejects.toThrow('Select a funding UTXO (what the covering coins hold could not be checked)');
    expect(sign.calls).toEqual([]);
    expect(broadcast.calls).toEqual([]);
  });

  it('EXPERT-REQUIRED on a separate-payment-address wallet when the scan port answers a bare has-assets', async () => {
    // Seam: a consumer port that knows only yes-or-no. The notice would have
    // nothing to name, so the separate-address wallet blocks like a one-address
    // one, and the message says the assets could not be named.
    const asset = coin('d', 100_000);
    const sign = signPort();
    const broadcast = broadcastPort();
    const ports = { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: 'has-assets' }) };

    const sim = await simulateMint(params({ fundingTopology: 'separate-payment-address' }), ports);
    expect(sim.status).toBe('expert-required');
    expect(sim.fundingUtxo).toBeNull();
    expect(sim.recommendation.recommended?.txid).toBe(asset.txid);

    await expect(
      executeMint(params({ fundingTopology: 'separate-payment-address' }), {
        ...ports, sign: sign.port, broadcast: broadcast.port,
      },
        { assetSpend: 'after-notice' }),
    ).rejects.toThrow('Select a funding UTXO (the covering coins carry assets the scan could not name)');
    expect(sign.calls).toEqual([]);
    expect(broadcast.calls).toEqual([]);
  });

  it('a NAMED verdict through the same port proceeds behind the notice', async () => {
    // The other half of the seam above: same coin, same wallet, the port names
    // the inscription, and the mint goes out.
    const asset = coin('d', 100_000);
    const sign = signPort();
    const broadcast = broadcastPort();
    const out = await executeMint(params({ fundingTopology: 'separate-payment-address' }), {
      catUtxoContent: inscriptionOffFirstSatPort,
      utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: NAMED }), sign: sign.port, broadcast: broadcast.port,
    },
      { assetSpend: 'after-notice' });
    expect(out.txid).toBe('mint-txid');
    expect(broadcast.calls).toEqual(['mintsigned']);
  });

  it('EXPERT OVERRIDE: an explicit pick of the asset coin, shown with its assets, is honoured', async () => {
    const asset = coin('d', 100_000);
    const sign = signPort();
    const broadcast = broadcastPort();
    const out = await executeMint(params({ selectedFundingUtxo: { ...asset, bucket: 'assets' } }), {
      catUtxoContent: inscriptionOffFirstSatPort,
      utxos: utxosPort([asset]),
      scan: scanPort({ [op(asset)]: 'has-assets' }),
      sign: sign.port,
      broadcast: broadcast.port,
    },
      { assetSpend: 'after-notice' });
    expect(out.txid).toBe('mint-txid');
    expect(sign.calls).toHaveLength(1);
  });

  it('a pin shown as clean whose scan now finds assets is not spent: contents-changed, nothing signed', async () => {
    const asset = coin('d', 100_000);
    const sign = signPort();
    const err = await executeMint(params({ selectedFundingUtxo: asset }), {
      catUtxoContent: inscriptionOffFirstSatPort,
      utxos: utxosPort([asset]),
      scan: scanPort({ [op(asset)]: 'has-assets' }),
      sign: sign.port,
      broadcast: broadcastPort().port,
    },
      { assetSpend: 'after-notice' }).then(() => null, (e: unknown) => e);
    expect({ err: err instanceof FundingSelectionChangedError ? err.droppedSelection.reason : err, signed: sign.calls })
      .toEqual({ err: 'contents-changed', signed: [] });
  });
});

describe('mint.core — change-headroom coin selection (dust-cliff over-pay guard)', () => {
  const RATE = 10;
  const FIXED = 546; // CAT21_POSTAGE_SATS (no tip): the mint's fixed output value.

  // ABSOLUTE-value true-positive-control (NOT self-calibrated): cat21-indexer's
  // real regtest pool. A self-calibrated test (below) sizes its coins from the
  // internal fee F, so it stays consistent-by-construction and would pass even
  // if `withChangeVsize` were wrongly measured as the no-change size. This
  // pins the fix against fixed sats + a fixed rate: pre-fix (best-fit, no
  // preferred target) picks the 13689 dust-cliff coin (vsize 122, rate ~107.73);
  // the fix must pick a headroom coin (99301/100000) with rate == 100.
  it('REGRESSION {13689, 99301, 100000} @ rate 100: picks a headroom coin, not the 13689 dust-cliff', async () => {
    const utxos = [coin('a', 13689), coin('b', 99301), coin('c', 100000)];
    const sim = await simulateMint(params({ feeRatePerVbyte: 100 }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort(utxos), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.fundingUtxo?.value).not.toBe(13689);
    expect([99301, 100000]).toContain(sim.fundingUtxo?.value);
    expect(sim.vsize).toBe(153); // with-change (NOT the 122 no-change of the dust-cliff pick)
    expect(Math.abs(sim.feeSats! / sim.vsize! - 100)).toBeLessThan(1);
  });

  // Learn the with-change miner fee F = ceil(withChangeVsize * RATE) from a
  // large (headroom) coin, then build a coin whose budget lands in the
  // dust-cliff band [F, F + 546): its would-be change is sub-dust, so the
  // builder absorbs it into the fee → over-pay. A second coin has headroom.
  const learnF = async () => {
    const big = coin('a', 1_000_000);
    const s = await simulateMint(params({ feeRatePerVbyte: RATE }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([big]), scan: scanPort() });
    return s.feeSats!;
  };

  it('auto-picks the change-headroom coin so the realised fee-rate lands on the typed rate', async () => {
    const F = await learnF();
    const tight = coin('b', FIXED + F + 200); // budget F+200, in the dust-cliff band
    const headroom = coin('c', FIXED + F + 546 + 500); // budget clears the with-change fee + dust

    const sim = await simulateMint(params({ feeRatePerVbyte: RATE }), {
      catUtxoContent: inscriptionOffFirstSatPort,
      utxos: utxosPort([tight, headroom]),
      scan: scanPort(),
    });
    expect(sim.status).toBe('ready');
    // Best-fit-by-value alone would take the SMALLER `tight` coin; the headroom
    // bias must skip it for `headroom` so an above-dust change is emitted.
    expect(sim.fundingUtxo?.txid).toBe(headroom.txid);
    const realisedRate = sim.feeSats! / sim.vsize!;
    expect(Math.abs(realisedRate - RATE)).toBeLessThan(1); // the over-pay is gone
  });

  it('FALLBACK: a tight-only wallet still MINTS (never a false insufficient), even though it over-pays', async () => {
    const F = await learnF();
    const tight = coin('b', FIXED + F + 200);
    const sim = await simulateMint(params({ feeRatePerVbyte: RATE }), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([tight]), scan: scanPort() });
    expect(sim.status).toBe('ready'); // a doable mint is never rejected
    expect(sim.feeSats!).toBeGreaterThan(0);
    // This coin CANNOT avoid the over-pay (its sub-dust change is absorbed) —
    // proving the dust-cliff band is real and why the headroom pick matters.
    expect(sim.feeSats! / sim.vsize!).toBeGreaterThan(RATE);
  });
});

describe('mint.core — the pre-click preview is where a notice comes from', () => {
  // Consumers must be able to decide the CTA state BEFORE the user clicks.
  // simulateMint is that surface: it selects and prices without signing or
  // broadcasting, so the notice text and the button state come from the same
  // computation the execute path will later repeat.
  const dirtyOnly = () => {
    const asset = coin('d', 100_000);
    return { asset, ports: { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: NAMED }) } };
  };

  it('a separate-address wallet previews ASSET-NOTICE and gets a spendable coin', async () => {
    const { asset, ports } = dirtyOnly();
    const sim = await simulateMint(
      params({ fundingTopology: 'separate-payment-address' }),
      ports,
    );
    expect(sim.status).toBe('asset-notice');
    // A coin comes back, which is what lets the CTA stay enabled.
    expect(sim.fundingUtxo?.txid).toBe(asset.txid);
    expect(sim.recommendation.recommended?.bucket).toBe('assets');
  });

  it('a one-address wallet previews EXPERT-REQUIRED and gets no coin', async () => {
    const { ports } = dirtyOnly();
    const sim = await simulateMint(
      params({ fundingTopology: 'one-address-for-everything' }),
      ports,
    );
    expect(sim.status).toBe('expert-required');
    expect(sim.fundingUtxo).toBeNull();
    // The picker still needs something to recommend, so the coin is named even
    // though it is not handed over.
    expect(sim.recommendation.recommended?.bucket).toBe('assets');
  });

  it('omitting the topology previews the BLOCKING answer, which is what an agent gets', async () => {
    const { ports } = dirtyOnly();
    const sim = await simulateMint(params(), ports);
    expect(sim.status).toBe('expert-required');
    expect(sim.fundingUtxo).toBeNull();
  });

  it('a clean coin previews ready on either wallet, so the quiet path is unchanged', async () => {
    for (const fundingTopology of ['separate-payment-address', 'one-address-for-everything'] as const) {
      const clean = coin('c', 100_000);
      const sim = await simulateMint(
        params({ fundingTopology }),
        { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([clean]), scan: scanPort() },
      );
      expect(sim.status).toBe('ready');
      expect(sim.fundingUtxo?.txid).toBe(clean.txid);
    }
  });
});

describe('mint.core — a caller sizing a coin needs BOTH targets', () => {
  // Sizing from the requirement alone is working from half the rule: selection
  // prefers a candidate clearing the change-headroom target whenever any does,
  // so a coin between the two is fundable in principle and never selected.
  it('reports the feasibility target and the change-headroom target', async () => {
    const sim = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 100_000)]), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.fundingRequirementSats).toBeGreaterThan(0);
    // Headroom is strictly above feasibility: it adds a with-change fee and a
    // dust floor on top. If these ever collapse into one number, the gap that
    // silently excludes a coin has gone with it, and so has the reason to
    // expose two.
    expect(sim.fundingPreferredSats).toBeGreaterThan(sim.fundingRequirementSats);
    // The gap is at least the change output's own dust floor, and that floor is
    // the PAYMENT ADDRESS's rather than a flat constant. Asserting >= 546 here
    // passed by coincidence once the fee difference was added, so it pinned
    // nothing: compare against the address's real floor instead.
    expect(sim.fundingPreferredSats - sim.fundingRequirementSats)
      .toBeGreaterThanOrEqual(changeDustFloor(params().paymentAddress));
  });

  it('uses the payment address OWN dust floor, not a flat constant', async () => {
    // A legacy payment address needs 546 of change to be worth emitting; a
    // native-segwit one needs 294. If the headroom target hardcodes one number,
    // these two gaps are identical and the target disagrees with the builder,
    // which applies getMinimumUtxoSize(paymentAddress).
    const segwit = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 500_000)]), scan: scanPort() });
    const legacy = await simulateMint(
      params({ paymentAddress: LEGACY_PAYMENT_ADDR }),
      { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 500_000)]), scan: scanPort() },
    );
    const segwitGap = segwit.fundingPreferredSats - segwit.fundingRequirementSats;
    const legacyGap = legacy.fundingPreferredSats - legacy.fundingRequirementSats;
    expect(legacyGap).toBeGreaterThan(segwitGap);
    // At LEAST the floor difference. Not exactly it: a legacy change output is
    // also bigger, so the fee term moves too, and pinning an exact number here
    // would be pinning the vsize model rather than the dust floor.
    expect(legacyGap - segwitGap).toBeGreaterThanOrEqual(546 - 294);
  });

  it('a coin between the two targets funds a mint when nothing better exists', async () => {
    // Proves the gap is a PREFERENCE, not a floor: with no headroom candidate
    // the flow falls back and the in-between coin mints.
    const probe = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 100_000)]), scan: scanPort() });
    const between = Math.floor((probe.fundingRequirementSats + probe.fundingPreferredSats) / 2);
    const sim = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('d', between)]), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.fundingUtxo?.value).toBe(between);
  });

  it('but is SKIPPED when another coin clears headroom', async () => {
    const probe = await simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', 100_000)]), scan: scanPort() });
    const between = Math.floor((probe.fundingRequirementSats + probe.fundingPreferredSats) / 2);
    const clears = probe.fundingPreferredSats + 1_000;
    const sim = await simulateMint(
      params(),
      { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('d', between), coin('e', clears)]), scan: scanPort() },
    );
    // The smaller coin would win a plain best-fit. It loses because it cannot
    // leave an above-dust change, which is the whole reason both targets exist.
    expect(sim.fundingUtxo?.value).toBe(clears);
  });
});

describe('the asset verdict is about the COIN, not the wallet topology', () => {
  const dirty = coin('d', 100_000);
  const utxos = utxosPort([dirty]);
  const scan = scanPort({ [op(dirty)]: NAMED });

  it('an explicit pick of an asset coin reports asset-notice on BOTH topologies', async () => {
    // Measured before this: the same user action answered 'asset-notice' on a
    // separate-payment-address wallet and 'ready' on a one-address one,
    // because the verdict read the recommendation's topology-shaped status.
    // A consumer gating its notice on the status therefore hid the warning on
    // unisat, wizz, okx, binance and alby, which is where the SDK is strictest.
    for (const topology of ['separate-payment-address', 'one-address-for-everything'] as const) {
      const sim = await simulateMint(
        params({ fundingTopology: topology, selectedFundingUtxo: { ...dirty, bucket: 'assets', assets: NAMED_DETAIL } }),
        { catUtxoContent: inscriptionOffFirstSatPort, utxos, scan },
      );
      expect(sim.fundingUtxo?.txid).toBe(dirty.txid);
      expect(sim.status).toBe('asset-notice');
    }
  });

  it('asset-notice EXECUTES rather than blocking', async () => {
    // The money-path rule calls this an enabled CTA with a visible notice. The
    // guard used to demand 'ready', so the separate-address auto-pick, the one
    // topology the rule says to proceed on, could never be executed at all.
    const sign = signPort();
    const broadcast = broadcastPort();
    const out = await executeMint(
      params({ fundingTopology: 'separate-payment-address' }),
      { catUtxoContent: inscriptionOffFirstSatPort, utxos, scan, sign: sign.port, broadcast: broadcast.port },
      { assetSpend: 'after-notice' },
    );
    expect(out.txid).toBe('mint-txid');
    expect(broadcast.calls).toHaveLength(1);
  });

  it('a CLEAN pick still reports ready', async () => {
    const clean = coin('c', 100_000);
    const sim = await simulateMint(
      params({ fundingTopology: 'one-address-for-everything' }),
      { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([clean]), scan: scanPort() },
    );
    expect(sim.status).toBe('ready');
  });
});

describe('simulateMint: the spent coin carries what it pays over the rate', () => {
  it('the result, the coin\'s candidateFees row and the definition agree, for a coin with change and one that folds it', async () => {
    // Seam: a consumer reads the figure off the result for the coin it spends,
    // and the picker reads it off that coin's row. Both must be the one
    // definition, or the card and the summary disagree about the same coin.
    const run = (value: number) => simulateMint(params(), { catUtxoContent: inscriptionOffFirstSatPort, utxos: utxosPort([coin('c', value)]), scan: scanPort() });
    const roomy = await run(100_000);
    // Sized so the change would be one sat under the payment address's floor.
    const folds = await run(100_000 - (roomy.changeSats ?? 0) + changeDustFloor(PAYMENT_ADDR) - 1);
    const view = (r: typeof roomy) => ({
      result: r.absorbedSubDustSats,
      row: r.candidateFees[0]?.absorbedSubDustSats,
      definition: (r.feeSats ?? 0) - feeSatsAtRate(r.vsize ?? 0, 10),
    });
    const folded = view(folds).result ?? 0;
    expect({ roomy: view(roomy), folds: view(folds), foldPositive: folded > 0, changeBack: folds.changeSats }).toEqual({
      roomy: { result: 0, row: 0, definition: 0 },
      folds: { result: folded, row: folded, definition: folded },
      foldPositive: true,
      changeBack: 0,
    });
  });
});
