import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1';

import { getDummyKeypair } from '../cat21-fee/dummy-keypair.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { resolveCatTxFee } from '../cat21-fee/resolve-cat-tx-fee.helper.js';
import { Network, toScureNetwork } from '../network.js';
import type { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

import { buildInscribeCommitPsbt, resolveInscribePostage, type InscribeCommitArgs, type InscribeCommitResult } from './inscription-commit.helper.js';
import { buildInscriptionEnvelope, type OrdEnvelopeField } from './inscription-envelope.js';
import { buildInscribeRevealTx, deriveRevealPubkeyXonly } from './inscription-reveal.helper.js';
import { vsizeWithMaxSignatures } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { RevealBreakdown, revealBreakdown } from './reveal-breakdown.js';
import { failInscribe } from './inscribe-errors.js';

/**
 * Layer-3 fee simulation for the inscribe commit + reveal pair.
 *
 * The two transactions pay independent fees at the same `feeRate`:
 *
 *   commit_fee = ceil(commitVsize × feeRate)
 *   reveal_fee = ceil(revealVsize × feeRate)
 *
 * The reveal's vsize is **deterministic given the envelope and
 * the tip presence** (input = commit output; outputs = recipient
 * at postage + optional tip at `tip.value`; witness = envelope
 * script + Schnorr sig + control block) so we compute it once via
 * a one-shot simulation. The commit's vsize depends on whether the
 * change output crosses the dust limit at the resolved fee, so we
 * resolve the commit fee guess-free via `resolveCatTxFee` (it
 * measures the with-change + no-change forms from real builds),
 * passing `revealFeeReserveSats = reveal_fee`.
 *
 * Net cost: 1 reveal simulation + a few commit simulations.
 *
 * Universal fee strategy that matches every inscriber in the
 * verified OSS catalog (ord client, micro-ordinals examples,
 * ordit-sdk, 0xFlicker, LaserEyes — see
 * OSS-INSCRIBERS.md). No zero-fee tricks, no CPFP magic; the
 * atomicity story is `submitpackage` at broadcast time, which
 * handles its own package-feerate math.
 */

export interface SimulateInscribeFeesArgs {
  /** Postage for the inscription output. Default 546; see `resolveInscribePostage`. */
  postageSats?: number;
  /** sat/vB fee rate of the reveal, and of the commit unless `commitFeeRatePerVbyte` is set. */
  feeRatePerVbyte: number;
  /** sat/vB fee rate of the commit, ord's `--commit-fee-rate`. Default `feeRatePerVbyte`. */
  commitFeeRatePerVbyte?: number;
  /** Inscription body bytes. Shape-determines reveal vsize. */
  body?: Uint8Array;
  /**
   * A prebuilt reveal tapscript (e.g. a batch's, from
   * `buildBatchInscriptionScript`), used instead of building one envelope
   * from `body` / `contentType` / `envelopeFields`.
   */
  envelopeScript?: Uint8Array;
  /**
   * The reveal's inscription outputs, replacing the single
   * `recipientAddress` output at `postageSats`; the commit then funds their
   * sum. See `InscribeRevealArgs.inscriptionOutputs`.
   */
  inscriptionOutputs?: ReadonlyArray<{ address: string; value: number }>;
  /**
   * Measure the reveal's vsize and weight for a commit output, instead of
   * building the single-input reveal. A reveal that also spends parent
   * inscriptions passes its own builder's measurement here.
   */
  measureReveal?: (commit: {
    outputScript: Uint8Array;
    taproot: InscribeCommitResult['taproot'];
  }) => { revealVsize: number; revealWeight: number };
  /** MIME type encoded into the envelope. */
  contentType?: string;
  /** Optional extra envelope fields (parent, metaprotocol, metadata...). */
  envelopeFields?: ReadonlyArray<OrdEnvelopeField>;
  /**
   * Tag push-encoding choice. Threads to `buildInscriptionEnvelope`
   * so the simulated reveal vsize matches the encoding the real
   * commit will use (pushnum saves 1 byte per tag). Default false.
   */
  minimalTagPush?: boolean;
  /**
   * Funding-input shape — the same `InscribeFundingInput` the commit
   * helper consumes. The Layer-2 adapter produces this.
   */
  fundingInput: InscribeCommitArgs['fundingInput'];
  /** Where the user's change returns to. */
  senderChangeAddress: string;
  /** Where the inscription lands. Required unless `inscriptionOutputs` is given. */
  recipientAddress?: string;
  /**
   * 32-byte x-only ephemeral pubkey used as the taproot internal key
   * AND embedded in the envelope's `<pubkey> CHECKSIG` prefix. Real
   * orchestrator passes the freshly-generated key; specs may pass a
   * deterministic dummy because vsizes don't depend on key bytes.
   */
  ephemeralPubkeyXonly: Uint8Array;
  /**
   * Optional reveal-tx tip output. Threads through to the reveal
   * vsize estimate (extra output bytes) AND the commit's
   * `tipValueSats` so the commit funds postage + revealFee + tip.
   */
  tip?: { address: string; value: number };
  /**
   * Wallet whose signature topology drives the commit's funding-
   * input sequence. Threaded through to `buildInscribeCommitPsbt`.
   * Optional; defaults to the safer non-RBF sequence when omitted.
   */
  walletType?: KnownOrdinalWalletType;
  /** Per-address-type dust limit for the commit change. */
  changeDustLimitSats?: number;
  /** See `InscribeCommitArgs.satOffset`: the padding output is part of the commit being measured. */
  satOffset?: number;
  /** See `InscribeCommitArgs.commitPostageSats`. */
  commitPostageSats?: number;
  /** See `InscribeCommitArgs.satSource`: the UTXO holding the chosen sat. */
  satSource?: InscribeCommitArgs['satSource'];
  /** See `InscribeCommitArgs.paddingInput`, in its simulation (dummy-keyed) form. */
  paddingInput?: InscribeCommitArgs['paddingInput'];
  network: Network;
}

export interface SimulateInscribeFeesResult {
  /** Final commit-tx fee in sats. */
  commitFeeSats: number;
  /** Final reveal-tx fee in sats. */
  revealFeeSats: number;
  /** commitFeeSats + revealFeeSats. The "total fee burden" for UI display. */
  totalFeeSats: number;
  /** Commit vsize at final fee. */
  commitVsize: number;
  /** Reveal vsize (deterministic given the envelope). */
  revealVsize: number;
  /**
   * Reveal weight in weight units, the number Core's `MAX_STANDARD_TX_WEIGHT`
   * (400,000) is checked against. Not `4 x revealVsize`: vsize rounds up.
   */
  revealWeight: number;
  /** What each part of each inscription costs in the reveal; the parts sum to the reveal's weight, vsize and fee. */
  revealBreakdown: RevealBreakdown;
  /**
   * The commit's change output in sats, 0 when the leftover is below the
   * payment address's dust floor and goes to the miners instead
   * (`commitAbsorbedSubDustSats` then says how much).
   */
  commitChangeSats: number;
  /** commitVsize + revealVsize. Useful for package-feerate math. */
  combinedVsize: number;
  /**
   * Amount the commit output 0 holds = postage + revealFeeSats +
   * (tip.value ?? 0) — sized to fund the reveal's recipient
   * + optional tip + miner fee in one P2TR output.
   */
  commitOutputValueSats: number;
  /** Total sats the funding UTXO must cover: commitOutputValueSats + commitFeeSats. */
  fundingRequirementSats: number;
  /**
   * Of `commitFeeSats`, how many sats were would-be commit CHANGE folded into
   * the miner fee because they fell below the dust floor. `0` means the commit
   * emits change and pays the requested rate.
   *
   * Present because a coin in the dust-cliff band is USABLE and over-paying,
   * which is a different situation from one that cannot fund the inscription
   * and the only one of the two a person can act on. The reveal has no
   * equivalent: its fee is reserved in the commit output, not funded by a coin
   * whose change could fall below dust.
   */
  commitAbsorbedSubDustSats: number;
}

/**
 * Returns the commit + reveal fee math at the given fee rate.
 * Pure function — does not broadcast, does not retain any key
 * material between calls.
 */
export function simulateInscribeFees(args: SimulateInscribeFeesArgs): SimulateInscribeFeesResult {
  const postageSats = args.commitPostageSats ?? (args.inscriptionOutputs !== undefined
    ? args.inscriptionOutputs.reduce((sum, o) => sum + o.value, 0)
    : resolveInscribePostage(args.postageSats));
  if (args.feeRatePerVbyte <= 0) {
    throw new Error('feeRatePerVbyte must be positive');
  }
  if (args.ephemeralPubkeyXonly.length !== 32) {
    throw new Error(`ephemeralPubkeyXonly must be 32 bytes; got ${args.ephemeralPubkeyXonly.length}`);
  }

  // The simulator uses a deterministic dummy ephemeral private key
  // for the reveal-signing step (the resulting Schnorr signature is
  // always 64 bytes regardless of the key bytes, so vsize doesn't
  // care). The pubkey embedded in the envelope + used as taproot
  // internal key is whatever the caller passed (real orchestrator
  // passes the freshly-generated ephemeral key; specs may pass a
  // fixed dummy).
  const dummyEphemeralPriv = new Uint8Array(32).fill(0x42);

  const envelope = args.envelopeScript ?? buildInscriptionEnvelope({
    revealPubkeyXonly: args.ephemeralPubkeyXonly,
    contentType: args.contentType,
    body: args.body,
    fields: args.envelopeFields,
    minimalTagPush: args.minimalTagPush,
  });

  // ---- Step 1: reveal vsize is deterministic; compute once. ----
  // We need the commit output's script/address first to construct
  // a reveal that points at it. Build a placeholder commit with
  // zero fees just to get the taptree metadata.
  // The placeholder and the per-fee simulation commits differ only in the two
  // fee fields; every other field (funding, envelope, postage, sat source) is
  // identical, so build them through one closure.
  const buildFeeSimCommit = (commitFeeSats: number, revealFeeReserveSats: number) =>
    buildInscribeCommitPsbt({
      fundingInput: args.fundingInput,
      senderChangeAddress: args.senderChangeAddress,
      envelopeScript: envelope,
      ephemeralPubkeyXonly: args.ephemeralPubkeyXonly,
      commitFeeSats,
      revealFeeReserveSats,
      postageSats,
      tipValueSats: args.tip?.value,
      walletType: args.walletType,
      changeDustLimitSats: args.changeDustLimitSats,
      satOffset: args.satOffset,
      commitPostageSats: args.commitPostageSats,
      satSource: args.satSource,
      paddingInput: args.paddingInput,
      network: args.network,
    });
  const placeholderCommit = buildFeeSimCommit(0, 0);
  const tipValueSats = args.tip?.value ?? 0;
  // The reveal's vsize is deterministic given the envelope and outputs. The
  // placeholder commit (zero fees) supplies the taptree it spends; the reveal
  // is measured at zero fee and the fee computed separately.
  const { revealVsize, revealWeight } = args.measureReveal !== undefined
    ? args.measureReveal({ outputScript: placeholderCommit.commitOutputScript, taproot: placeholderCommit.taproot })
    : buildInscribeRevealTx({
      commitTxid: '0'.repeat(64),
      commitVout: 0,
      postageSats,
      // postage + tip; the placeholder commit has revealFeeReserveSats=0
      // so the commit output is sized exactly to cover the reveal's two
      // outputs (recipient at postage, tip at tip.value). Setting it
      // higher would leave change inside the reveal which the helper
      // doesn't model — instead we measure vsize at zero reveal fee and
      // compute the fee separately.
      commitOutputValueSats: postageSats + tipValueSats,
      commitOutputScript: placeholderCommit.commitOutputScript,
      taproot: {
        internalKey: placeholderCommit.taproot.internalKey,
        tapLeafScript: placeholderCommit.taproot.tapLeafScript,
      },
      ephemeralPrivKey: dummyEphemeralPriv,
      recipientAddress: args.recipientAddress,
      inscriptionOutputs: args.inscriptionOutputs,
      tip: args.tip,
      network: args.network,
    });
  // Rounded up, so the pre-signed reveal never pays below the chosen rate or
  // the node's minimum relay fee.
  const revealFeeSats = feeSatsAtRate(revealVsize, args.feeRatePerVbyte);

  // ---- Step 2: commit fee (revealFeeReserve = revealFeeSats). ----
  // The funding coin covers the commit output (cat postage + reveal-fee reserve
  // + tip) + the commit miner fee + change. `resolveCatTxFee` measures both tx
  // forms (with-change / no-change) from real builds — no vB seed — and a coin
  // that only fits the no-change/absorb form is not falsely rejected.
  const commitOutputValueSats = postageSats + revealFeeSats + tipValueSats;
  // What the funding input must put into the commit before the fee: all of
  // the commit output (and the padding) when it holds the chosen sat, or the
  // part of the commit output the satSource does not cover.
  const fromFunding = args.satSource !== undefined
    ? Math.max(0, commitOutputValueSats - (args.satSource.value - args.satSource.offset))
    : (args.satOffset ?? 0) + commitOutputValueSats;
  const commitFeeBudget = args.fundingInput.value - fromFunding;
  const commitFeeRate = args.commitFeeRatePerVbyte ?? args.feeRatePerVbyte;
  if (!(commitFeeRate > 0)) {
    throw new Error('commitFeeRatePerVbyte must be positive');
  }
  const resolvedCommit = resolveCatTxFee({
    feeRatePerVbyte: commitFeeRate,
    feeBudgetSats: commitFeeBudget,
    simulate: (feeSats: number) => {
      const commit = buildFeeSimCommit(feeSats, revealFeeSats);
      // Dummy-sign the funding input + finalize to read the real vsize. DEFAULT
      // and ALL are both accepted (taproot funding via the Layer-2 sim adapter).
      const tx = btc.Transaction.fromPSBT(commit.commitPsbt);
      const { dummyPrivateKey } = getDummyKeypair(toScureNetwork(args.network));
      tx.signIdx(dummyPrivateKey, commit.fundingInputIndex, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
      if (commit.paddingInputIndex !== undefined) {
        tx.signIdx(dummyPrivateKey, commit.paddingInputIndex, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
      }
      // The satSource is a P2TR key-path spend: its witness is exactly one
      // 64-byte Schnorr signature, so a placeholder of that size is exact.
      if (commit.satSourceInputIndex !== undefined) {
        tx.updateInput(commit.satSourceInputIndex, { tapKeySig: new Uint8Array(64) }, true);
      }
      tx.finalize();
      const realisedFee = commitFeeBudget - commit.changeSats;
      // Whatever the realised fee exceeds the requested one by is change that
      // fell below the dust floor and was folded in rather than emitted.
      return { vsize: vsizeWithMaxSignatures(tx), finalFeeSats: realisedFee, absorbedSubDustSats: realisedFee - feeSats, changeSats: commit.changeSats };
    },
  });
  if (!resolvedCommit) {
    // Typed, so a caller pricing many coins tells "too small at this rate"
    // apart from a coin the builder refuses for another reason.
    failInscribe(
      'insufficient-funds',
      `Funding insufficient for inscribe commit: input=${args.fundingInput.value} < ` +
      `${commitOutputValueSats} (commit output) + fee`,
      `This coin (${args.fundingInput.value} sats) does not cover the inscription and its fees.`,
      { availableSats: args.fundingInput.value },
    );
  }
  const commitFeeSats = resolvedCommit.finalFeeSats;
  const commitVsize = resolvedCommit.vsize;
  const commitAbsorbedSubDustSats = resolvedCommit.absorbedSubDustSats ?? 0;
  return {
    commitFeeSats,
    revealFeeSats,
    totalFeeSats: commitFeeSats + revealFeeSats,
    commitVsize,
    revealVsize,
    revealWeight,
    combinedVsize: commitVsize + revealVsize,
    commitOutputValueSats,
    commitChangeSats: resolvedCommit.changeSats,
    revealBreakdown: revealBreakdown(envelope, revealWeight, revealVsize, revealFeeSats),
    fundingRequirementSats: fromFunding + commitFeeSats,
    commitAbsorbedSubDustSats,
  };
}

/**
 * Re-exports for consumers that want the underlying primitive.
 */

/**
 * Re-export for consumers that need to forward the field-array.
 */
export type { OrdEnvelopeField } from './inscription-envelope.js';

/**
 * Local alias for the Layer-1 funding-input shape referenced in
 * `SimulateInscribeFeesArgs.fundingInput`. The canonical export
 * lives on `./inscription-input-adapter` (`InscribeFundingInput`)
 * so consumers import it from one place; this alias keeps the
 * fee helper's signature self-describing without re-exporting
 * the same name twice through the public barrel.
 */
type InscribeFundingInput = InscribeCommitArgs['fundingInput'];
