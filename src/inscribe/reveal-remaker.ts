import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';

import { scriptOnNetwork } from '../cat21-core/own-spends.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE } from '../cat21-fee/min-relay-fee.js';
import { getMinimumUtxoSize } from '../cat21-script/address-format.js';
import { coinsOf } from '../history/check-history-entry.js';
import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import type { Network } from '../network.js';
import type { SignedFor } from './inscribe-package-broadcast.js';
import { REVEAL_INPUT_SEQUENCE, signRevealInput } from './inscription-reveal.helper.js';
import { txidOf } from './wire-txid.js';

const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true } as const;

/** The two transactions of an inscribe as they are after the first one was replaced. */
export interface RemadePair {
  readonly commit: { readonly txid: string; readonly hex: string };
  readonly reveal: { readonly txid: string; readonly hex: string };
}

/** The transaction that pays the amount set aside for an inscribe back to the address it came from. */
export interface AmountReturn {
  readonly txid: string;
  readonly hex: string;
  /** What arrives. */
  readonly amountSats: number;
  readonly feeSats: number;
  /** Where it arrives: the address that paid for the inscribe. */
  readonly address: string;
  /** The coin it spends: what the replacement set aside. */
  readonly coin: { readonly txid: string; readonly vout: number; readonly value: number };
}

/**
 * Makes the second transaction of an inscribe again when the first one was
 * replaced, for example because the person raised its fee in their wallet.
 *
 * The first one pays into an output only the key of this inscribe can spend, so
 * without a second one for the new id that amount is lost. The key lives in a
 * private field of this object, for as long as the page is open, and no method
 * returns it: not the object, only what it signs, leaves this file.
 *
 * By itself it signs only what the person has confirmed already: the same
 * outputs, paid from the same amount on the same sats (`remakeFor`). When the
 * replacement pays too little for them, it can sign the way back of the amount
 * (`returnFor`), which is sent only on a click. Anything else gives null.
 */
export class RevealRemaker {
  readonly #key: Uint8Array;
  readonly #unsignedCommit: Uint8Array;
  readonly #revealHex: string;
  readonly #whose: SignedFor;
  readonly #storage: WalletHistoryStorage;
  readonly #network: Network;

  constructor(
    built: { commitPsbt: Uint8Array; revealHex: string; ephemeral: { privKey: Uint8Array } },
    whose: SignedFor,
    storage: WalletHistoryStorage,
    network: Network,
  ) {
    this.#key = built.ephemeral.privKey;
    this.#unsignedCommit = built.commitPsbt;
    this.#revealHex = built.revealHex;
    this.#whose = whose;
    this.#storage = storage;
    this.#network = network;
  }

