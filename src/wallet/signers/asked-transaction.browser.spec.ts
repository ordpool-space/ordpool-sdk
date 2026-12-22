/**
 * @test-kind unit
 * Real:   every registered signer as `findSigner` hands it out, keys, signatures, PSBTs
 * Faked:  the injected wallet providers and sats-connect: they sign what they are given, or something else
 * Proves: for every wallet and every operation it can sign, its own signed transaction goes on, and one with a changed
 *         output, amount, sequence, lock time or an added input or output does not, nor one whose signature leaves
 *         inputs or outputs open, or cannot be read, also in a PSBT finalized outside the browser; no code outside the registry reaches a signer without that check
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { describeTxFailure } from '../../cat21-broadcast/tx-failure-message.js';
import { Network } from '../../network.js';
import { KnownOrdinalWalletType as W, type WalletSigner } from '../wallet.service.types.js';

jest.mock('sats-connect', () => ({
  ...(jest.requireActual('sats-connect') as Record<string, unknown>),
  signTransaction: jest.fn(),
  request: jest.fn(),
}));
jest.mock('./request-spacing', () => ({ createRequestSpacing: () => (send: () => unknown) => send() }));
import { request, signTransaction } from 'sats-connect';

import { findSignerOrThrow, walletSigners } from './index.js';

const PAYMENT = new Uint8Array(32).fill(0xab);
const ORDINALS = new Uint8Array(32).fill(0xcd);
const OTHER = new Uint8Array(32).fill(0x07);
const ordinalsKey = schnorr.getPublicKey(ORDINALS);
const paymentKey = secp256k1.getPublicKey(PAYMENT, true);
const taproot = btc.p2tr(ordinalsKey, undefined, btc.NETWORK);
const segwit = btc.p2wpkh(paymentKey, btc.NETWORK);
/** Nested SegWit, whose final transaction carries a scriptSig the request did not have. */
const nested = btc.p2sh(segwit, btc.NETWORK);
/** Legacy, whose signature ends up in the scriptSig. */
const legacy = btc.p2pkh(paymentKey, btc.NETWORK);
const other = btc.p2wpkh(secp256k1.getPublicKey(OTHER, true), btc.NETWORK);
const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true } as const;

/** The transaction the legacy coin comes from, which its PSBT input carries whole. */
const before = new btc.Transaction();
before.addOutput({ script: legacy.script, amount: 10_000n });
before.addInput({ txid: 'a'.repeat(64), index: 0, finalScriptWitness: [new Uint8Array(1)] });

type Coin = 'ordinals' | 'payment' | 'nested' | 'legacy' | 'foreign';
function ask(coins: Coin[]): btc.Transaction {
  const tx = new btc.Transaction({ version: 2, lockTime: 21, allowUnknownInputs: true });
  coins.forEach((coin, i) => {
    const input = { txid: String(i + 1).repeat(64), index: i, sequence: 0xfffffffe };
    if (coin === 'ordinals') tx.addInput({ ...input, witnessUtxo: { script: taproot.script, amount: 10_000n }, tapInternalKey: ordinalsKey });
    else if (coin === 'nested') tx.addInput({ ...input, witnessUtxo: { script: nested.script, amount: 10_000n }, redeemScript: nested.redeemScript });
    else if (coin === 'legacy') tx.addInput({ ...input, txid: before.id, index: 0, nonWitnessUtxo: hex.decode(before.hex) });
    else tx.addInput({ ...input, witnessUtxo: { script: (coin === 'payment' ? segwit : other).script, amount: 10_000n } });
  });
  tx.addOutputAddress(taproot.address!, 5_000n, btc.NETWORK);
  tx.addOutputAddress(segwit.address!, 3_000n, btc.NETWORK);
  return tx;
}

