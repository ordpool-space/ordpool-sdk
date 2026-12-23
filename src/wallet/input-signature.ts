import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import * as btc from '@scure/btc-signer';

import { isP2trScript } from '../cat21-script/p2tr-script.js';

export type Input = ReturnType<btc.Transaction['getInput']>;
type Coin = { script: Uint8Array; amount: bigint };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => btc.utils.compareBytes(a, b) === 0;

/** Whether `sigWithFlag` (DER plus the flag byte) is `pubKey`'s ECDSA signature over the digest `digestFor` gives for its flag. */
export function ecdsaVerifies(pubKey: Uint8Array, sigWithFlag: Uint8Array, digestFor: (hashType: number) => Uint8Array): boolean {
  try {
    // PSBTs carry DER; @noble's verify takes the 64-byte compact form.
    const compact = secp256k1.Signature.fromDER(sigWithFlag.slice(0, -1)).toCompactRawBytes();
    return secp256k1.verify(compact, digestFor(sigWithFlag[sigWithFlag.length - 1]), pubKey);
  } catch {
    // No DER signature, no key on the curve or no known flag: not a signature.
    return false;
  }
}

/**
 * Whether `sigBytes` is the key-path signature of the Taproot input `i`: 64
 * bytes under SIGHASH_DEFAULT, or 65 with the flag last. BIP-341 commits to
 * the script and the amount of every input's coin.
 */
export function keyPathVerifies(tx: btc.Transaction, i: number, scripts: Uint8Array[], amounts: bigint[], sigBytes: Uint8Array): boolean {
  const hashType = sigBytes.length === 65 ? sigBytes[64] : btc.SigHash.DEFAULT;
  try {
    // The output script is OP_1 PUSH32 <x-only key>.
    return schnorr.verify(sigBytes.slice(0, 64), tx.preimageWitnessV1(i, scripts, hashType, amounts), scripts[i].slice(2));
  } catch {
    // Not a Schnorr signature, or no known flag.
    return false;
  }
}

/**
 * Whether every signature a returned input carries is valid for input `i` of
 * the transaction that was handed out, partial or already finalized. The
 * coin's script and amount come from `exported`, which the page built; the
 * returned file says nothing about them that counts.
 *
 * Knows what a watch-only account can hold: P2TR (key path), P2WPKH,
 * P2SH-P2WPKH and P2PKH. Anything this cannot check is not valid. Whether a
 * signature covers the whole transaction is `nonAllSighashFlag`'s question.
 */
export function inputSignatureIsValid(exported: btc.Transaction, i: number, returned: Input): boolean {
  const coins = Array.from({ length: exported.inputsLength }, (_, n) => coinOf(exported.getInput(n)));
  const coin = coins[i];
  if (!coin) return false;
  const { script, amount } = coin;
  const witness = returned.finalScriptWitness ?? [];
  const scriptSig = returned.finalScriptSig ?? new Uint8Array();

  if (isP2trScript(script)) {
    const sigs = [...(returned.tapKeySig ? [returned.tapKeySig] : []), ...witness];
    // The digest covers every input's coin, so all of them have to be known.
    const known = coins.filter((c): c is Coin => c !== null);
    return known.length === coins.length && sigs.length > 0 && witness.length <= 1 && scriptSig.length === 0
      && sigs.every((sig) => keyPathVerifies(exported, i, known.map((c) => c.script), known.map((c) => c.amount), sig));
  }

  const signed: Array<[pubKey: Uint8Array, sig: Uint8Array]> = [...(returned.partialSig ?? [])];
  let finalPushes: ReadonlyArray<unknown> = witness;
  if (witness.length === 0 && scriptSig.length > 0) finalPushes = pushesOf(scriptSig);
  if (finalPushes.length > 0) {
    const [sig, pubKey] = finalPushes;
    if (finalPushes.length !== 2 || !(sig instanceof Uint8Array) || !(pubKey instanceof Uint8Array)) return false;
    signed.push([pubKey, sig]);
  }
  return signed.length > 0 && signed.every(([pubKey, sig]) => {
    const spend = spendOf(pubKey, script);
    if (!spend) return false;
    const isFinal = finalPushes.length > 0;
    if (isFinal && (spend.witness !== witness.length > 0 || (spend.witness && !sameBytes(scriptSig, spend.scriptSig)))) return false;
    return ecdsaVerifies(pubKey, sig, (hashType) => (spend.witness
      ? exported.preimageWitnessV0(i, btc.p2pkh(pubKey).script, hashType, amount)
      : legacyDigest(exported, i, script)));
  });
}

/** How `pubKey` spends a coin with this script: with a witness or not, and the scriptSig beside the witness. Null when the coin is not this key's. */
function spendOf(pubKey: Uint8Array, script: Uint8Array): { witness: boolean; scriptSig: Uint8Array } | null {
  try {
    const native = btc.p2wpkh(pubKey);
    if (sameBytes(native.script, script)) return { witness: true, scriptSig: new Uint8Array() };
    if (sameBytes(btc.p2sh(native).script, script)) return { witness: true, scriptSig: btc.Script.encode([native.script]) };
    if (sameBytes(btc.p2pkh(pubKey).script, script)) return { witness: false, scriptSig: new Uint8Array() };
  } catch {
    // Not a compressed public key.
  }
  return null;
}

/** The coin an input of the exported PSBT spends, or null when the PSBT does not say. */
function coinOf(input: Input): Coin | null {
  return input.witnessUtxo ?? (input.index === undefined ? null : input.nonWitnessUtxo?.outputs[input.index] ?? null);
}

/** What a scriptSig pushes, or one `null` when it cannot be read. */
export function pushesOf(scriptSig: Uint8Array): ReadonlyArray<unknown> {
  try {
    return btc.Script.decode(scriptSig);
  } catch {
    // Ends in the middle of a push: no signature that can be read.
    return [null];
  }
}

/** The digest a signature of a legacy input commits to under SIGHASH_ALL; one under another flag does not match it. */
function legacyDigest(tx: btc.Transaction, i: number, script: Uint8Array): Uint8Array {
  const raw = btc.RawTx.decode(tx.unsignedTx);
  const inputs = raw.inputs.map((input, n) => ({ ...input, finalScriptSig: n === i ? script : new Uint8Array() }));
  const bytes = btc.RawTx.encode({ ...raw, segwitFlag: false, inputs });
  return sha256(sha256(new Uint8Array([...bytes, btc.SigHash.ALL, 0, 0, 0])));
}
