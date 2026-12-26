/** How a flow with one transaction tells the page's list (`OpenSends`) what it sent or may have sent. */
import { sha256 } from '@noble/hashes/sha256';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { CoinSpentByPageError } from '../cat21-broadcast/send-unless-out.js';
import { isSurelyUnsent, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { coinsOf, coinsOfPsbt } from './check-history-entry.js';
import type { NewOpenSend, OpenSends } from './open-sends.js';

const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };

/** The one push of a nested segwit input: a 22 or 34 byte witness program. */
const NESTED_SEGWIT = /^(160014[0-9a-f]{40}|220020[0-9a-f]{64})$/;

/** Whether no other signature can give this transaction another id: none of its signatures is part of what the id covers. */
export function hasFixedTxid(signedHex: string): boolean {
  const tx = btc.Transaction.fromRaw(hex.decode(signedHex), LENIENT);
  return Array.from({ length: tx.inputsLength }, (_, i) => hex.encode(tx.getInput(i).finalScriptSig ?? new Uint8Array()))
    .every((scriptSig) => scriptSig === '' || NESTED_SEGWIT.test(scriptSig));
}

/** The id a transaction will have once it is signed, or null while a signature or a script still to come is part of it. */
export function txidBeforeSigning(psbt: Uint8Array): string | null {
  const tx = btc.Transaction.fromPSBT(psbt, LENIENT);
  const isSegwit = Array.from({ length: tx.inputsLength }, (_, i) => {
    const { witnessUtxo, nonWitnessUtxo, index } = tx.getInput(i);
    const script = witnessUtxo?.script ?? (index === undefined ? undefined : nonWitnessUtxo?.outputs[index]?.script);
    // A witness program: a version, then one push of the rest.
    return script !== undefined && script.length >= 4 && (script[0] === 0 || (script[0] > 0x50 && script[0] <= 0x60)) && script[1] === script.length - 2;
  });
  // The id covers the transaction without its witnesses, so it is there before them.
  return isSegwit.every(Boolean) ? hex.encode(sha256(sha256(tx.toBytes(false, false))).reverse()) : null;
}

type SentTx = Pick<NewOpenSend, 'txid' | 'isTxidFixed' | 'coins'>;

const UNREADABLE: SentTx = { txid: null, isTxidFixed: false, coins: [] };

/** What is known of a signed transaction. One that cannot be read is on its way all the same, so nothing is thrown here. */
export function sentTx(signedHex: string | null): SentTx {
  if (signedHex === null) return UNREADABLE;
  try {
    const txid = txidOf(signedHex);
    return { txid, isTxidFixed: hasFixedTxid(signedHex), coins: coinsOf({ txid, hex: signedHex }) };
  } catch {
    return UNREADABLE;
  }
}

/** One orchestrator's side of it, from a click to the result and what the next wallet change does to it. */
export class OneSend {
  private signed: SentTx | null = null;
  private success: string | null = null;

  constructor(private readonly open: OpenSends, private readonly about: Pick<NewOpenSend, 'action' | 'network'>) {}

  /** A new click. */
  begin(): void {
    this.signed = null;
  }

  /** The signed transaction goes out now. */
  sending(signedHex: string): void {
    this.signed = sentTx(signedHex);
  }

  /**
   * It is out. The flow shows that itself while its wallet is there (`isShown`
   * false); `leave` puts it on the list when the flow forgets it.
   */
  succeeded(txid: string, sendingAddress: string, { isShown }: { isShown: boolean }): void {
    this.success = this.open.add({
      ...this.about, state: 'sent', sendingAddress, txid, isTxidFixed: this.signed?.isTxidFixed ?? false, coins: this.signed?.coins ?? [],
    }, { isShown });
  }

  /**
   * The flow forgets the success it shows: called where its snapshot loses the
   * txid, whatever took it away. Not `isListed`: the wallet history shows it.
   */
  leave({ isListed = true }: { isListed?: boolean } = {}): void {
    if (this.success !== null && isListed) this.open.show(this.success);
    this.success = null;
  }

  /**
   * It failed. That is an entry unless surely nothing went out. `exported` is
   * the unsigned transaction a wallet outside the browser was given, which can
   * send it by itself, whatever the page is told.
   */
  failed(err: unknown, { userMessage, failureCode }: TxFailureFieldsSet, sendingAddress: string, exported: string | null): void {
    const sentBefore = exported !== null;
    if (!sentBefore && err instanceof CoinSpentByPageError) return;
    if (isSurelyUnsent(failureCode, { sentBefore })) return;
    const tx = this.signed ?? exportedTx(exported);
    if (tx === null) return;
    this.open.add({ ...this.about, state: 'unclear', sentence: userMessage, failureCode, sendingAddress, ...tx });
  }
}

/** What is known of the transaction a wallet was given to sign. */
function exportedTx(unsignedHex: string | null): SentTx | null {
  if (unsignedHex === null) return null;
  try {
    const psbt = hex.decode(unsignedHex);
    const txid = txidBeforeSigning(psbt);
    return { txid, isTxidFixed: txid !== null, coins: coinsOfPsbt(psbt) };
  } catch {
    return UNREADABLE;
  }
}
