/**
 * @jest-environment node
 *
 * @test-kind unit
 * Real:   readSignedPsbt, the watch-only signer, extractWireTxFromPsbt, a bid from buildCat21BidPsbt and finalizeBidBuyerInputs
 * Faked:  the wallet outside the browser, by keys of the test; the broadcast
 * Proves: a signature counts only when it is valid for the exported transaction and its coin, per address type and in
 *         every form a wallet returns it; a bid is accepted with the buyer's inputs final and unchanged, and not otherwise
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';

import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { finalizeBidBuyerInputs } from '../cat21-bid/finalize-bid-buyer-inputs.js';
import { describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';
import { Network } from '../network.js';
import { extractWireTxFromPsbt } from './psbt-extract.js';
import { readSignedPsbt } from './signed-psbt.js';
import { psbtExportSigner } from './signers/psbt-export.signer.js';
import { KnownOrdinalWalletType } from './wallet.service.types.js';

const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(8);
const pub = (key: Uint8Array) => secp256k1.getPublicKey(key, true);
const xOnly = (key: Uint8Array) => pub(key).slice(1);

type Kind = 'P2TR' | 'P2WPKH' | 'P2SH-P2WPKH' | 'P2PKH';
const KINDS: Kind[] = ['P2TR', 'P2WPKH', 'P2SH-P2WPKH', 'P2PKH'];
type Fields = Partial<Omit<Parameters<btc.Transaction['addInput']>[0], 'txid' | 'index'>>;

/** The coin of `key` at this address type, as an input's fields. */
function coin(kind: Kind, key: Uint8Array): { script: Uint8Array; fields: Fields } {
  const native = btc.p2wpkh(pub(key));
  const nested = btc.p2sh(native);
  switch (kind) {
    case 'P2TR': return { script: btc.p2tr(xOnly(key)).script, fields: { tapInternalKey: xOnly(key) } };
    case 'P2WPKH': return { script: native.script, fields: {} };
    case 'P2SH-P2WPKH': return { script: nested.script, fields: { redeemScript: nested.redeemScript } };
    case 'P2PKH': return { script: btc.p2pkh(pub(key)).script, fields: {} };
  }
}

/** Spends one coin of `KEY` at this address type, and one P2WPKH coin of `KEY` beside it. */
function exportOf(kind: Kind, { own = KEY, amount = 10_000n }: { own?: Uint8Array; amount?: bigint } = {}): btc.Transaction {
  const { script, fields } = coin(kind, own);
  const tx = new btc.Transaction({ lockTime: 21 });
  if (kind === 'P2PKH') {
    const previous = new btc.Transaction({ allowUnknownOutputs: true });
    previous.addOutput({ script: coin(kind, KEY).script, amount });
    previous.addInput({ txid: 'c'.repeat(64), index: 0, finalScriptSig: new Uint8Array([0x51]) });
    tx.addInput({ txid: previous.id, index: 0, nonWitnessUtxo: previous.toBytes(true, false), ...fields });
  } else {
    tx.addInput({ txid: 'a'.repeat(64), index: 0, witnessUtxo: { script, amount }, ...fields });
  }
  tx.addInput({ txid: 'b'.repeat(64), index: 1, witnessUtxo: { script: btc.p2wpkh(pub(KEY)).script, amount: 20_000n } });
  tx.addOutput({ script: btc.p2wpkh(pub(OTHER_KEY)).script, amount: 9_000n });
  return tx;
}

function signed(tx: btc.Transaction, finalize: boolean, sighash?: number): btc.Transaction {
  if (sighash !== undefined) tx.updateInput(0, { sighashType: sighash });
  tx.sign(KEY, sighash === undefined ? undefined : [sighash, btc.SigHash.ALL]);
  if (finalize) tx.finalize();
  return tx;
}

const codeOf = (returned: btc.Transaction | Uint8Array, exported: Uint8Array) =>
  readSignedPsbt(returned instanceof Uint8Array ? returned : returned.toPSBT(), exported).problem?.code ?? null;

/** `psbt` with one bit of the first place `part` stands at flipped. */
function flipped(psbt: Uint8Array, part: Uint8Array, at: number): Uint8Array {
  const start = hex.encode(psbt).indexOf(hex.encode(part)) / 2;
  const out = psbt.slice();
  out[start + at] ^= 1;
  return out;
}

/** The signature input 0 carries, in whatever form. */
function signatureOf(tx: btc.Transaction): Uint8Array {
  const { tapKeySig, partialSig, finalScriptWitness, finalScriptSig } = tx.getInput(0);
  return tapKeySig ?? partialSig?.[0][1] ?? finalScriptWitness?.[0] ?? (btc.Script.decode(finalScriptSig!)[0] as Uint8Array); // why: every returned input of these tests is signed
}

