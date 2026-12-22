import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { decodePastedPsbt, psbtFileText, signedPsbtProblem } from './decode-pasted-psbt.js';

// Pure-function spec for the shared PSBT paste decoder (accept-bid + the
// watch-only psbt-export signer both route through it). Exercises BOTH the
// base64 and hex branches; the hex branch has no other coverage. Below it, the
// two helpers a signed-PSBT field reads files and pastes with.

const PSBT_BYTES = new btc.Transaction().toPSBT(0);
const B64 = base64.encode(PSBT_BYTES);
const HEX = hex.encode(PSBT_BYTES);

describe('decodePastedPsbt', () => {
  it('decodes a base64 paste (cHNidP…) back to the exact bytes', () => {
    expect(B64.startsWith('cHNidP')).toBe(true);
    expect(decodePastedPsbt(B64)).toEqual(PSBT_BYTES);
  });

  it('decodes a hex paste (70736274ff…) back to the exact bytes', () => {
    expect(HEX.startsWith('70736274ff')).toBe(true);
    expect(decodePastedPsbt(HEX)).toEqual(PSBT_BYTES);
  });

  it('base64 and hex of the same PSBT decode to identical bytes', () => {
    expect(decodePastedPsbt(B64)).toEqual(decodePastedPsbt(HEX));
  });

  it('accepts upper-case hex (normalises via toLowerCase)', () => {
    expect(decodePastedPsbt(HEX.toUpperCase())).toEqual(PSBT_BYTES);
  });

  it.each(['\n', '\r\n', ' '])('reads base64 and hex broken into lines (%j)', (gap) => {
    const broken = (text: string) => text.replace(/.{8}/g, `$&${gap}`);
    expect(broken(B64)).not.toBe(B64);
    expect([decodePastedPsbt(broken(B64)), decodePastedPsbt(broken(HEX))]).toEqual([PSBT_BYTES, PSBT_BYTES]);
  });

  it('empty / whitespace input throws "empty"', () => {
    expect(() => decodePastedPsbt('')).toThrow(/empty/i);
    expect(() => decodePastedPsbt('   ')).toThrow(/empty/i);
  });

  it('odd-length hex (right prefix, bad length) throws base64-or-hex', () => {
    expect(() => decodePastedPsbt('70736274ffab0')).toThrow(/base64 or hex/i);
  });

  it('non-PSBT garbage throws base64-or-hex', () => {
    expect(() => decodePastedPsbt('not-a-psbt')).toThrow(/base64 or hex/i);
    expect(() => decodePastedPsbt('deadbeef')).toThrow(/base64 or hex/i);
  });

  it('the subject arg names the input in the error (each caller keeps its wording)', () => {
    expect(() => decodePastedPsbt('', 'Signed PSBT')).toThrow('Signed PSBT is empty');
    expect(() => decodePastedPsbt('nope', 'Signed PSBT')).toThrow(/^Signed PSBT must be base64 or hex/);
    expect(() => decodePastedPsbt('')).toThrow('Pasted bid is empty');
  });
});

const KEY = new Uint8Array(32).fill(7);
const PUB = secp256k1.getPublicKey(KEY, true);
const XONLY = schnorr.getPublicKey(KEY);

/** An unsigned one-input PSBT, paid from a SegWit or a Taproot coin. */
function unsigned(kind: 'p2wpkh' | 'p2tr' = 'p2wpkh'): btc.Transaction {
  const pay = kind === 'p2tr' ? btc.p2tr(XONLY) : btc.p2wpkh(PUB);
  const tx = new btc.Transaction();
  tx.addInput({ txid: 'a'.repeat(64), index: 0, witnessUtxo: { script: pay.script, amount: 10_000n }, ...(kind === 'p2tr' ? { tapInternalKey: XONLY } : {}) });
  tx.addOutput({ script: btc.p2wpkh(PUB).script, amount: 9_000n });
  return tx;
}
function signed(kind: 'p2wpkh' | 'p2tr', finalize = false): btc.Transaction {
  const tx = unsigned(kind);
  tx.signIdx(KEY, 0);
  if (finalize) tx.finalize();
  return tx;
}
const text = (tx: btc.Transaction) => base64.encode(tx.toPSBT());
const bytesOf = (s: string) => new TextEncoder().encode(s);

describe('psbtFileText', () => {
  const psbt = signed('p2wpkh').toPSBT();
  it('a binary file, and text files in base64 and hex with line breaks or a byte order mark, give the same PSBT', () => {
    const b64 = base64.encode(psbt);
    const files = [psbt, bytesOf(`${b64}\n`), bytesOf(b64.replace(/.{64}/g, '$&\r\n')), bytesOf(hex.encode(psbt)), bytesOf(`\ufeff${b64}`)];
    expect(files.map(psbtFileText)).toEqual([b64, b64, b64, hex.encode(psbt), b64]);
  });

  it('null for an empty file, another file, and a PSBT cut short in either form', () => {
    const cut = psbt.slice(0, 40);
    expect([new Uint8Array(), bytesOf('hello'), cut, bytesOf(base64.encode(cut))].map(psbtFileText)).toEqual([null, null, null, null]);
  });
});

describe('signedPsbtProblem', () => {
  it.each(['p2wpkh', 'p2tr'] as const)('no problem with a signed %s input, finalized or not', (kind) => {
    expect([text(signed(kind)), text(signed(kind, true))].map(signedPsbtProblem)).toEqual([null, null]);
  });

  it('unsigned when no input carries a signature, also after another program saved it again', () => {
    const again = btc.Transaction.fromPSBT(unsigned('p2tr').toPSBT(), { allowUnknownInputs: true });
    expect([text(unsigned()), hex.encode(unsigned().toPSBT()), text(again)].map(signedPsbtProblem)).toEqual(['unsigned', 'unsigned', 'unsigned']);
  });

  it('says when it is no PSBT, and nothing about an empty field', () => {
    expect(['hello', 'cHNidP8', '', '  \n'].map(signedPsbtProblem)).toEqual(['not-a-psbt', 'not-a-psbt', null, null]);
  });
});
