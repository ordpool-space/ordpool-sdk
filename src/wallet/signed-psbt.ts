import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { decodePastedPsbt } from '../cat21-bid/decode-pasted-psbt.js';
import { SIGNED_PSBT_PROBLEMS, type SignedPsbtProblemCode } from '../cat21-broadcast/tx-failure-message.js';

/**
 * What comes back from a wallet outside the browser: a text from a field, or a
 * file. The page exported one PSBT, and only that transaction, signed, may go
 * on. An older export picked by mistake, or one the other program changed,
 * would be sent past every check the page made on its own.
 */

/** Why a returned PSBT cannot be used. `sentence` is what the person reads. */
export interface SignedPsbtProblem {
  code: SignedPsbtProblemCode;
  sentence: string;
}

/** `text` is what belongs into the field, also when it cannot be used; '' for a file that is no text and no PSBT. */
export interface SignedPsbtReading {
  text: string;
  problem: SignedPsbtProblem | null;
}

/** A returned PSBT the watch-only signer refuses. Nothing was sent. */
export class SignedPsbtError extends Error {
  readonly code: SignedPsbtProblemCode;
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
 * has no problem and an empty text.
 *
 * One new signature is enough here, because a bid leaves the seller's input
 * unsigned; the signer refuses a transaction it cannot complete.
 */
export function readSignedPsbt(returned: string | Uint8Array, exported: string | Uint8Array): SignedPsbtReading {
  const text = typeof returned === 'string' ? returned.replace(/\s+/g, '') : fileText(returned);
  if (text === '' && (typeof returned === 'string' || returned.length === 0)) return { text, problem: null };
  const tx = parse(text);
  if (!tx) return { text, problem: problemOf('signed-psbt-unreadable') };
  const asked = typeof exported === 'string' ? parse(exported) : btc.Transaction.fromPSBT(exported, LENIENT);
  if (!asked) throw new Error('readSignedPsbt: the exported PSBT cannot be read');
  if (!isSameTransaction(asked, tx)) return { text, problem: problemOf('signed-psbt-different') };
  const before = signedInputs(asked);
  return { text, problem: signedInputs(tx).some((i) => !before.includes(i)) ? null : problemOf('signed-psbt-unsigned') };
}

/** The bytes of a returned PSBT that is the exported transaction with a new signature; throws `SignedPsbtError` otherwise. */
export function signedPsbtBytes(returned: string, exported: Uint8Array): Uint8Array {
  const { text, problem } = readSignedPsbt(returned, exported);
  if (problem) throw new SignedPsbtError(problem);
  return decodePastedPsbt(text, 'Signed PSBT');
}

/** The signed transaction, complete, as hex. An input without its signature throws `SignedPsbtError`. */
export function finalizedTxHex(signed: Uint8Array): string {
  const tx = btc.Transaction.fromPSBT(signed);
  if (!tx.isFinal) {
    // Said before finalize(), whose own error names no input a person knows.
    if (signedInputs(tx).length < tx.inputsLength) throw new SignedPsbtError(problemOf('signed-psbt-unsigned'));
    tx.finalize();
  }
  return tx.hex;
}

const problemOf = (code: SignedPsbtProblemCode): SignedPsbtProblem => ({ code, sentence: SIGNED_PSBT_PROBLEMS[code] });

/** Reading compares and never signs, so no script or key check may refuse a PSBT here. */
const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true, allowLegacyWitnessUtxo: true } as const;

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

/** Version, lock time, every input's outpoint and sequence, every output's script and amount, all in order. */
function isSameTransaction(a: btc.Transaction, b: btc.Transaction): boolean {
  return identityOf(a) === identityOf(b);
}

function identityOf(tx: btc.Transaction): string {
  const inputs = Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index, sequence } = tx.getInput(i);
    return [txid ? hex.encode(txid) : null, index, sequence ?? btc.DEFAULT_SEQUENCE];
  });
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
    const { script, amount } = tx.getOutput(i);
    return [script ? hex.encode(script) : null, String(amount)];
  });
  return JSON.stringify([tx.version, tx.lockTime, inputs, outputs]);
}

/** The indexes of the inputs that carry a signature, finalized or not. */
function signedInputs(tx: btc.Transaction): number[] {
  return Array.from({ length: tx.inputsLength }, (_, i) => i).filter((i) => {
    const input = tx.getInput(i);
    return !!(input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length
      || input.finalScriptWitness?.length || input.finalScriptSig?.length);
  });
}