/** What a wallet might do to the transaction before it signs. */
const CHANGES: Record<string, (tx: btc.Transaction) => btc.Transaction> = {
  'another destination': (tx) => rebuilt(tx, { output: (o, i) => (i === 0 ? { ...o, script: other.script } : o) }),
  'another amount': (tx) => rebuilt(tx, { output: (o, i) => (i === 1 ? { ...o, amount: o.amount! - 1n } : o) }),
  'outputs in another order': (tx) => rebuilt(tx, { outputs: (os) => [...os].reverse() }),
  'an output more': (tx) => rebuilt(tx, { outputs: (os) => [...os, { script: other.script, amount: 600n }] }),
  'an input more': (tx) => rebuilt(tx, { inputs: (is) => [...is, { txid: 'f'.repeat(64), index: 0, sequence: 0xfffffffe, witnessUtxo: { script: segwit.script, amount: 1_000n } }] }),
  'another sequence': (tx) => rebuilt(tx, { inputs: (is) => is.map((x) => ({ ...x, sequence: 0xfffffffd })) }),
  'another lock time': (tx) => rebuilt(tx, { lockTime: 0 }),
};
type In = Parameters<btc.Transaction['addInput']>[0];
type Out = ReturnType<btc.Transaction['getOutput']>;
function rebuilt(tx: btc.Transaction, change: { inputs?: (i: In[]) => In[]; outputs?: (o: Out[]) => Out[]; output?: (o: Out, i: number) => Out; lockTime?: number }): btc.Transaction {
  const next = new btc.Transaction({ version: tx.version, lockTime: change.lockTime ?? tx.lockTime, ...LENIENT });
  const inputs = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i) as In);
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => tx.getOutput(i)).map(change.output ?? ((o) => o));
  (change.outputs?.(outputs) ?? outputs).forEach((o) => next.addOutput(o));
  // The other party's signature goes back on last: it locks inputs and outputs.
  const all = change.inputs?.(inputs) ?? inputs;
  all.forEach((i) => next.addInput({ ...i, partialSig: undefined }));
  all.forEach(({ partialSig }, i) => { if (partialSig) next.updateInput(i, { partialSig }, true); });
  return next;
}

/** The sighash type the wallet signs with; undefined for the usual one. */
let sighash: number | undefined;
let change: (tx: btc.Transaction) => btc.Transaction = (tx) => tx;
/** The wallet: signs every input it has a key for. */
function sign(psbt: Uint8Array): btc.Transaction {
  const given = btc.Transaction.fromPSBT(psbt, LENIENT);
  // Leather is asked once per input, with its own signatures so far; it changes the transaction only the first time.
  const begun = Array.from({ length: given.inputsLength }, (_, i) => given.getInput(i))
    .some((x) => x.tapKeySig || x.partialSig?.some(([key]) => hex.encode(key) === hex.encode(paymentKey)));
  const tx = begun ? given : change(given);
  for (let i = 0; i < tx.inputsLength; i++) {
    const script = hex.encode((tx.getInput(i).witnessUtxo ?? before.getOutput(0)).script!);
    const key = script === hex.encode(taproot.script) ? ORDINALS : PAYMENT;
    const signIt = () => {
      if (sighash === undefined) return tx.signIdx(key, i);
      tx.updateInput(i, { sighashType: sighash }, true);
      return tx.signIdx(key, i, [sighash]);
    };
    if (script === hex.encode(taproot.script)) { tx.updateInput(i, { tapInternalKey: ordinalsKey }, true); signIt(); }
    else if ([segwit, nested, legacy].some((x) => hex.encode(x.script) === script)) {
      if (script === hex.encode(nested.script)) tx.updateInput(i, { redeemScript: nested.redeemScript }, true);
      signIt();
    }
  }
  return tx;
}
const signedPsbt = (psbt: Uint8Array) => sign(psbt).toPSBT();

const unisatLike = { signPsbt: async (h: string) => hex.encode(signedPsbt(hex.decode(h))) };
const leatherLike = { request: async (_: string, p: { hex: string }) => ({ result: { hex: hex.encode(signedPsbt(hex.decode(p.hex))) } }) };
Object.assign(window, {
  unisat: unisatLike, wizz: unisatLike, okxwallet: { bitcoin: unisatLike }, binancew3w: { bitcoin: unisatLike },
  LeatherProvider: leatherLike, Cat21Provider: { ...leatherLike, isCat21: true },
  phantom: { bitcoin: { signPSBT: async (b: Uint8Array) => signedPsbt(b) } },
  alby: { enable: async () => undefined, webbtc: { signPsbt: async (h: string) => { const tx = sign(hex.decode(h)); tx.finalize(); return { signed: tx.hex }; } } },
});
beforeEach(() => {
  sighash = undefined;
  change = (tx) => tx;
  (request as unknown as jest.Mock).mockImplementation((async (_: string, p: { psbt: string }) => ({ status: 'success', result: { psbt: base64.encode(signedPsbt(base64.decode(p.psbt))) } })) as never);
  (signTransaction as unknown as jest.Mock).mockImplementation((async (o: { payload: { psbtBase64: string }; onFinish: (r: unknown) => void }) => {
    o.onFinish({ psbtBase64: base64.encode(signedPsbt(base64.decode(o.payload.psbtBase64))) });
  }) as never);
});

