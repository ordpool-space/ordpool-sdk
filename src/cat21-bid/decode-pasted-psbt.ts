import { base64, hex } from '@scure/base';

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

const withoutWhitespace = (text: string): string => text.replace(/\s+/g, '');