  /**
   * The pair with `replacementHex` as its first transaction. Null unless that
   * has exactly one output to the address of this inscribe, with the same
   * amount, on the same sats: as far from the start of the transaction, behind
   * the same coins in the same order.
   */
  remakeFor(replacementHex: string): RemadePair | null {
    const { reveal, spent, paid, leafScript, controlBlock, now } = this.#paidBy(replacementHex);
    if (now === null || now.amount !== paid.amount) return null;

    const txid = txidOf(replacementHex);
    const tx = new btc.Transaction({ ...LENIENT, version: reveal.version, lockTime: reveal.lockTime });
    tx.addInput({ txid, index: now.vout, sequence: spent.sequence });
    for (let i = 0; i < reveal.outputsLength; i++) tx.addOutput(reveal.getOutput(i));
    signRevealInput(tx, { script: hex.decode(paid.script), amount: paid.amount }, { leafScript, controlBlock }, this.#key);
    return { commit: { txid, hex: replacementHex }, reveal: { txid: tx.id, hex: tx.hex } };
  }

  /**
   * Pays what `replacementHex` set aside for this inscribe back to the address
   * that paid for it, less the fee. Null unless that is the only way: exactly
   * one output to the address of this inscribe, on the same sats, and too small
   * for the outputs of the second transaction at the lowest fee a node takes.
   * Null also when less than the dust limit of the paying address would arrive.
   *
   * It spends the output with the key alone and shows nothing of the content.
   * Through the script the second transaction uses, the inscription would come
   * into being on the paying address. The lock time is 0, so no cat is minted
   * onto a coin the person pays with.
   */
  returnFor(replacementHex: string, feeRatePerVbyte: number): AmountReturn | null {
    const { payer } = this.#whose;
    const { reveal, paid, leafScript, controlBlock, now } = this.#paidBy(replacementHex);
    if (now === null) return null;
    const needed = outputsOf(reveal).reduce((sum, o) => sum + o.amount, 0n) + BigInt(feeSatsAtRate(reveal.vsize, BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE));
    if (now.amount >= needed) return null;
    const script = scriptOnNetwork(payer, this.#network);
    if (script === null) throw new Error('the address that paid for an inscribe is one of its network');

    const coin = { txid: txidOf(replacementHex), vout: now.vout, value: Number(now.amount) };
    const signed = (amount: bigint): btc.Transaction => {
      const tx = new btc.Transaction({ allowUnknownOutputs: true });
      tx.addInput({
        txid: coin.txid, index: coin.vout, sequence: REVEAL_INPUT_SEQUENCE,
        witnessUtxo: { script: hex.decode(paid.script), amount: now.amount },
        tapInternalKey: controlBlock.subarray(1, 33), tapMerkleRoot: tapLeafHash(leafScript, controlBlock[0] & 0xfe),
      });
      tx.addOutput({ script: hex.decode(script), amount });
      tx.signIdx(this.#key, 0);
      tx.finalize();
      return tx;
    };
    // A key signature has a fixed length, so the size does not depend on the amount.
    const feeSats = feeSatsAtRate(signed(now.amount).vsize, feeRatePerVbyte);
    const amountSats = coin.value - feeSats;
    if (amountSats < getMinimumUtxoSize(payer)) return null;
    const tx = signed(BigInt(amountSats));
    return { txid: tx.id, hex: tx.hex, amountSats, feeSats, address: payer, coin };
  }

  /**
   * What the first transaction set aside for the second (`paid`), and what
   * `replacementHex` sets aside instead (`now`): its one output to the same
   * address, on the same sats, whatever the amount. `now` is null without one.
   */
  #paidBy(replacementHex: string) {
    const first = btc.Transaction.fromPSBT(this.#unsignedCommit, LENIENT);
    const replacement = btc.Transaction.fromRaw(hex.decode(replacementHex), LENIENT);
    const reveal = btc.Transaction.fromRaw(hex.decode(this.#revealHex), LENIENT);

    const spent = reveal.getInput(0);
    const paid = outputsOf(first)[spent.index ?? -1];
    const [, leafScript, controlBlock] = spent.finalScriptWitness ?? [];
    if (reveal.inputsLength !== 1 || !paid || !leafScript || !controlBlock) throw new Error('the second transaction of an inscribe spends one output of the first');

    const coins = coinsIn(replacement);
    const there = outputsOf(replacement).filter((o) => o.script === paid.script);
    const isSameSats = coinsIn(first).every((coin, i) => coin === coins[i]) && there.length === 1 && there[0].before === paid.before;
    return { reveal, spent, paid, leafScript, controlBlock, now: isSameSats ? there[0] : null };
  }

  /**
   * Adds the pair to the wallet history, before its second transaction is sent.
   * The entry of the first pair stays: until a block has one of the two, either
   * can still be the one that counts. Rejects when the browser cannot keep it.
   */
  keep({ commit, reveal }: RemadePair): Promise<void> {
    const { inscriptionCount, recipients, payer, contentId } = this.#whose;
    const ids = Array.from({ length: inscriptionCount }, (_, i) => `${reveal.txid}i${i}`);
    const entry: InscribeHistoryEntry = {
      v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [...new Set(recipients)], payer, commit, reveal,
      inscriptionIds: ids, commitInputs: coinsOf(commit), status: 'pending',
      ...(contentId === undefined ? {} : { contentId }),
    };
    return recordWalletHistory(this.#storage, entry);
  }
}

function coinsIn(tx: btc.Transaction): string[] {
  return Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index } = tx.getInput(i);
    return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
  });
}

/** Every output with the sats that come before it. */
function outputsOf(tx: btc.Transaction): { vout: number; script: string; amount: bigint; before: bigint }[] {
  let before = 0n;
  return Array.from({ length: tx.outputsLength }, (_, vout) => {
    const { script, amount } = tx.getOutput(vout);
    if (!script || amount === undefined) throw new Error('an output names its script and its amount');
    const output = { vout, script: hex.encode(script), amount, before };
    before += amount;
    return output;
  });
}
