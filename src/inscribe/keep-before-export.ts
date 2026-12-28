import { Observable, defer, from, switchMap } from 'rxjs';

import { coinsOfPsbt } from '../history/check-history-entry.js';
import { readWalletHistory, withoutOneTimeKey, type InscribeHistoryEntry } from '../history/wallet-history.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import { InscribeInputError } from './inscribe-errors.js';
import type { SignedCommitAndReveal } from './inscribe-package-broadcast.js';
import type { CreateInscribeTransactionsResult } from './inscription.service.helper.js';

/** What the page says beside an exported commit, before the person takes it to their wallet. */
export const EXPORT_COMMIT_WARNING =
  'Only sign it in your wallet, do not broadcast it there. This page sends it together with the second transaction, and without that one your inscription is lost.';

/** The export prompt of an inscribe, and who is told that the commit goes out to it. */
interface ExportArgs {
  promptForSignedPsbt?(unsigned: { base64: string; hex: string }): Observable<string>;
  onCommitHandedOut?(kept: InscribeHistoryEntry): void;
}

/**
 * The prompt of a wallet outside the browser, asked only once the finished
 * reveal is in the wallet history as `exported`.
 *
 * Such a wallet can send the commit by itself, and only the reveal gets the
 * inscription out of it. So the reveal is kept before the commit is handed
 * out, with the key of the commit output, and a storage that cannot keep them
 * means nothing is handed out. The entry stays when the person closes the dialog: whether the commit was sent
 * is seen by the node (`refreshWalletHistory`). `onCommitHandedOut` is called
 * between the two: before it nothing can have been sent.
 */
export function keptBeforeExport(
  { promptForSignedPsbt: prompt, onCommitHandedOut }: ExportArgs,
  storage: WalletHistoryStorage,
  built: Pick<CreateInscribeTransactionsResult, 'commitPsbt' | 'commitTxid' | 'revealHex' | 'revealTxid'>,
  whose: Pick<SignedCommitAndReveal, 'inscriptionCount' | 'recipients' | 'payer' | 'ordinalsAddress' | 'contentId' | 'oneTimeKey'>,
): ExportArgs['promptForSignedPsbt'] {
  if (!prompt) return undefined;
  const ids = Array.from({ length: whose.inscriptionCount }, (_, i) => `${built.revealTxid}i${i}`);
  return (unsigned) => defer(() => {
    const entry: InscribeHistoryEntry = {
      v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [...new Set(whose.recipients)], payer: whose.payer, ordinalsAddress: whose.ordinalsAddress,
      commit: { txid: built.commitTxid, hex: null }, reveal: { txid: built.revealTxid, hex: built.revealHex },
      inscriptionIds: ids, commitInputs: coinsOfPsbt(built.commitPsbt), status: 'exported', oneTimeKey: whose.oneTimeKey,
      ...(whose.contentId === undefined ? {} : { contentId: whose.contentId }),
    };
    return from(keep(storage, entry)).pipe(switchMap(() => {
      onCommitHandedOut?.(withoutOneTimeKey(entry));
      return prompt(unsigned);
    }));
  });
}

async function keep(storage: WalletHistoryStorage, entry: InscribeHistoryEntry): Promise<void> {
  try {
    await recordWalletHistory(storage, entry);
  } catch (err) {
    const older = await hasExports(storage);
    throw new InscribeInputError(
      'export-not-saved',
      `the reveal of an exported commit could not be stored: ${err instanceof Error ? err.message : String(err)}`,
      `Your browser has no room left to keep the second transaction, so there is nothing to sign yet. ${older ? 'Discard an older export below. ' : ''}If you inscribed a lot in the last hour, wait until that has six confirmations, then try again. Do not clear the data of this site: it may hold transactions you still need.`,
    );
  }
}

/** Whether the list holds an export the person could discard. A list that cannot be read offers none. */
async function hasExports(storage: WalletHistoryStorage): Promise<boolean> {
  try {
    return readWalletHistory(await storage.load()).some((e) => e.status === 'exported');
  } catch {
    return false;
  }
}
