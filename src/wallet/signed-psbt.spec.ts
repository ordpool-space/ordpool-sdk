/**
 * @jest-environment node
 *
 * Covers:  readSignedPsbt, and the watch-only signer on all its paths
 * Faked:   the prompt and the broadcast
 * Proves:  only the exported transaction, newly signed, is sent or handed on
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';

import { describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';
import { Network } from '../network.js';
import { readSignedPsbt, SignedPsbtError } from './signed-psbt.js';
import { psbtExportSigner } from './signers/psbt-export.signer.js';

const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(8);
const wpkh = (key: Uint8Array) => btc.p2wpkh(secp256k1.getPublicKey(key, true)).script;

interface Shape { version?: number; lockTime?: number; txids?: string[]; vouts?: number[]; sequences?: number[]; outputs?: Array<[Uint8Array, bigint]>; keys?: Uint8Array[]; taproot?: boolean }

/** Two inputs and two outputs by default; every field a transaction is made of can be changed. */
function build(shape: Shape = {}): btc.Transaction {
  const { version = 2, lockTime = 21, txids = ['a'.repeat(64), 'b'.repeat(64)], vouts = [0, 1], sequences = [0xfffffffe, 0xfffffffe], keys = [KEY, KEY] } = shape;
  const tx = new btc.Transaction({ version, lockTime });
  txids.forEach((txid, i) => {
    const pay = shape.taproot ? btc.p2tr(schnorr.getPublicKey(keys[i])) : { script: wpkh(keys[i]) };
    tx.addInput({
      txid, index: vouts[i], sequence: sequences[i], witnessUtxo: { script: pay.script, amount: 10_000n },
      ...(shape.taproot ? { tapInternalKey: schnorr.getPublicKey(keys[i]) } : {}),
    });
  });
  for (const [script, amount] of shape.outputs ?? [[wpkh(KEY), 546n], [wpkh(OTHER_KEY), 9_000n]]) tx.addOutput({ script, amount });
  return tx;
}
function sign(tx: btc.Transaction, finalize = false): Uint8Array {
  tx.sign(KEY);
  if (finalize) tx.finalize();
  return tx.toPSBT();
}
const b64 = base64.encode;
const EXPORTED = build().toPSBT();
const bytesOf = (s: string) => new TextEncoder().encode(s);
const codeOf = (returned: string | Uint8Array, exported = EXPORTED) => readSignedPsbt(returned, exported).problem?.code ?? null;

const CHANGED: Array<[string, Uint8Array]> = [
  ['an older one of the same wallet', sign(build({ txids: ['c'.repeat(64), 'b'.repeat(64)] }))],
  ['another lock time', sign(build({ lockTime: 0 }))],
  ['another version', sign(build({ version: 1 }))],
  ['another sequence', sign(build({ sequences: [0xfffffffe, 0xfffffffd] }))],
  ['another output index of the same coin', sign(build({ vouts: [0, 2] }))],
  ['inputs swapped', sign(build({ txids: ['b'.repeat(64), 'a'.repeat(64)], vouts: [1, 0] }))],
  ['outputs swapped', sign(build({ outputs: [[wpkh(OTHER_KEY), 9_000n], [wpkh(KEY), 546n]] }))],
  ['another amount', sign(build({ outputs: [[wpkh(KEY), 546n], [wpkh(OTHER_KEY), 8_999n]] }))],
  ['another recipient', sign(build({ outputs: [[wpkh(OTHER_KEY), 546n], [wpkh(OTHER_KEY), 9_000n]] }))],
  ['an output more', sign(build({ outputs: [[wpkh(KEY), 546n], [wpkh(OTHER_KEY), 9_000n], [wpkh(KEY), 1_000n]] }))],
  ['an input less', sign(build({ txids: ['a'.repeat(64)] }))],
];

describe('readSignedPsbt', () => {
  it.each([['SegWit', false], ['Taproot', true]])('takes the exported %s transaction once signed, finalized or not', (_, taproot) => {
    const exported = build({ taproot }).toPSBT();
    expect([sign(build({ taproot })), sign(build({ taproot }), true)].map((p) => codeOf(b64(p), exported))).toEqual([null, null]);
  });

  it.each(CHANGED)('refuses %s', (_, returned) => {
    expect(codeOf(b64(returned))).toBe('signed-psbt-different');
  });

  it('a binary file and text files in base64 and hex, with line breaks or a byte order mark, give the field one PSBT', () => {
    const psbt = sign(build());
    const files = [psbt, bytesOf(`${b64(psbt)}\n`), bytesOf(b64(psbt).replace(/.{64}/g, '$&\r\n')), bytesOf(`\ufeff${b64(psbt)}`), bytesOf(hex.encode(psbt))];
    expect(files.map((f) => readSignedPsbt(f, b64(EXPORTED)))).toEqual(
      [b64(psbt), b64(psbt), b64(psbt), b64(psbt), hex.encode(psbt)].map((text) => ({ text, problem: null })));
  });

  it('says when it is no PSBT: another text, another binary file, one cut short', () => {
    const cut = sign(build()).slice(0, 40);
    expect(['hello', bytesOf('hello'), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]), cut, b64(cut)].map((r) => codeOf(r))).toEqual(Array(5).fill('signed-psbt-unreadable'));
  });

  it('says nothing about an empty field', () => {
    expect(['', '  \n'].map((r) => readSignedPsbt(r, EXPORTED))).toEqual(Array(2).fill({ text: '', problem: null }));
  });

  it('says that an empty file is no PSBT', () => {
    expect(readSignedPsbt(new Uint8Array(), EXPORTED)).toMatchObject({ text: '', problem: { code: 'signed-psbt-unreadable' } });
  });

  it('says when nothing was signed, and keeps the text for the field', () => {
    expect(readSignedPsbt(EXPORTED, EXPORTED)).toEqual({
      text: b64(EXPORTED),
      problem: { code: 'signed-psbt-unsigned', sentence: 'This PSBT is not signed yet. Sign it in your wallet, then upload or paste the signed one.' },
    });
  });

  it('a signature the exported PSBT already carried is not the new one', () => {
    // An accepted bid is exported with the buyer's signature on it.
    const withBuyer = build({ keys: [KEY, OTHER_KEY] });
    withBuyer.signIdx(OTHER_KEY, 1);
    const exported = withBuyer.toPSBT();
    expect([codeOf(exported, exported), codeOf(sign(withBuyer), exported)]).toEqual(['signed-psbt-unsigned', null]);
  });
});

