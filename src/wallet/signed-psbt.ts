import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { decodePastedPsbt } from '../cat21-bid/decode-pasted-psbt.js';
import { SIGNED_PSBT_PROBLEMS, WALLET_SIGNED_PARTLY, type SignedPsbtProblemCode } from '../cat21-broadcast/tx-failure-message.js';
import { finalizeOpenInputs, isFinalInput } from './finalize-open-inputs.js';
import { inputSignatureIsValid, pushesOf, type Input } from './input-signature.js';
import { WalletSignedPartlyError } from './signers/asked-transaction.js';
import { nonAllSighashFlag, signatureFlags } from './sighash.js';
import { LENIENT, isSameTransaction, signedInputs } from './transaction-identity.js';

/**
 * What comes back from a wallet outside the browser: a text from a field, or a
 * file. The page exported one PSBT, and only that transaction, signed, may go
 * on. An older export picked by mistake, or one the other program changed,
 * would be sent past every check the page made on its own.
 */

/** Why a returned PSBT cannot be used. `sentence` is what the person reads. */
export interface SignedPsbtProblem {
  code: SignedPsbtProblemCode | 'wallet-signed-partly';
  sentence: string;
}

/** `text` is what belongs into the field, also when it cannot be used; '' for a file that is no text and no PSBT. */
export interface SignedPsbtReading {
  text: string;
  problem: SignedPsbtProblem | null;
}

/** A returned PSBT the watch-only signer refuses. Nothing was sent. */
export class SignedPsbtError extends Error {
  readonly code: SignedPsbtProblem['code'];
  readonly userMessage: string;

  constructor(problem: SignedPsbtProblem) {
    super(problem.sentence);
    this.name = 'SignedPsbtError';
    this.code = problem.code;
    this.userMessage = problem.sentence;
  }
}

/**
 * Read the signed PSBT a person pasted or picked as a file, against the one
 * the page exported (`promptForSignedPsbt` hands it over). A file may be
 * binary (BIP-174), base64 or hex; line breaks do not matter. An empty field
 * has no problem and an empty text; an empty file is no PSBT.
 *
 * An input that was final in the export, a bid's buyer inputs, has to come
 * back with the same bytes, and one that carried a signature still open, with
 * that signature. Every other signature has to cover the whole transaction and
 * to be valid for the exported one and its coins, also when the wallet
 * finalized it.
 *
 * One new signature is enough here, because a bid leaves the seller's input
 * unsigned; the signer refuses a transaction it cannot complete.
 */
export function readSignedPsbt(returned: string | Uint8Array, exported: string | Uint8Array): SignedPsbtReading {
  const text = typeof returned === 'string' ? returned.replace(/\s+/g, '') : fileText(returned);
  if (text === '' && typeof returned === 'string') return { text, problem: null };
  const tx = parse(text);
  if (!tx) return { text, problem: problemOf('signed-psbt-unreadable') };
  const asked = typeof exported === 'string' ? parse(exported) : btc.Transaction.fromPSBT(exported, LENIENT);
  if (!asked) throw new Error('readSignedPsbt: the exported PSBT cannot be read');
  if (!isSameTransaction(asked, tx)) return { text, problem: problemOf('signed-psbt-different') };
  const before = signedInputs(asked);
  const signed = signedInputs(tx);
  const wasFinal = Array.from({ length: asked.inputsLength }, (_, i) => i).filter((i) => isFinalInput(asked, i));
  if (wasFinal.some((i) => finalBytes(asked, i) !== finalBytes(tx, i))) return { text, problem: problemOf('signed-psbt-different') };
  if (before.some((i) => !wasFinal.includes(i) && signed.includes(i) && !keepsSignatures(asked.getInput(i), tx.getInput(i)))) {
    return { text, problem: problemOf('signed-psbt-different') };
  }
  if (!signed.some((i) => !before.includes(i))) return { text, problem: problemOf('signed-psbt-unsigned') };
  const checked = signed.filter((i) => !wasFinal.includes(i));
  if (checked.some((i) => leavesOpen(tx.getInput(i)))) return { text, problem: { code: 'wallet-signed-partly', sentence: WALLET_SIGNED_PARTLY } };
  return { text, problem: checked.every((i) => inputSignatureIsValid(asked, i, tx.getInput(i))) ? null : problemOf('signed-psbt-invalid') };
}

