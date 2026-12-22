import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { defer, map, Observable } from 'rxjs';

import {
  WALLET_CHANGED_TRANSACTION, WALLET_CHANGED_TRANSACTION_UNPUBLISHED, WALLET_SIGNED_PARTLY, WALLET_SIGNED_PARTLY_UNPUBLISHED,
} from '../../cat21-broadcast/tx-failure-message.js';
import { nonAllSighashFlag, signatureFlags } from '../sighash.js';
import { LENIENT, isSameTransaction, signedInputs } from '../transaction-identity.js';
import type { WalletSigner } from '../wallet.service.types.js';

/**
 * Only the transaction the wallet was asked to sign goes on. Everything a page
 * checked and showed (fee, destinations, what the coins carry) is about that
 * one, and a wallet's answer is a whole transaction, not only signatures.
 *
 * What a wallet may change, because none of it is part of the comparison:
 *   - signatures, partial or finalized, in the PSBT or as a raw transaction (Alby);
 *   - the scriptSig of a nested SegWit input, which carries its redeem script;
 *   - anything else a PSBT says about its inputs and outputs (key origins,
 *     previous transactions, sighash fields), and the PSBT version;
 *   - the fields of inputs it does not sign, down to the bare outpoint.
 * Version, lock time, every outpoint and sequence and every output's script
 * and amount, all in order, stay as they were asked for.
 *
 * A signature the wallet added covers all inputs and all outputs (SIGHASH_ALL,
 * or DEFAULT on Taproot): no operation asks for less, and anything less would
 * let others change the transaction after it was signed.
 */

/** The wallet's answer is not the transaction it was asked to sign. The message is the sentence for the person. */
export class WalletChangedTransactionError extends Error {
  constructor(result: 'sent' | 'published') {
    super(result === 'sent' ? WALLET_CHANGED_TRANSACTION : WALLET_CHANGED_TRANSACTION_UNPUBLISHED);
    this.name = 'WalletChangedTransactionError';
  }
}

/** A signature of the wallet leaves inputs or outputs open. The message is the sentence for the person. */
export class WalletSignedPartlyError extends Error {
  constructor(result: 'sent' | 'published', readonly detail: string) {
    super(result === 'sent' ? WALLET_SIGNED_PARTLY : WALLET_SIGNED_PARTLY_UNPUBLISHED);
    this.name = 'WalletSignedPartlyError';
  }
}

/** Throws unless `returned` is the transaction that was asked for, with every signature the wallet added covering all of it. */
function assertAsked(returned: btc.Transaction, askedPsbt: Uint8Array, result: 'sent' | 'published'): void {
  const asked = btc.Transaction.fromPSBT(askedPsbt, LENIENT);
  if (!isSameTransaction(returned, asked)) throw new WalletChangedTransactionError(result);
  // A signature that was there before is somebody else's, judged where it came in.
  const before = signedInputs(asked);
  for (const i of signedInputs(returned).filter((n) => !before.includes(n))) {
    const input = returned.getInput(i);
    // A signature in a form this cannot read is not known to cover everything.
    const violation = signatureFlags(input).length === 0 ? 'no signature that can be read' : nonAllSighashFlag(input);
    if (violation) throw new WalletSignedPartlyError(result, `input ${i}: ${violation}`);
  }
}

/** The same for a PSBT a wallet returned. */
export function assertAskedPsbt(returned: Uint8Array, asked: Uint8Array, result: 'sent' | 'published'): void {
  assertAsked(btc.Transaction.fromPSBT(returned, LENIENT), asked, result);
}

/** The signer with every answer compared before it reaches the caller's `broadcast` or, for a bid, the caller. */
export function onlyAskedTransactions(signer: WalletSigner): WalletSigner {
  const checked = <I extends { broadcast: (txHex: string) => Observable<string> }>(input: I, asked: Uint8Array): I => ({
    ...input,
    broadcast: (txHex: string) => defer(() => {
      assertAsked(btc.Transaction.fromRaw(hex.decode(txHex), LENIENT), asked, 'sent');
      return input.broadcast(txHex);
    }),
  });
  return {
    providerId: signer.providerId,
    signSingleFundingInput: (input) => signer.signSingleFundingInput(checked(input, input.psbtBytes)),
    signTransfer: (input) => signer.signTransfer(checked(input, input.psbtBytes)),
    signPaddedSatCommit: (input) => signer.signPaddedSatCommit(checked(input, input.psbtBytes)),
    signBidAccept: (input) => signer.signBidAccept(checked(input, input.psbtBytes)),
    signChildRevealParentInputs: (input) => signer.signChildRevealParentInputs(checked(input, input.finalizePsbtBytes)),
    signBidCreatePsbt: (input) => signer.signBidCreatePsbt(input).pipe(map((signed) => {
      assertAskedPsbt(signed, input.psbtBytes, 'published');
      return signed;
    })),
    signMessage: (input) => signer.signMessage(input),
  };
}