describe('the watch-only signer', () => {
  const input = (returned: Uint8Array, sent: string[], exported = EXPORTED) => ({
    psbtBytes: exported, paymentAddress: 'bc1qpayment', network: Network.Mainnet, ordinalsAddress: 'bc1pordinals', fundingInputCount: 1, paymentInputCount: 1, walletInputCount: 2,
    broadcast: (txHex: string) => { sent.push(txHex); return of('txid'); },
    promptForSignedPsbt: () => of(b64(returned)),
  });
  type Path = 'signSingleFundingInput' | 'signTransfer' | 'signPaddedSatCommit' | 'signBidAccept' | 'signBidCreatePsbt';
  const run = async (path: string, returned: Uint8Array, exported?: Uint8Array) => {
    const sent: string[] = [];
    const call = (psbtExportSigner as unknown as Record<Path, (i: unknown) => ReturnType<typeof of>>)[path as Path];
    const error = await firstValueFrom(call(input(returned, sent, exported))).then(() => null, (e: unknown) => e);
    return { sent: sent.length, code: error === null ? null : error instanceof SignedPsbtError ? error.code : String(error) };
  };

  it.each(['signSingleFundingInput', 'signTransfer', 'signPaddedSatCommit', 'signBidAccept', 'signBidCreatePsbt'])('%s sends and hands on nothing but the exported transaction', async (path) => {
    expect(await Promise.all(CHANGED.map(([, returned]) => run(path, returned)))).toEqual(CHANGED.map(() => ({ sent: 0, code: 'signed-psbt-different' })));
    expect(await run(path, EXPORTED)).toEqual({ sent: 0, code: 'signed-psbt-unsigned' });
    expect(await run(path, sign(build()))).toEqual({ sent: path === 'signBidCreatePsbt' ? 0 : 1, code: null });
  });

  it('a signature that does not cover the whole transaction is refused by the signer itself, in the words of the action', async () => {
    const open = build();
    for (const i of [0, 1]) open.updateInput(i, { sighashType: btc.SigHash.SINGLE });
    open.sign(KEY, [btc.SigHash.SINGLE]);
    const sentence = "Your wallet's signature does not cover the whole transaction, so nothing was";
    expect(readSignedPsbt(open.toPSBT(), EXPORTED).problem).toEqual({ code: 'wallet-signed-partly', sentence: `${sentence} sent.` });
    expect(await Promise.all(['signSingleFundingInput', 'signBidAccept', 'signBidCreatePsbt'].map((path) => run(path, open.toPSBT()))))
      .toEqual(['sent', 'sent', 'published'].map((end) => ({ sent: 0, code: `WalletSignedPartlyError: ${sentence} ${end}.` })));
  });

  it('a transaction signed only in part is handed on for a bid, and never sent', async () => {
    const exported = build({ keys: [KEY, OTHER_KEY] }).toPSBT();
    const part = sign(build({ keys: [KEY, OTHER_KEY] }));
    expect([await run('signSingleFundingInput', part, exported), await run('signBidCreatePsbt', part, exported)])
      .toEqual([{ sent: 0, code: 'signed-psbt-unsigned' }, { sent: 0, code: null }]);
  });

  it('a transaction returned as PSBT version 2 keeps its lock time, and a changed one is refused', async () => {
    const v2 = (lockTime: number) => { const tx = build({ lockTime }); tx.sign(KEY); return tx.toPSBT(2); };
    // Key 0xfb, value 2: the PSBT_GLOBAL_VERSION field only version 2 carries (BIP-370).
    expect(hex.encode(v2(21))).toContain('01fb0402000000');
    const sent: string[] = [];
    await firstValueFrom(psbtExportSigner.signSingleFundingInput(input(v2(21), sent)));
    expect([sent.map((h) => btc.RawTx.decode(hex.decode(h)).lockTime), await run('signSingleFundingInput', v2(20))])
      .toEqual([[21], { sent: 0, code: 'signed-psbt-different' }]);
  });

  it('a failure keeps its code when only its text travels on', () => {
    const { problem } = readSignedPsbt(CHANGED[0][1], EXPORTED);
    expect(describeTxFailure(new SignedPsbtError(problem!).message)).toEqual({ code: problem!.code, userMessage: problem!.sentence });
  });
});
