import * as btc from '@scure/btc-signer';
import type { P2TROut } from '@scure/btc-signer/payment';
import { schnorr } from '@noble/curves/secp256k1';

import { CAT21_LOCK_TIME, assertCat21LockTime } from '../cat21-protocol/cat21-lock-time.js';
import { Network, toScureNetwork } from '../network.js';

import { resolveInscribePostage } from './inscription-commit.helper.js';
import { formatCount, formatSatAmount } from '../format/mempool-format.js';
import { failInscribe } from './inscribe-errors.js';
import { getMinimumUtxoSize } from '../cat21-script/address-format.js';

/**
 * Layer-1 builder for the **reveal** transaction.
 *
 * The reveal:
 *   - Spends the commit's P2TR output (built by the commit helper)
 *     via the envelope tapscript leaf.
 *   - Witness shape: `[ephemeralSig, envelopeScript, controlBlock]`.
 *   - Output 0: `recipientAddress` for postage sats. Per ord theory,
 *     the inscription lands on the first sat of the first output.
 *   - Output 1 (optional): tip address for `tip.value` sats. Skipped
 *     when `tip` is omitted or `tip.value === 0`.
 *   - `nLockTime=21`: the reveal qualifies as a CAT-21 mint under
 *     cat21-ord's `--index-cat21` rule. Combined with the commit
 *     (which also sets `nLockTime=21`), every inscription mints two
 *     cats stacked at the inscription's satpoint. See the commit
 *     helper's module doc for the cat-mint semantic.
 *
 * The reveal hex is self-contained: signed under the ephemeral
 * key, replayable, idempotent, broadcast-from-anywhere. The
 * orchestrator passes the ephemeral key here AND returns it on
 * `CreateInscribeTransactionsResult.ephemeral.privKey` so the
 * consumer can rebuild a different reveal later (redirect, RBF,
 * recover-to-self, bundle) without losing access.
 */

/** Result of `buildInscribeRevealTx`. */
export interface InscribeRevealResult {
  /** Network-serialised, finalized reveal tx (hex). */
  revealHex: string;
  /** Computed txid of the reveal. */
  revealTxid: string;
  /** vsize of the finalized reveal (used by the fee helper). */
  revealVsize: number;
  /** Weight of the finalized reveal, for the standardness limit. */
  revealWeight: number;
}

export interface InscribeRevealArgs {
  /** Postage for the inscription output. MUST equal the commit's. Default 546. */
  postageSats?: number;
  /** Commit txid (caller broadcasts commit later; we just reference it). */
  commitTxid: string;
  /** Commit output index — always 0 for the inscriber. */
  commitVout: number;
  /**
   * Sat value at the commit output. Equals
   * `postage + revealFeeReserve + (tip.value ?? 0)`; the orchestrator
   * threads this through the fee simulator so the reveal has the sats
   * to fund recipient + tip + miner fee.
   */
  commitOutputValueSats: number;
  /** scriptPubKey bytes of the commit output (output of commit helper). */
  commitOutputScript: Uint8Array;
  /** Taptree spend metadata (output of commit helper). */
  taproot: {
    internalKey: Uint8Array;
    tapLeafScript: NonNullable<P2TROut['tapLeafScript']>;
  };
  /**
   * 32-byte ephemeral private key. SAME key whose Schnorr x-only
   * pubkey was embedded in the envelope script the commit helper
   * placed in the taptree. The Layer-4 orchestrator generates this
   * once, hands it to the envelope builder (via `deriveRevealPubkeyXonly`)
   * AND here, then zeros it. Mismatched key → scure rejects finalize.
   */
  ephemeralPrivKey: Uint8Array;
  /**
   * Address the inscription lands on (P2TR recommended), at `postageSats`.
   * Required unless `inscriptionOutputs` is given.
   */
  recipientAddress?: string;
  /**
   * The reveal's inscription outputs, in order, replacing the single
   * `recipientAddress` output. A batch uses this: one output per inscription
   * (separate outputs) or one output holding every inscription (shared
   * output, same sat). `postageSats` is ignored when this is set.
   */
  inscriptionOutputs?: ReadonlyArray<{ address: string; value: number }>;
  /**
   * Optional tip output appended at vout[1] of the reveal. The
   * inscription MUST stay at vout[0] (ord's "first sat of first
   * output" rule), so the tip lives one slot below. When omitted,
   * or when `tip.value === 0`, no tip output is appended and the
   * reveal has its recipient output at vout[0] only.
   *
   * Caller is responsible for ensuring `commitOutputValueSats`
   * carries enough sats to fund postage + reveal fee + tip.value;
   * the fee simulator's `tip` param threads that through.
   */
  tip?: { address: string; value: number };
  /** Network. */
  network: Network;
}

