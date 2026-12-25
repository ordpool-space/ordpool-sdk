/**
 * Whether a page may offer its action button, as far as the state of the
 * snapshot goes; the same for minting, transferring, bidding, accepting a bid
 * and inscribing. Whether the form can be paid for and everything is confirmed
 * (`resolvedFundingStatus`, `assetConsentGiven`, `acceptRefusal`) is asked beside it.
 *
 * After a declined signature the snapshot stays on `error`, with its sentence
 * on screen: nothing was sent and the form is still filled in, so the next
 * click asks the wallet again, after the same checks as the first. Every other
 * failure keeps the button off, because it does not say that a second try is safe.
 */
export function awaitsClick({ state, failureCode }: { state: string; failureCode: string | null }): boolean {
  return state === 'ready' || state === 'parsed' || (state === 'error' && failureCode === 'wallet-declined');
}
