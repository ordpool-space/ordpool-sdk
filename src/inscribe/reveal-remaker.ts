import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { coinsOf } from '../history/check-history-entry.js';
import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import type { SignedFor } from './inscribe-package-broadcast.js';
import { signRevealInput } from './inscription-reveal.helper.js';
import { txidOf } from './wire-txid.js';

const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true } as const;

/** The two transactions of an inscribe as they are after the first one was replaced. */
export interface RemadePair {
  readonly commit: { readonly txid: string; readonly hex: string };
  readonly reveal: { readonly txid: string; readonly hex: string };
}

/** What makes a second transaction again: the first pair and the key of the output between them. */
interface SignedOnce {
  readonly first: btc.Transaction;
  readonly revealHex: string;
  readonly key: Uint8Array;
}

/** What of a signed pair the new one keeps. */
type RemadeFor = Pick<SignedFor, 'inscriptionCount' | 'recipients' | 'payer' | 'contentId' | 'oneTimeKey'>;

/**
 * Makes the second transaction of an inscribe again when the first one was
 * replaced, for example because the person raised its fee in their wallet.
 *
 * The first one pays into an output only the key of this inscribe can spend, so
 * without a second one for the new id the inscription does not come into being. The key lives in a
 * private field of this object, and no method returns it: only what it signs
 * leaves it.
 *
 * It signs only what the person has confirmed already: the same outputs, paid
 * from the same amount on the same sats. Anything else gives null.
 */
export class RevealRemaker {
  readonly #once: SignedOnce;
  readonly #whose: RemadeFor;
  readonly #storage: WalletHistoryStorage;

  constructor(
    built: { revealHex: string } & ({ commitPsbt: Uint8Array } | { first: btc.Transaction }),
    whose: RemadeFor,
    storage: WalletHistoryStorage,
  ) {
    const first = 'commitPsbt' in built ? btc.Transaction.fromPSBT(built.commitPsbt, LENIENT) : built.first;
    this.#once = { first, revealHex: built.revealHex, key: hex.decode(whose.oneTimeKey) };
    this.#whose = whose;
    this.#storage = storage;
  }

  /** See `signAgain`. */
  remakeFor(replacementHex: string): RemadePair | null {
    return signAgain(this.#once, replacementHex);
  }

  /**
   * Adds the pair to the wallet history, before its second transaction is sent.
   * The entry of the first pair stays: until a block has one of the two, either
   * can still be the one that counts. Rejects when the browser cannot keep it.
   */
  keep({ commit, reveal }: RemadePair): Promise<void> {
    const { inscriptionCount, recipients, payer, contentId, oneTimeKey } = this.#whose;
    const ids = Array.from({ length: inscriptionCount }, (_, i) => `${reveal.txid}i${i}`);
    const entry: InscribeHistoryEntry = {
      v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [...new Set(recipients)], payer, commit, reveal,
      inscriptionIds: ids, commitInputs: coinsOf(commit), status: 'pending', oneTimeKey,
      ...(contentId === undefined ? {} : { contentId }),
    };
    return recordWalletHistory(this.#storage, entry);
  }
}

/**
 * The pair with `replacementHex` as its first transaction. Null unless that
 * has exactly one output to the address of this inscribe, with the same
 * amount, on the same sats: as far from the start of the transaction, behind
 * the same coins in the same order.
 */
function signAgain({ first, revealHex, key }: SignedOnce, replacementHex: string): RemadePair | null {
  const replacement = btc.Transaction.fromRaw(hex.decode(replacementHex), LENIENT);
  const reveal = btc.Transaction.fromRaw(hex.decode(revealHex), LENIENT);

  const coins = coinsIn(first);
  if (coins.some((coin, i) => coin !== coinsIn(replacement)[i])) return null;

  const spent = reveal.getInput(0);
  const paid = outputsOf(first)[spent.index ?? -1];
  const [, leafScript, controlBlock] = spent.finalScriptWitness ?? [];
  if (reveal.inputsLength !== 1 || !paid || !leafScript || !controlBlock) throw new Error('the second transaction of an inscribe spends one output of the first');
  const same = outputsOf(replacement).filter((o) => o.script === paid.script);
  if (same.length !== 1 || same[0].amount !== paid.amount || same[0].before !== paid.before) return null;

  const txid = txidOf(replacementHex);
  const tx = new btc.Transaction({ ...LENIENT, version: reveal.version, lockTime: reveal.lockTime });
  tx.addInput({ txid, index: same[0].vout, sequence: spent.sequence });
  for (let i = 0; i < reveal.outputsLength; i++) tx.addOutput(reveal.getOutput(i));
  signRevealInput(tx, { script: hex.decode(paid.script), amount: paid.amount }, { leafScript, controlBlock }, key);
  return { commit: { txid, hex: replacementHex }, reveal: { txid: tx.id, hex: tx.hex } };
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

/**
 * What a stored entry signed. Null for one whose first transaction or key is
 * not stored, and for one the person has to look at again: its second
 * transaction spends coins of the wallet too, or a sat inside the coin was
 * chosen, which puts an output in front.
 */
function signedOnce({ commit, reveal, oneTimeKey }: InscribeHistoryEntry): SignedOnce | null {
  if (commit.hex === null || reveal.hex === null || oneTimeKey === undefined) return null;
  const second = btc.Transaction.fromRaw(hex.decode(reveal.hex), LENIENT);
  if (second.inputsLength !== 1 || second.getInput(0).index !== 0) return null;
  return { first: btc.Transaction.fromRaw(hex.decode(commit.hex), LENIENT), revealHex: reveal.hex, key: hex.decode(oneTimeKey) };
}

/** The remaker of an inscribe an earlier page signed. Null when `signedOnce` is, and without the address that paid. */
export function remakerOfEntry(entry: InscribeHistoryEntry, storage: WalletHistoryStorage): RevealRemaker | null {
  const { inscriptionIds, recipients, payer, contentId, oneTimeKey } = entry;
  const once = signedOnce(entry);
  if (once === null || payer === null || oneTimeKey === undefined) return null;
  return new RevealRemaker(once, { inscriptionCount: inscriptionIds.length, recipients, payer, contentId, oneTimeKey }, storage);
}

/** Whether the second transaction of a stored entry can be made again for this replacement, so its inscription still goes through. */
export function canBeRemade(entry: InscribeHistoryEntry, replacementHex: string): boolean {
  const once = signedOnce(entry);
  return once !== null && signAgain(once, replacementHex) !== null;
}
