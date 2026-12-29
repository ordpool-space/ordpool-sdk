import { type TxFailureCode, failureCodesIn } from '../cat21-broadcast/tx-failure-message.js';
import type { InscribeErrorCode } from '../inscribe/inscribe-errors.js';

/** What a snapshot says about trying again with the form as it is. */
export interface RetrySnapshotFields {
  /**
   * Whether the last try that failed can be repeated with the same form: it
   * surely sent nothing, and what helps lies outside the form (waiting, room in
   * the browser, a network that answers). It belongs to that failure alone;
   * a page asks `awaitsClick`.
   */
  canRetryAsIs: boolean;
}

/**
 * The failures whose sentence says to try again and that no change of the form
 * answers. A fee the node refuses is not among them: only another fee helps.
 */
const HELP_IS_OUTSIDE_THE_FORM: ReadonlySet<string> = new Set<TxFailureCode | InscribeErrorCode>([
  'unconfirmed-chain-too-long', 'broadcast-busy', 'not-accepted-yet', 'signature-or-script-refused', 'coin-details-differ',
  'export-not-saved', 'pair-not-saved', 'package-check-unavailable', 'package-not-accepted',
]);

/**
 * `canRetryAsIs` of a try that failed. A refused pair has one code for every
 * reason, so there the node's own words decide (`refusedFor`); more than one
 * reason in them is no answer.
 */
export function retryAsIs({ failureCode, nothingSent, refusedFor = '' }: { failureCode: string; nothingSent: boolean; refusedFor?: string }): boolean {
  if (!nothingSent) return false;
  const reasons = failureCode === 'package-rejected' ? failureCodesIn(refusedFor) : [failureCode];
  return reasons.length === 1 && HELP_IS_OUTSIDE_THE_FORM.has(reasons[0]);
}

/**
 * `canRetryAsIs` of a click that ended before the wallet was asked, because the
 * coin read right before it got no usable answer (`preSignFailure`). The next
 * click reads the coin again, with every check, so it is the way on.
 */
export const readsAgainAsIs = ({ failureCode, isWalletAsked }: { failureCode: string; isWalletAsked: boolean }): boolean =>
  !isWalletAsked && failureCode === 'preview-failed';

/**
 * Whether a page may offer its action button, as far as the state of the
 * snapshot goes; the same for minting, transferring, bidding, accepting a bid
 * and inscribing. Whether the form can be paid for and everything is confirmed
 * (`resolvedFundingStatus`, `assetConsentGiven`, `acceptRefusal`) is asked beside it.
 *
 * After a declined signature the snapshot stays on `error`, with its sentence
 * on screen: nothing was sent and the form is still filled in, so the next
 * click asks the wallet again, after the same checks as the first. The same
 * after an inscribe that was refused because its content may already be on its
 * way (`repeat-not-confirmed`): the wallet was not asked, and the checkbox that
 * confirms the repeat is no change to the form. And the same after a try that
 * can be repeated as it is (`canRetryAsIs`). Every other
 * failure keeps the button off for as long as it is on screen, and `ErrorExit`
 * says what takes it away: a preview that works, or a change by the person when
 * nothing was sent. After an unclear answer only `reset()` or another wallet does.
 */
export function awaitsClick({ state, failureCode, canRetryAsIs }: { state: string; failureCode: string | null } & RetrySnapshotFields): boolean {
  if (state === 'ready' || state === 'parsed') return true;
  if (state !== 'error' || failureCode === null) return false;
  if (failureCode === 'wallet-declined' || failureCode === 'repeat-not-confirmed') return true;
  // The code is asked again, because coins that cannot be read later write their own and leave the field.
  return canRetryAsIs && (failureCode === 'package-rejected' || failureCode === 'preview-failed' || HELP_IS_OUTSIDE_THE_FORM.has(failureCode));
}
