/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator (candidateFees, setSelectedUtxo, mint), the commit / reveal
 *         builders, the watch-only (xpub) signer, broadcastCommitAndReveal, coinCardView
 * Faked:  getUtxos / scan (IO ports, in their declared types); the inscribe transport is
 *         recordingInscribeTransport; the person signing is a prompt that signs with the test key
 * Proves: seam test, load-bearing: the fee a coin card shows for an inscribe coin is the fee the
 *         signed commit plus reveal pay when that coin is the one spent, for a coin that gets
 *         change back and for one whose leftover is folded into the fee; a coin too small is
 *         unavailable at the rate. The card reads `candidateFees`, so this is the only place that
 *         ties the shown number to the signed bytes. The snapshot's figure for the resolved coin
 *         (`resolvedAbsorbedSubDustSats`) is the same over-rate figure as its row.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { coinCardView } from '../cat21-fee/coin-card.js';
import { outpointKey } from '../cat21-fee/candidate-fees.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { builderRefusal } from './inscribe-candidate-fees.js';
import { InscribeInputError } from './inscribe-errors.js';
import { InscribeMintOrchestrator, InscribeSnapshot } from './inscribe-mint-orchestrator.js';
import { unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { forgetOwnSpendsForTests } from '../cat21-core/own-spends.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const PAYMENT_PUB = secp256k1.getPublicKey(PAYMENT_PRIV, true);
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address as string;
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address as string;
const FEE_RATE = 5;

const wallet = {
  type: KnownOrdinalWalletType.xpub,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: hex.encode(PAYMENT_PUB),
};
const content = { source: { kind: 'file' as const, body: new TextEncoder().encode('fee seam'), contentType: 'text/plain' } };
const coin = (txidChar: string, value: number): TxnOutput => ({ txid: txidChar.repeat(64), vout: 0, status: { confirmed: true }, value });

function settled(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { queueMicrotask(() => unsub()); resolve(s); } });
  });
}

const signWithTestKey = async (unsigned: { base64: string }): Promise<string> => {
  const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
  psbt.signIdx(PAYMENT_PRIV, 0, [btc.SigHash.ALL]);
  psbt.finalize();
  return base64.encode(psbt.toPSBT(0));
};

const outputsSum = (tx: btc.Transaction): bigint => {
  let sum = 0n;
  for (let i = 0; i < tx.outputsLength; i++) sum += tx.getOutput(i).amount ?? 0n;
  return sum;
};

/** A page of its own each time: every coin of `utxos` is unspent on it. */
async function orchestratorWith(utxos: TxnOutput[]) {
  forgetOwnSpendsForTests();
  const transport = recordingInscribeTransport();
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => utxos,
    scan: { classify: async () => 'clean' },
    network: Network.Mainnet,
    fundingTopology: 'derive',
    transport,
  });
  await o.setWallet(wallet);
  o.setContent(content);
  o.setFeeRate(FEE_RATE);
  const snap = await settled(o, (s) => s.previewUpToDate === true && s.candidateFees.length === utxos.length);
  return { o, transport, snap };
}

/** The fee the signed pair pays: what the coin put in minus what the commit kept, plus the reveal's own fee. */
function signedFee(coinValue: number, commitHex: string, revealHex: string): number {
  const commit = btc.Transaction.fromRaw(hex.decode(commitHex));
  const reveal = btc.Transaction.fromRaw(hex.decode(revealHex));
  const commitFee = BigInt(coinValue) - outputsSum(commit);
  const revealFee = (commit.getOutput(0).amount ?? 0n) - outputsSum(reveal);
  return Number(commitFee + revealFee);
}