describe.each(KINDS)('a signature for a %s coin', (kind) => {
  const exported = exportOf(kind).toPSBT();

  it.each([['partial', false], ['finalized by the wallet', true]])('counts when it is valid: %s', (_, finalize) => {
    expect(codeOf(signed(exportOf(kind), finalize), exported)).toBeNull();
  });

  it.each([['partial', false], ['finalized by the wallet', true]])('does not count with one bit changed: %s', (_, finalize) => {
    const tx = signed(exportOf(kind), finalize);
    expect(codeOf(flipped(tx.toPSBT(), signatureOf(tx), 20), exported)).toBe('signed-psbt-invalid');
  });

  it.each([['partial', false], ['finalized by the wallet', true]])('does not count when another key made it for its own coin: %s', (_, finalize) => {
    const other = exportOf(kind, { own: OTHER_KEY });
    if (kind === 'P2PKH') {
      const returned = signed(exportOf(kind), finalize).toPSBT();
      const own = hex.encode(pub(KEY));
      expect(hex.encode(returned)).toContain(own);
      expect(codeOf(hex.decode(hex.encode(returned).replace(own, hex.encode(pub(OTHER_KEY)))), exported)).toBe('signed-psbt-invalid');
      return;
    }
    other.signIdx(OTHER_KEY, 0);
    other.signIdx(KEY, 1);
    if (finalize) other.finalize();
    expect(codeOf(other, exported)).toBe('signed-psbt-invalid');
  });

  it('does not count when the file names another amount for the coin than the export', () => {
    // A legacy signature does not commit to the amount, and its coin comes with the whole previous transaction.
    if (kind === 'P2PKH') return expect(exportOf(kind, { amount: 11_000n }).getInput(0).txid).not.toEqual(exportOf(kind).getInput(0).txid);
    expect(codeOf(signed(exportOf(kind, { amount: 11_000n }), false), exported)).toBe('signed-psbt-invalid');
  });

  it('does not count under another sighash flag than the transaction asks for', () => {
    expect(codeOf(signed(exportOf(kind), false, btc.SigHash.SINGLE), exported)).toBe('wallet-signed-partly');
  });
});

describe('a Taproot signature', () => {
  it('counts with 64 bytes and with 65 under SIGHASH_ALL, and not with 65 and the flag of DEFAULT', () => {
    const make = (sighash: number) => signed(exportOf('P2TR'), false, sighash);
    const exported = exportOf('P2TR').toPSBT();
    const [short, long] = [make(btc.SigHash.DEFAULT), make(btc.SigHash.ALL)];
    expect([short, long].map((tx) => signatureOf(tx).length)).toEqual([64, 65]);
    const zeroFlag = make(btc.SigHash.DEFAULT);
    zeroFlag.updateInput(0, { tapKeySig: new Uint8Array([...signatureOf(short), 0]) }, true);
    expect([codeOf(short, exported), codeOf(long, exported), codeOf(zeroFlag, exported)]).toEqual([null, null, 'wallet-signed-partly']);
  });
});

describe('a script the check does not know', () => {
  it('is refused, never taken as valid', () => {
    const script = btc.p2wsh(btc.p2ms(1, [pub(KEY), pub(OTHER_KEY)]));
    const make = () => {
      const tx = new btc.Transaction();
      tx.addInput({ txid: 'a'.repeat(64), index: 0, witnessUtxo: { script: script.script, amount: 10_000n }, witnessScript: script.witnessScript });
      tx.addOutput({ script: btc.p2wpkh(pub(KEY)).script, amount: 9_000n });
      return tx;
    };
    expect(codeOf(signed(make(), false), make().toPSBT())).toBe('signed-psbt-invalid');
  });
});