const ordinalsAddress = taproot.address!;
const paymentAddress = segwit.address!;
const keys = { ordinalsPublicKey: hex.encode(ordinalsKey), paymentPublicKey: hex.encode(paymentKey) };

/** Each operation with the transaction it asks for; `sent` collects what reached the page's broadcast. */
const OPERATIONS: Record<string, (s: WalletSigner, sent: string[]) => Promise<unknown>> = {
  'mint': (s, sent) => firstValueFrom(s.signSingleFundingInput({ ...common(ask(['payment']), sent), paymentAddress })),
  'mint from nested SegWit': (s, sent) => firstValueFrom(s.signSingleFundingInput({ ...common(ask(['nested']), sent), paymentAddress: nested.address! })),
  'mint from a legacy address': (s, sent) => firstValueFrom(s.signSingleFundingInput({ ...common(ask(['legacy']), sent), paymentAddress: legacy.address! })),
  'transfer': (s, sent) => firstValueFrom(s.signTransfer({ ...common(ask(['ordinals', 'payment']), sent), ordinalsAddress, paymentAddress, fundingInputCount: 1 })),
  'padded sat commit': (s, sent) => firstValueFrom(s.signPaddedSatCommit({ ...common(ask(['ordinals', 'payment']), sent), ordinalsAddress, paymentAddress, fundingInputCount: 1 } as never)),
  'accept a bid': (s, sent) => {
    const tx = ask(['ordinals', 'foreign']);
    tx.signIdx(OTHER, 1);
    return firstValueFrom(s.signBidAccept({ ...common(tx, sent), ordinalsAddress }));
  },
  'reveal': (s, sent) => {
    const tx = ask(['ordinals', 'foreign']);
    const bare = tx.toPSBT();
    tx.signIdx(OTHER, 1);
    return firstValueFrom(s.signChildRevealParentInputs({ ...common(tx, sent), psbtBytes: bare, finalizePsbtBytes: tx.toPSBT(), ordinalsAddress }));
  },
  'make a bid': async (s, sent) => {
    const tx = ask(['foreign', 'payment']);
    sent.push(hex.encode(await firstValueFrom(s.signBidCreatePsbt({ ...common(tx, []), paymentAddress, fundingInputCount: 1 }))));
  },
};
function common(tx: btc.Transaction, sent: string[]) {
  return {
    ...keys, psbtBytes: tx.toPSBT(), network: Network.Mainnet,
    broadcast: (txHex: string) => { sent.push(txHex); return of('txid'); },
    promptForSignedPsbt: ({ base64: b }: { base64: string }) => of(base64.encode(signedPsbt(base64.decode(b)))),
  };
}
const cases = walletSigners.flatMap(({ providerId }) => Object.keys(OPERATIONS)
  // Alby signs every input with one key, so it is asked for a single funding input only.
  .filter((op) => providerId !== W.alby || op.startsWith('mint'))
  .map((op) => [providerId, op] as const));

const SENTENCE = 'Your wallet returned a different transaction than the one it was asked to sign, so nothing was sent.';
const BID_SENTENCE = 'Your wallet returned a different transaction than the one it was asked to sign, so nothing was published.';
const EXPORT_SENTENCE = 'This is a different transaction than the one you exported. Upload or paste the one you just signed.';

describe.each(cases)('%s, %s', (wallet, operation) => {
  it('the transaction it was asked to sign goes on', async () => {
    const sent: string[] = [];
    await OPERATIONS[operation](findSignerOrThrow(wallet), sent);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['ALL, one input', btc.SigHash.ALL_ANYONECANPAY],
    ['NONE', btc.SigHash.NONE],
    ['SINGLE, one input', btc.SigHash.SINGLE_ANYONECANPAY],
  ])('a signature over %s: refused, and nothing goes on', async (_, type) => {
    sighash = type;
    const sent: string[] = [];
    const err = await OPERATIONS[operation](findSignerOrThrow(wallet), sent).then(() => null, (e: Error) => e);
    const end = operation === 'make a bid' ? 'nothing was published.' : 'nothing was sent.';
    expect([err?.message, sent]).toEqual([`Your wallet's signature does not cover the whole transaction, so ${end}`, []]);
  });

  it.each(Object.keys(CHANGES))('%s: refused, and nothing goes on', async (what) => {
    change = CHANGES[what];
    const sent: string[] = [];
    const err = await OPERATIONS[operation](findSignerOrThrow(wallet), sent).then(() => null, (e: Error) => e);
    const bid = operation === 'make a bid';
    expect([err?.message, sent]).toEqual([wallet === W.xpub ? EXPORT_SENTENCE : bid ? BID_SENTENCE : SENTENCE, []]);
  });
});