/**
 * Refuses a reveal output below its address's dust floor. Core v30.2 treats
 * such an output as dust (`IsDust`, `policy.cpp:65-68`) and does not relay
 * the reveal; ord refuses it too ("commit transaction output would be dust").
 * Applies to every reveal shape: single, child, batch.
 */
export function assertRevealOutputsClearDust(outputs: ReadonlyArray<{ address: string; value: number }>): void {
  for (const output of outputs) {
    const dust = getMinimumUtxoSize(output.address);
    if (output.value < dust) {
      failInscribe('output-below-dust',
        `reveal output of ${output.value} sats to ${output.address} is below its ${dust}-sat dust limit`,
        `A postage of ${formatSatAmount(output.value)} is below the minimum of ${formatSatAmount(dust)} an output needs at this address.`,
        { value: output.value, dustLimit: dust });
    }
  }
}

/**
 * Sequence of every reveal input (single, child, batch): 0xffffffff, final.
 *
 * Deliberate deviation INS-06 (`docs/ord-wallet-parity-mapping.md`): ord's
 * reveal signals BIP-125 (`Sequence::ENABLE_RBF_NO_LOCKTIME`, 0xfffffffd,
 * `batch/plan.rs:718-736`). Ours carries `nLockTime=21`, so it is a CAT-21
 * mint, and a mint that a third-party wallet could replace without the 21
 * loses its cat (HQ rule "A CAT-21 mint signals RBF only from cat21-wallet").
 * The reveal is signed with the ephemeral key, not a wallet's, so no
 * wallet-specific branch applies: like the commit
 * (`INSCRIBE_COMMIT_INPUT_SEQUENCE`), it never signals RBF.
 */
export const REVEAL_INPUT_SEQUENCE = 0xffffffff;

function resolveInscriptionOutputs(args: InscribeRevealArgs): ReadonlyArray<{ address: string; value: number }> {
  if (args.inscriptionOutputs !== undefined) {
    if (args.inscriptionOutputs.length === 0) {
      throw new Error('inscriptionOutputs must not be empty');
    }
    for (const output of args.inscriptionOutputs) {
      if (!Number.isInteger(output.value) || output.value <= 0) {
        throw new Error(`inscription output value must be a positive integer; got ${output.value}`);
      }
    }
    assertRevealOutputsClearDust(args.inscriptionOutputs);
    return args.inscriptionOutputs;
  }
  if (args.recipientAddress === undefined) {
    throw new Error('recipientAddress is required unless inscriptionOutputs is given');
  }
  const outputs = [{ address: args.recipientAddress, value: resolveInscribePostage(args.postageSats) }];
  assertRevealOutputsClearDust(outputs);
  return outputs;
}

/**
 * Signs the reveal via the envelope tapscript leaf, returns the
 * finalized reveal hex. The caller-supplied ephemeral private key
 * is used for the Schnorr signature; the orchestrator returns this
 * same key on its result so the consumer can rebuild a different
 * reveal later under different parameters.
 */
