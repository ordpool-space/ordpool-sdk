import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/**
 * Decode a base64- or hex-encoded PSBT paste to raw bytes. All standard PSBTs
 * start with the magic bytes `0x70736274ff` ("psbt" + 0xff): base64-encoded
 * that is the prefix `cHNidP`, hex-encoded it is literally `70736274ff`.
 * Whitespace anywhere is skipped: neither encoding uses it, and programs break
 * long text into lines. The accept-bid flow uses this to turn a seller's
 * pasted `?bid=…` artifact into bytes; also shared by the watch-only
 * psbt-export signer (via `subject`).
 */
export function decodePastedPsbt(input: string, subject = 'Pasted bid'): Uint8Array {
  const compact = withoutWhitespace(input);
  if (!compact) throw new Error(`${subject} is empty`);
  if (compact.startsWith('cHNidP')) return base64.decode(compact);
  if (/^70736274ff/i.test(compact) && compact.length % 2 === 0) {
    return hex.decode(compact.toLowerCase());
  }
  throw new Error(`${subject} must be base64 or hex PSBT (start: "cHNidP" or "70736274ff")`);
}

/**
 * The text a PSBT file stands for in a signed-PSBT field. Wallets save a PSBT
 * as binary (BIP-174) or as base64 or hex text. Null when the file holds none
 * of these, or a PSBT that cannot be read to its end.
 */
export function psbtFileText(bytes: Uint8Array): string | null {
  const isBinary = hex.encode(bytes.slice(0, 5)) === '70736274ff';
  const text = isBinary ? base64.encode(bytes) : withoutWhitespace(new TextDecoder().decode(bytes));
  return readPsbt(text) ? text : null;
}

/**
 * What keeps the text of a signed-PSBT field from being one: it is no PSBT, or
 * no input carries a signature. Null for an empty field and when at least one
 * input is signed. For a PSBT that was handed out without any signature: one
 * that already carried another party's reads as signed.
 */
export function signedPsbtProblem(text: string): 'not-a-psbt' | 'unsigned' | null {
  if (!withoutWhitespace(text)) return null;
  const psbt = readPsbt(text);
  if (!psbt) return 'not-a-psbt';
  for (let i = 0; i < psbt.inputsLength; i++) {
    const input = psbt.getInput(i);
    if (input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length
      || input.finalScriptWitness?.length || input.finalScriptSig?.length) return null;
  }
  return 'unsigned';
}

const withoutWhitespace = (text: string): string => text.replace(/\s+/g, '');

function readPsbt(text: string): btc.Transaction | null {
  try {
    return btc.Transaction.fromPSBT(decodePastedPsbt(text), { allowUnknownInputs: true, allowUnknownOutputs: true });
  } catch {
    // Not readable as a PSBT is the answer; the caller words it.
    return null;
  }
}
