import { describeTxFailure, type TxFailureCode } from '../cat21-broadcast/tx-failure-message.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { recordWalletHistory, type WalletHistoryStorage } from './wallet-history-store.js';
import type { CatMintHistoryEntry } from './wallet-history.js';

/**
 * Failures after which the transaction is surely on no node. Any other one
 * leaves the mint open: it may have been sent, so the node is asked later.
 */
const REFUSED: ReadonlySet<TxFailureCode> = new Set<TxFailureCode>([
  'fee-below-relay-minimum', 'replacement-fee-too-low', 'unconfirmed-chain-too-long', 'fee-above-node-maximum', 'not-standard', 'broadcast-busy',
]);

/**
 * Keep a signed mint in the wallet history, send it, and mark it `not-sent`
 * when it was clearly refused. Rejects with the failure of `send`.
 *
 * A history that cannot be written does not stop the mint: unlike an inscribe,
 * whose second transaction would be lost, a mint is complete once it is sent.
 * `historyError` then says why it is on no list.
 */
export async function sendCatMint(
  mint: { hex: string; recipient: string; payer: string },
  storage: WalletHistoryStorage,
  send: (hex: string) => Promise<string>,
): Promise<{ txId: string; historyError: string | null }> {
  let entry: CatMintHistoryEntry | null = null;
  let historyError: string | null = null;
  try {
    const made: CatMintHistoryEntry = {
      v: 2, kind: 'cat-mint', createdAt: Date.now(), recipients: [mint.recipient], payer: mint.payer,
      tx: { txid: txidOf(mint.hex), hex: mint.hex }, status: 'pending',
    };
    await recordWalletHistory(storage, made);
    entry = made;
  } catch (err) {
    historyError = errorMessage(err);
  }
  try {
    return { txId: await send(mint.hex), historyError };
  } catch (err) {
    if (entry && REFUSED.has(describeTxFailure(errorMessage(err)).code)) {
      // A mark that cannot be written leaves the entry open, and the next check asks the node.
      await recordWalletHistory(storage, { ...entry, status: 'not-sent' }).catch(() => undefined);
    }
    throw err;
  }
}