export function buildInscribeRevealTx(args: InscribeRevealArgs): InscribeRevealResult {
  const scureNetwork = toScureNetwork(args.network);
  const outputs = resolveInscriptionOutputs(args);
  const postageSats = outputs.reduce((sum, o) => sum + o.value, 0);
  const tipValueSats = args.tip?.value ?? 0;
  if (tipValueSats < 0) throw new Error('tip.value must be non-negative');
  if (!Number.isInteger(tipValueSats)) throw new Error('tip.value must be an integer');
  // The reveal's miner fee equals the leftover: commit output sats
  // minus the postage going to the recipient minus any tip output
  // going to the tip address.
  const revealFeeReserveSats = args.commitOutputValueSats - postageSats - tipValueSats;
  if (revealFeeReserveSats < 0) {
    throw new Error(
      `commitOutputValueSats (${args.commitOutputValueSats}) < postage (${postageSats}) + tip (${tipValueSats})`
    );
  }
  if (args.ephemeralPrivKey.length !== 32) {
    throw new Error(`ephemeralPrivKey must be 32 bytes; got ${args.ephemeralPrivKey.length}`);
  }

  // `lockTime: 21` on the reveal too — both the commit AND the reveal
  // qualify as CAT-21 mints under cat21-ord's `--index-cat21` rule
  // (`nLockTime === 21`). That mints TWO cats per inscription:
  //
  //   1. Cat from the commit (cat id: the commit txid) at the first sat
  //      of commit's vout[0]. The reveal spends commit's vout[0]
  //      FIFO-style, so this cat moves to the inscription recipient's
  //      UTXO (vout[0] of the reveal at 546 sats).
  //   2. Cat from the reveal (cat id: the reveal txid) at the first sat
  //      of reveal's vout[0] — the same UTXO and the same sat as
  //      cat #1. Post-jubilee chains (regtest above block 110;
  //      mainnet above 824544) tag this cat with the `Vindicated`
  //      charm because it's technically a reinscription on the same
  //      sat. The charm is metadata; the cat is fully real, has a
  //      positive cat number, and indexes normally.
  //
  // Net: one inscription, two cats stacked on the same 546-sat UTXO
  // at the inscription recipient. The maintainer's call: "there are
  // never enough cats".
  const tx = new btc.Transaction({ disableScriptCheck: true, lockTime: CAT21_LOCK_TIME });

  // Input 0: commit P2TR output, spent via the envelope leaf.
  // Envelope leaf is index 0 of the args.taproot.tapLeafScript array.
  tx.addInput({
    txid: args.commitTxid,
    index: args.commitVout,
    sequence: REVEAL_INPUT_SEQUENCE,
    witnessUtxo: {
      script: args.commitOutputScript,
      amount: BigInt(args.commitOutputValueSats),
    },
    tapInternalKey: args.taproot.internalKey,
    tapLeafScript: args.taproot.tapLeafScript,
  });

  // The inscription outputs, first. With one output the inscription lands
  // on its first sat (ord-theory FIFO); a batch's envelopes carry pointers
  // to their own outputs.
  for (const output of outputs) {
    tx.addOutputAddress(output.address, BigInt(output.value), scureNetwork);
  }

  // Output 1 (optional): tip output. ord's first-sat-of-first-output
  // rule pins the inscription to vout[0]; the tip lives at vout[1].
  // Pattern matches `0xFlicker/ordinals` packages/inscriptions/src/
  // reveal.ts (the only OSS inscriber with a tip primitive — see
  // /Work/ordpool/OSS-INSCRIBERS.md). We diverge in that we ship a
  // single fixed-sats tip, not a weighted multi-recipient split.
  if (args.tip !== undefined && tipValueSats > 0) {
    tx.addOutputAddress(args.tip.address, BigInt(tipValueSats), scureNetwork);
  }

  // Manual taproot tapscript-path finalization.
  //
  // scure 1.6.x's automatic finalize rejects our envelope tapscript
  // pattern (`<pubkey> CHECKSIG OP_FALSE OP_IF "ord" ... OP_ENDIF`)
  // because it's not one of the known `pk` / `ms` patterns — it
  // throws "Finalize: Unknown tapLeafScript" (transaction.js:887)
  // unless a `customScripts` handler is registered. We finalize by
  // hand instead of registering one.
  //
  // Manual path mirrors what scure's finalize would do for a `pk`
  // leaf: compute the BIP-341 tapscript sighash, sign with the
  // ephemeral Schnorr key, assemble `[sig, script, controlBlock]`
  // as the witness, write it via updateInput. The output is
  // byte-identical to what a scure `customScripts` handler
  // would produce.
  //
  // scure stores each `tapLeafScript[i]` value as the BIP-371
  // concatenation `<bareScript><leafVersionByte>` (see scure
  // `index.js:1280-1283`: `concat(l.script, [l.version || TAP_LEAF_VERSION])`).
  // The trailing version byte MUST be stripped before the script
  // is used in the BIP-341 sighash AND before it goes into the
  // witness — both validators reconstruct the leaf hash from the
  // bare-script bytes only. scure's own sign path strips it the
  // same way (`index.js:2352`: `_script.subarray(0, -1)`).
  const [cbStruct, leafScriptWithVersion] = args.taproot.tapLeafScript[0];
  signRevealInput(
    tx,
    { script: args.commitOutputScript, amount: BigInt(args.commitOutputValueSats) },
    { leafScript: leafScriptWithVersion.subarray(0, -1), controlBlock: btc.TaprootControlBlock.encode(cbStruct) },
    args.ephemeralPrivKey,
  );

  assertCat21LockTime(tx.lockTime);

  return {
    revealHex: tx.hex,
    revealTxid: tx.id,
    revealVsize: tx.vsize,
    revealWeight: tx.weight,
  };
}