describe('inscribe candidateFees: the card fee is the signed fee', () => {
  it('for a coin with change and for one whose leftover goes to the miners', async () => {
    // The requirement at this rate, read from the orchestrator, sizes the fold coin.
    const probe = await orchestratorWith([coin('a', 100_000)]);
    const requirement = probe.snap.simulations[0].preview?.fundingRequirementSats ?? 0;
    expect(requirement).toBeGreaterThan(0);

    const withChange = coin('b', 100_000);
    const folds = coin('c', requirement + 100); // 100 sat leftover is under P2WPKH's dust floor
    const tooSmall = coin('d', 1_000);

    const results: Record<string, { card: string | null; row: unknown; signed: number | null; vsizeOver: number; preview: { snapshot: number | null; row: number | null } }> = {};
    for (const picked of [withChange, folds]) {
      const { o, transport, snap } = await orchestratorWith([withChange, folds, tooSmall]);
      const row = snap.candidateFees.find((f) => outpointKey(f) === outpointKey(picked));
      o.setSelectedUtxo(picked);
      const resolved = await settled(o, (s) => s.previewUpToDate === true && s.resolvedFundingUtxo?.txid === picked.txid);
      const preview = { snapshot: resolved.resolvedAbsorbedSubDustSats, row: row?.absorbedSubDustSats ?? null };
      await o.mint(signWithTestKey);
      const [commitHex, revealHex] = transport.submitted;
      const card = coinCardView({ ...picked, bucket: 'clean' }, {
        feeRate: FEE_RATE, recommendation: null, pickedOutpoint: outpointKey(picked), fee: row, fiat: null,
      }).feeLine;
      const signedVsize = btc.Transaction.fromRaw(hex.decode(commitHex)).vsize + btc.Transaction.fromRaw(hex.decode(revealHex)).vsize;
      results[picked.txid[0]] = {
        card,
        row: { final: row?.finalFeeSats, folded: (row?.absorbedSubDustSats ?? 0) > 0 },
        signed: signedFee(picked.value, commitHex, revealHex),
        vsizeOver: (row?.vsize ?? 0) - signedVsize,
        preview,
      };
    }

    const b = results['b'];
    const c = results['c'];
    expect({
      changeCoin: { matches: (b.row as { final: number }).final === b.signed, folded: (b.row as { folded: boolean }).folded },
      foldCoin: { matches: (c.row as { final: number }).final === c.signed, folded: (c.row as { folded: boolean }).folded },
    }).toEqual({ changeCoin: { matches: true, folded: false }, foldCoin: { matches: true, folded: true } });
    // The snapshot's figure for the resolved coin is the row's figure.
    expect({ b: b.preview.snapshot === b.preview.row, c: c.preview.snapshot === c.preview.row, cPositive: (c.preview.snapshot ?? 0) > 0 })
      .toEqual({ b: true, c: true, cPositive: true });
    // The row's vsize is both transactions measured with the longest signature:
    // never below the signed pair, and at most the one vbyte a shorter ECDSA
    // signature on the commit saves.
    for (const r of [b, c]) expect(r.vsizeOver >= 0 && r.vsizeOver <= 1).toBe(true);
    // The card's own text carries the signed number.
    expect(b.card).toBe(`Fee\u00a0${String(b.signed).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')}\u00a0sats`);
    expect(c.card?.startsWith(`Fee\u00a0${String(c.signed).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')}\u00a0sats, including\u00a0`)).toBe(true);
  });

  // 1000 sats cover the postage but not the fees, 400 sats not even the postage.
  it.each([1_000, 400])('a coin of %s sats is too small at the rate, with no fee', async (value) => {
    const { snap } = await orchestratorWith([coin('b', 100_000), coin('d', value)]);
    const row = snap.candidateFees.find((f) => f.txid === 'd'.repeat(64));
    expect(row).toEqual({
      txid: 'd'.repeat(64), vout: 0, finalFeeSats: null, vsize: null, absorbedSubDustSats: null, unavailableReason: null,
    });
    const card = coinCardView({ ...coin('d', value), bucket: 'clean' }, {
      feeRate: FEE_RATE, recommendation: null, pickedOutpoint: null, fee: row, fiat: null,
    });
    expect(JSON.stringify(card)).toContain('too small at');
  });
});

describe('builderRefusal', () => {
  it('a coin only too small at the rate carries no reason, so the card names the rate', () => {
    expect(builderRefusal(new InscribeInputError('insufficient-funds', 'dev', 'This coin holds 700 sats, which does not cover the inscription and its fees.'))).toEqual({});
  });

  it('any other refusal keeps the wording for the person, or the plain message', () => {
    expect(builderRefusal(new InscribeInputError('sat-offset-needs-padding', 'dev', 'This sat needs a second coin.')))
      .toEqual({ unavailableReason: 'This sat needs a second coin.', unavailableReasonParts: ['This sat needs a second coin.'] });
    expect(builderRefusal(new Error('unsupported script'))).toEqual({ unavailableReason: 'unsupported script' });
  });
});