describe('accepting a bid with a wallet outside the browser', () => {
  const buyerScript = btc.p2wpkh(pub(OTHER_KEY));
  const seller = btc.p2tr(xOnly(KEY));
  const bid = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.xpub, network: Network.Mainnet,
    sellerInput: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: seller.script },
    buyerInputs: [0, 1].map((vout) => ({ txid: 'b'.repeat(64), vout, value: 40_000, scriptPubKey: buyerScript.script })),
    destinations: { buyerReceiveAddress: btc.p2tr(xOnly(OTHER_KEY)).address!, sellerPaymentAddress: btc.p2wpkh(pub(KEY)).address!, buyerChangeAddress: buyerScript.address! },
    priceSats: 50_000, feeSats: 1_500,
  });
  const byBuyer = btc.Transaction.fromPSBT(bid.psbt);
  byBuyer.signIdx(OTHER_KEY, 1);
  byBuyer.signIdx(OTHER_KEY, 2);
  /** What the page exports: the buyer's inputs final, the seller's open. */
  const exportedTx = btc.Transaction.fromPSBT(finalizeBidBuyerInputs(byBuyer.toPSBT(), bid.psbt));
  exportedTx.updateInput(0, { tapInternalKey: xOnly(KEY) }, true);
  const exported = exportedTx.toPSBT();

  const accepted = (finalize: boolean) => {
    const tx = btc.Transaction.fromPSBT(exported);
    tx.signIdx(KEY, 0, [btc.SigHash.ALL, btc.SigHash.DEFAULT]);
    if (finalize) tx.finalizeIdx(0);
    return tx;
  };
  const accept = async (returned: Uint8Array) => {
    const sent: string[] = [];
    const error = await firstValueFrom(psbtExportSigner.signBidAccept({
      psbtBytes: exported, ordinalsAddress: seller.address!, ordinalsPublicKey: hex.encode(xOnly(KEY)), network: Network.Mainnet,
      broadcast: (txHex: string) => { sent.push(txHex); return of('txid'); },
      promptForSignedPsbt: () => of(base64.encode(returned)),
    })).then(() => null, (e: Error) => e);
    return { sent, code: error && describeTxFailure(error.message).code };
  };

  it.each([['leaves its input open', false], ['finalizes its input', true]])('sends the whole transaction when the wallet %s', async (_, finalize) => {
    const { sent, code } = await accept(accepted(finalize).toPSBT());
    expect(code).toBeNull();
    const tx = btc.Transaction.fromRaw(hex.decode(sent[0]));
    expect([0, 1, 2].map((i) => tx.getInput(i).finalScriptWitness?.length)).toEqual([1, 2, 2]);
    expect([1, 2].map((i) => tx.getInput(i).finalScriptWitness)).toEqual([1, 2].map((i) => exportedTx.getInput(i).finalScriptWitness));
  });

  it('sends nothing when a final input of the buyer came back changed, without its signature, or with another valid one', async () => {
    const good = accepted(false);
    const changed = flipped(good.toPSBT(), good.getInput(2).finalScriptWitness![0], 20);
    const without = accepted(false);
    without.updateInput(1, { finalScriptWitness: undefined }, true);
    const resigned = accepted(false);
    const digest = exportedTx.preimageWitnessV0(1, btc.p2pkh(pub(OTHER_KEY)).script, btc.SigHash.ALL, 40_000n);
    const again = secp256k1.sign(digest, OTHER_KEY, { extraEntropy: new Uint8Array(32).fill(3) });
    expect(secp256k1.verify(again.toCompactRawBytes(), digest, pub(OTHER_KEY))).toBe(true);
    resigned.updateInput(1, { finalScriptWitness: [new Uint8Array([...again.toDERRawBytes(), btc.SigHash.ALL]), pub(OTHER_KEY)] }, true);
    expect(resigned.getInput(1).finalScriptWitness).not.toEqual(exportedTx.getInput(1).finalScriptWitness);
    expect(await Promise.all([changed, without.toPSBT(), resigned.toPSBT()].map(accept))).toEqual(Array(3).fill({ sent: [], code: 'signed-psbt-different' }));
  });

  it('a buyer signature still open in the export may come back finalized, and not as another valid one', () => {
    const open = btc.Transaction.fromPSBT(byBuyer.toPSBT());
    open.updateInput(0, { tapInternalKey: xOnly(KEY) }, true);
    const openExport = open.toPSBT();
    open.signIdx(KEY, 0, [btc.SigHash.ALL, btc.SigHash.DEFAULT]);
    const kept = codeOf(open, openExport);
    open.finalize();
    const finalized = codeOf(open, openExport);
    const digest = open.preimageWitnessV0(1, btc.p2pkh(pub(OTHER_KEY)).script, btc.SigHash.ALL, 40_000n);
    const again = secp256k1.sign(digest, OTHER_KEY, { extraEntropy: new Uint8Array(32).fill(3) });
    open.updateInput(1, { finalScriptWitness: [new Uint8Array([...again.toDERRawBytes(), btc.SigHash.ALL]), pub(OTHER_KEY)] }, true);
    expect([kept, finalized, codeOf(open, openExport)]).toEqual([null, null, 'signed-psbt-different']);
  });

  it('sends nothing without the own signature, or with one that is not valid, also when the file calls the input final', async () => {
    const fake = btc.Transaction.fromPSBT(exported);
    fake.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(1)] }, true);
    expect(await Promise.all([exported, fake.toPSBT()].map(accept)))
      .toEqual([{ sent: [], code: 'signed-psbt-unsigned' }, { sent: [], code: 'signed-psbt-invalid' }]);
  });

  it('a browser wallet may finalize any of the inputs too, in any order', () => {
    const first = btc.Transaction.fromPSBT(byBuyer.toPSBT());
    first.updateInput(0, { tapInternalKey: xOnly(KEY) }, true);
    first.signIdx(KEY, 0, [btc.SigHash.ALL, btc.SigHash.DEFAULT]);
    first.finalizeIdx(0);
    expect([first.toPSBT(), accepted(false).toPSBT()].map((p) => btc.Transaction.fromRaw(hex.decode(extractWireTxFromPsbt(p))).isFinal)).toEqual([true, true]);
  });
});