/**
 * Signs input 0 of a reveal through the envelope leaf and writes its final
 * witness `[signature, leafScript, controlBlock]`. `leafScript` is the bare
 * script without the leaf version, which is the first byte of the control block
 * without its parity bit (BIP-341).
 */
export function signRevealInput(
  tx: btc.Transaction,
  commitOutput: { script: Uint8Array; amount: bigint },
  { leafScript, controlBlock }: { leafScript: Uint8Array; controlBlock: Uint8Array },
  privKey: Uint8Array,
): void {
  const sighash = tx.preimageWitnessV1(
    0, [commitOutput.script], btc.SigHash.DEFAULT, [commitOutput.amount], undefined, leafScript, controlBlock[0] & 0xfe,
  );
  tx.updateInput(0, { finalScriptWitness: [schnorr.sign(sighash, privKey), leafScript, controlBlock] }, true);
}

/**
 * Derives the x-only Schnorr pubkey from a private key. The pubkey
 * is what gets embedded in the envelope tapscript via
 * `<revealPubkeyXonly> OP_CHECKSIG`, so the caller can pre-compute
 * the envelope independently of the actual reveal call. The same
 * pubkey is fed to both the commit helper (via envelopeScript) and
 * the reveal helper (implicitly via the regenerated private key).
 *
 * Returns the 32-byte x-only Schnorr pubkey.
 */
export function deriveRevealPubkeyXonly(privKey: Uint8Array): Uint8Array {
  return schnorr.getPublicKey(privKey);
}

/**
 * Bitcoin Core's standardness limit on transaction weight
 * (`MAX_STANDARD_TX_WEIGHT`, src/policy/policy.h). ord refuses a reveal above
 * it unless `--no-limit` (cat21-ord src/wallet/batch/plan.rs), since nodes
 * will not relay it and it has to go to a miner directly.
 */
export const MAX_STANDARD_TX_WEIGHT = 400_000;

/**
 * A reveal's weight against the relay limit, as a page shows it beside the
 * cost (a bar against `limit`) and a button decides on it (`tooHeavy`). A
 * page reads this instead of deriving weight from vsize.
 */
export interface RevealWeightVerdict {
  /** The reveal's weight in weight units, measured from the built transaction. */
  revealWeight: number;
  /** `MAX_STANDARD_TX_WEIGHT`. */
  limit: number;
  /** Over the limit and `noLimit` not set: every builder refuses it with `reveal-too-heavy`. */
  tooHeavy: boolean;
}

/** The verdict the builders apply to a reveal of `revealWeight`. */
export function revealWeightVerdict(revealWeight: number, noLimit?: boolean): RevealWeightVerdict {
  return { revealWeight, limit: MAX_STANDARD_TX_WEIGHT, tooHeavy: !noLimit && revealWeight > MAX_STANDARD_TX_WEIGHT };
}

/** ord's refusal of a non-standard reveal, with its message. */
export function assertRevealWithinStandardWeight(revealWeight: number, noLimit: boolean | undefined): void {
  if (revealWeightVerdict(revealWeight, noLimit).tooHeavy) {
    failInscribe(
      'reveal-too-heavy',
      `reveal transaction weight greater than ${MAX_STANDARD_TX_WEIGHT} (MAX_STANDARD_TX_WEIGHT): ${revealWeight}`,
      `This inscription is too large for Bitcoin nodes to pass on (over ${formatCount(MAX_STANDARD_TX_WEIGHT)} weight units). Use a smaller file, or compress it.`,
      { revealWeight, limit: MAX_STANDARD_TX_WEIGHT },
    );
  }
}
