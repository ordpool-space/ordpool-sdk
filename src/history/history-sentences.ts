import type { HistoryFinding } from './check-history-entry.js';
import { AMOUNT_BACK_SENT, OPEN_INSCRIBE_AMOUNT_LEFT } from './open-sends.js';
import type { InscribeHistoryEntry, WalletHistoryEntry } from './wallet-history.js';

/**
 * - `resend`: send the kept signed transaction again (`resendFromWalletHistory`);
 * - `remove`: take the entry off the list (`removeFromWalletHistory`);
 * - `discard`: the same for an export, after the person confirmed `DISCARD_EXPORT_CONFIRMATION`.
 */
export type HistoryAction = 'resend' | 'remove' | 'discard';

/** The text of the button for each action. */
export const HISTORY_ACTION_LABELS: Record<HistoryAction, string> = {
  resend: 'Send again',
  remove: 'Remove from this list',
  discard: 'Discard',
};

/** What a person confirms before an export is discarded. */
export const DISCARD_EXPORT_CONFIRMATION =
  'Discard this only if you did not send the first transaction and never will. Without the second one your inscription is lost.';

type Told = { sentence: string; action: HistoryAction | null };
const told = (sentence: string, action: HistoryAction | null = null): Told => ({ sentence, action });

const BOTH = {
  'missing': told('Our node does not know this transaction any more. It may have been dropped or replaced. You can send the same signed transaction again. Your wallet is not asked, and the fee stays the same.', 'resend'),
  'replaced-unconfirmed': told('Another transaction spends the same coin. We are waiting to see which one is confirmed.'),
  'unavailable': told('We could not check this transaction just now. We will ask again.'),
};

const INSCRIBE: Record<HistoryFinding, Told> = {
  ...BOTH,
  'waiting': told('Your inscription was sent. Waiting for it to be confirmed in a block.'),
  'confirmed': told('Your inscription is confirmed.'),
  'commit-only': told('The first transaction is out, the second is not yet. Sending it again.'),
  'replaced-confirmed': told('The coin that paid for this inscription was spent in another transaction, so this one cannot be confirmed any more.', 'remove'),
  'not-sent': told('The network did not accept these transactions, so nothing was sent.'),
  'exported': told('You exported this transaction to sign it. If you sent it from your wallet, keep this page open or come back in this browser, so the second one can follow.', 'discard'),
  'exported-obsolete': told('This exported transaction cannot be sent any more, because its coin was spent in another one. We removed it from this list.'),
};

const CAT_MINT: Record<Exclude<HistoryFinding, 'commit-only' | 'exported' | 'exported-obsolete'>, Told> = {
  ...BOTH,
  'waiting': told('Your mint was sent. Waiting for it to be confirmed in a block.'),
  'confirmed': told('Your cat is confirmed.'),
  'replaced-confirmed': told('The coin that paid for this mint was spent in another transaction, so this one cannot be confirmed any more.', 'remove'),
  'not-sent': told('The network did not accept this mint, so nothing was sent.'),
};

/** What an entry's stored status stands for until the node was asked. */
const FINDING_OF_STATUS: Record<WalletHistoryEntry['status'], HistoryFinding> = {
  'exported': 'exported', 'pending': 'waiting', 'commit-only': 'commit-only', 'commit-missing': 'missing',
  'missing': 'missing', 'not-sent': 'not-sent', 'confirmed': 'confirmed',
};

/**
 * What a page says about an entry, and the button that goes with it.
 * `finding` is the entry's in the last refresh (`WalletHistoryRefresh.checked`),
 * undefined when it has none: then the stored status speaks, without a button,
 * because what may be done depends on what the node knows now.
 *
 * No button removes an entry whose amount waits or is on its way back: the key
 * would go with it.
 */
export function historySentence(entry: Pick<WalletHistoryEntry, 'kind' | 'status'> & Pick<InscribeHistoryEntry, 'amountWaits' | 'amountBack'>, finding: HistoryFinding | undefined): Told {
  if (entry.amountBack) return told(AMOUNT_BACK_SENT);
  if (entry.amountWaits) return told(OPEN_INSCRIBE_AMOUNT_LEFT);
  const sentences: Partial<Record<HistoryFinding, Told>> = entry.kind === 'inscribe' ? INSCRIBE : CAT_MINT;
  const found = sentences[finding ?? FINDING_OF_STATUS[entry.status]] ?? BOTH.unavailable;
  return finding === undefined ? { ...found, action: null } : found;
}
