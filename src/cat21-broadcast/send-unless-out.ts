import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { rememberOwnSpend, startSending } from '../cat21-core/own-spends.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { ownTxid } from './broadcast-response.js';
import { COIN_GONE_REASONS, COIN_SPENT_SENTENCES, describeTxFailure, type CoinSpentAction } from './tx-failure-message.js';

/** The coin a signed transaction pays with is spent, and the node does not say that this very transaction spent it. The message starts with the sentence for the person. */
export class CoinSpentUnsureError extends Error {
  constructor(action: CoinSpentAction, readonly detail: string) {
    super(`${COIN_SPENT_SENTENCES[action]} (${detail})`);
    this.name = 'CoinSpentUnsureError';
  }
}

/** Another transaction sent from this page spends a coin of this one, so it was not sent. */
export class CoinSpentByPageError extends CoinSpentUnsureError {}

/**
 * Send a signed transaction and return its txid, also when the node has it
 * already: a wallet outside the browser can send what it signed by itself, and
 * then the action worked.
 *
 * Core calls a coin missing or spent both for a coin somebody else spent and
 * for a transaction that is in a block and out of its coin cache
 * (validation.cpp:855-870, v30.2). So the node is asked for the transaction;
 * without a clear answer nothing is claimed (`CoinSpentUnsureError`), because a
 * person told that nothing was sent would do it a second time.
 *
 * The txid is the one of the signed bytes; an answer that names another one
 * leaves the outcome open (`BroadcastOutcomeUnknownError`).
 *
 * A transaction that spends a coin of another one sent from this page is not
 * sent (`CoinSpentByPageError`).
 *
 * Once the node has the transaction, this page pays with none of its coins
 * again (`rememberOwnSpend`).
 */
export async function sendUnlessOut(
  signedHex: string,
  action: CoinSpentAction,
  node: { send(signedHex: string): Promise<string>; txStatus(txid: string): Promise<TxChainStatus> },
): Promise<string> {
  const { taken, end } = startSending(signedHex);
  if (taken !== null) throw new CoinSpentByPageError(action, `${taken} is spent by another transaction sent from this page`);
  try {
    const txid = await sendOrFind(signedHex, action, node);
    rememberOwnSpend(signedHex);
    return txid;
  } finally {
    end();
  }
}

async function sendOrFind(
  signedHex: string,
  action: CoinSpentAction,
  node: { send(signedHex: string): Promise<string>; txStatus(txid: string): Promise<TxChainStatus> },
): Promise<string> {
  const txid = () => btc.Transaction.fromRaw(hex.decode(signedHex), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }).id;
  let answered: string;
  try {
    answered = await node.send(signedHex);
  } catch (err) {
    const reason = errorMessage(err);
    if (describeTxFailure(reason).code === 'already-sent') return txid();
    if (!COIN_GONE_REASONS.some((r) => reason.toLowerCase().includes(r))) throw err;
    const sent = txid();
    const status = await node.txStatus(sent).catch((e: unknown) => `status unavailable: ${errorMessage(e)}`);
    if (status === 'mempool' || status === 'confirmed') return sent;
    throw new CoinSpentUnsureError(action, `${reason}; ${sent}: ${status}`);
  }
  return ownTxid(signedHex, answered);
}
