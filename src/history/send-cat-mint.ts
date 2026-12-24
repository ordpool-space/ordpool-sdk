import { describeTxFailure, isSurelyUnsent } from '../cat21-broadcast/tx-failure-message.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { recordWalletHistory, type WalletHistoryStorage } from './wallet-history-store.js';
import { CoinSpentByPageError } from '../cat21-broadcast/send-unless-out.js';
import type { CatMintHistoryEntry } from './wallet-history.js';

/**
 * Keep a signed mint in the wallet history, send it, and mark it `not-sent`
 * when it surely did not go out (`isSurelyUnsent`); any other failure leaves it
 * open, and the node is asked later. Rejects with the failure of `send`.
 *
 * `mint.sentBefore`: whether the signed transaction may have reached a server
 * already, as from a wallet outside the browser, which can send by itself.
 *
 * A history that cannot be written does not stop the mint: unlike an inscribe,
 * whose second transaction would be lost, a mint is complete once it is sent.
 * `onKept` hears before sending whether it is on the list: null, or why not.
 * So the answer also stands when sending fails or its outcome stays unknown,
 * which is when a page must know whether there is anything to send again.
 */
export async function sendCatMint(
  mint: { hex: string; recipient: string; payer: string; sentBefore: boolean },
  storage: WalletHistoryStorage,
  send: (hex: string) => Promise<string>,
  onKept: (historyError: string | null) => void,
): Promise<string> {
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
  onKept(historyError);
  try {
    return await send(mint.hex);
  } catch (err) {
    const isUnsent = (err instanceof CoinSpentByPageError && !mint.sentBefore) || isSurelyUnsent(describeTxFailure(errorMessage(err)).code, mint);
    if (entry && isUnsent) {
      // A mark that cannot be written leaves the entry open, and the next check asks the node.
      await recordWalletHistory(storage, { ...entry, status: 'not-sent' }).catch(() => undefined);
    }
    throw err;
  }
}