/** Whether a signature of the input does not cover the whole transaction, or is in a form that does not tell. */
const leavesOpen = (input: Input): boolean => signatureFlags(input).length === 0 || nonAllSighashFlag(input) !== null;

/** Whether the returned input still carries every signature the exported one had, open or finalized since. */
function keepsSignatures(exported: Input, returned: Input): boolean {
  const kept = signaturesOf(returned);
  return signaturesOf(exported).every((sig) => kept.includes(sig));
}

/** The signatures of an input as hex. A finalized one is the first item of the witness, or the first push of a legacy scriptSig. */
function signaturesOf({ tapKeySig, partialSig, finalScriptWitness, finalScriptSig }: Input): string[] {
  const pushed = !finalScriptWitness?.length && finalScriptSig?.length ? pushesOf(finalScriptSig)[0] : undefined;
  return [tapKeySig, ...(partialSig ?? []).map(([, sig]) => sig), finalScriptWitness?.[0], pushed]
    .flatMap((sig) => (sig instanceof Uint8Array ? [hex.encode(sig)] : []));
}

/** What input `i` puts on the chain, as text to compare. */
function finalBytes(tx: btc.Transaction, i: number): string {
  const { finalScriptWitness, finalScriptSig } = tx.getInput(i);
  return JSON.stringify([hex.encode(finalScriptSig ?? new Uint8Array()), (finalScriptWitness ?? []).map((w) => hex.encode(w))]);
}

/**
 * The bytes of a returned PSBT that is the exported transaction with a new,
 * valid signature. Throws `SignedPsbtError` otherwise, and
 * `WalletSignedPartlyError` like every other wallet for a signature that does
 * not cover all of it; `result` is what then did not happen.
 */
export function signedPsbtBytes(returned: string, exported: Uint8Array, result: 'sent' | 'published'): Uint8Array {
  const { text, problem } = readSignedPsbt(returned, exported);
  if (problem?.code === 'wallet-signed-partly') throw new WalletSignedPartlyError(result, 'returned PSBT');
  if (problem) throw new SignedPsbtError(problem);
  return decodePastedPsbt(text, 'Signed PSBT');
}

/**
 * The signed transaction, complete, as hex, from bytes `signedPsbtBytes` let
 * through. An input without its signature throws `SignedPsbtError`.
 */
export function finalizedTxHex(signed: Uint8Array): string {
  const tx = btc.Transaction.fromPSBT(signed);
  if (signedInputs(tx).length < tx.inputsLength) throw new SignedPsbtError(problemOf('signed-psbt-unsigned'));
  // Signed, and still not enough to spend the coin.
  if (finalizeOpenInputs(tx).length > 0) throw new SignedPsbtError(problemOf('signed-psbt-invalid'));
  return tx.hex;
}

const problemOf = (code: SignedPsbtProblemCode): SignedPsbtProblem => ({ code, sentence: SIGNED_PSBT_PROBLEMS[code] });

function parse(text: string): btc.Transaction | null {
  try {
    return btc.Transaction.fromPSBT(decodePastedPsbt(text), LENIENT);
  } catch {
    // Not readable as a PSBT is the answer; the caller words it.
    return null;
  }
}

/** A file's PSBT as text: binary becomes base64, any other text stays, a binary file of another kind is ''. */
function fileText(bytes: Uint8Array): string {
  if (hex.encode(bytes.slice(0, 5)) === '70736274ff') return base64.encode(bytes);
  const text = new TextDecoder().decode(bytes).replace(/\s+/g, '');
  return /^[\x20-\x7e]*$/.test(text) ? text : '';
}