describe('a PSBT that comes back finalized from a wallet outside the browser', () => {
  /** What the person pastes: signed by the wallet and finalized there. */
  const finalized = (b: string, edit: (tx: btc.Transaction) => void = () => undefined) => {
    const tx = sign(base64.decode(b));
    tx.finalize();
    edit(tx);
    return base64.encode(tx.toPSBT());
  };
  const send = async (coins: Coin[], paste: (b: string) => string) => {
    const sent: string[] = [];
    const input = { ...common(ask(coins), sent), promptForSignedPsbt: ({ base64: b }: { base64: string }) => of(paste(b)) };
    const err = await firstValueFrom(findSignerOrThrow(W.xpub).signTransfer({ ...input, ordinalsAddress, paymentAddress, fundingInputCount: 1 })).then(() => null, (e: Error) => e);
    return { told: err?.message ?? null, sent: sent.length };
  };
  const PARTLY = 'Your wallet\'s signature does not cover the whole transaction, so nothing was sent.';
  const COINS: Coin[][] = [['ordinals', 'payment'], ['nested'], ['legacy']];

  it.each(COINS)('goes on when its signatures cover everything (%s)', async (...coins) => {
    expect(await send(coins, (b) => finalized(b))).toEqual({ told: null, sent: 1 });
  });

  it.each(COINS)('is refused when a signature leaves outputs open (%s)', async (...coins) => {
    sighash = btc.SigHash.NONE;
    expect(await send(coins, (b) => finalized(b))).toEqual({ told: PARTLY, sent: 0 });
  });

  it('is refused when a signature is in a form that cannot be read', async () => {
    const paste = (b: string) => finalized(b, (tx) => tx.updateInput(0, { finalScriptWitness: [new Uint8Array(70), new Uint8Array(1), new Uint8Array(2)] }, true));
    expect(await send(['ordinals', 'payment'], paste)).toEqual({ told: PARTLY, sent: 0 });
  });

  it('is refused when a scriptSig ends in the middle of a push', async () => {
    const paste = (b: string) => finalized(b, (tx) => tx.updateInput(0, { finalScriptSig: hex.decode('4b0102') }, true));
    expect(await send(['legacy'], paste)).toEqual({ told: PARTLY, sent: 0 });
  });
});

it('SIGHASH_ALL spelled out on a Taproot input goes on: it covers the same as DEFAULT', async () => {
  sighash = btc.SigHash.ALL;
  const sent: string[] = [];
  await OPERATIONS.transfer(findSignerOrThrow(W.unisat), sent);
  expect(btc.Transaction.fromRaw(hex.decode(sent[0])).getInput(0).finalScriptWitness![0]).toHaveLength(65);
});

it('only the registry and the signers themselves name a signer, so none is used without the check', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const files = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.ts$/.test(e.name) && !/spec\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []));
  const named = [...files('src'), ...files('e2e')]
    .filter((f) => !f.startsWith('src/wallet/signers/'))
    .filter((f) => /\bfrom\s+'[^']*(\.signer(\.js)?|signer\.helper(\.js)?|operation-named-defaults(\.js)?)'|\bwalletSigners\b/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  expect(named).toEqual([]);
  expect(walletSigners.map((s) => findSignerOrThrow(s.providerId) === s)).toEqual(walletSigners.map(() => false));
});

it('the sentences have a code each, for a caller that does not read them', () => {
  expect(['sent', 'published'].map((x) => describeTxFailure(`Your wallet's signature does not cover the whole transaction, so nothing was ${x}.`).code))
    .toEqual(['wallet-signed-partly', 'wallet-signed-partly-unpublished']);
  expect([SENTENCE, BID_SENTENCE].map((x) => describeTxFailure(x))).toEqual([
    { code: 'wallet-changed-transaction', userMessage: SENTENCE },
    { code: 'wallet-changed-transaction-unpublished', userMessage: BID_SENTENCE },
  ]);
});
