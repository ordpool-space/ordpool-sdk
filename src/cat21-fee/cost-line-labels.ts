/**
 * The words of the cost line, the one-line total above the ledger that a mint,
 * inscribe, transfer, offer or sale form shows: its lead, the toggle that opens
 * the ledger, that toggle's accessible name, and the link and heading of the
 * coin list a person opens from the ledger to pick the funding coin.
 *
 * Every surface takes them from here (ordpool.space, cat21.space, cubes and
 * cat21-wallet), so a person reads the same words on each. The ledger's own row
 * labels are `LEDGER_LABELS`.
 */
export const COST_LINE_LABELS = {
  /** The lead when the person spends: mint, inscribe, transfer, a buy offer, buying a listing. */
  pay: 'You pay',
  /** The lead when the person is paid: selling a cat, accepting an offer. */
  receive: 'You receive',
  /** The toggle that opens the ledger under the line. */
  details: 'Details',
  /** The toggle's accessible name on a line led by `pay`. */
  payDetailsAria: 'Cost details',
  /** The toggle's accessible name on a line led by `receive`. */
  receiveDetailsAria: 'Proceeds details',
  /**
   * The link in the ledger's `LEDGER_LABELS.paidFrom` row that opens the coin list to pick
   * another funding coin. It keeps this label while the list is open. A verb, unrelated to
   * `LEDGER_LABELS.change` ("Change back to you"), the row of the change output.
   */
  changeCoin: 'Change',
  /** The heading of the coin list that link opens. `COIN_LIST_TITLE` is a deprecated name for it. */
  payFromHeading: 'Pay from',
  /**
   * The lead in place of `pay` while no wallet is connected, on a line showing a
   * pre-connect estimate (`estimateMintBeforeConnect` and its siblings).
   */
  payEstimate: 'You pay about',
  /**
   * The note under an estimated line. "A typical coin" is any coin that leaves
   * change: the estimate holds for all of them, and the connected wallet's
   * address types and coins make it exact.
   */
  estimateNote: 'Estimate for a typical coin. The exact price shows once your wallet is connected.',
  /** The lead on accept-offer while the price is the offer's unchecked claim (`unverifiedPreview`). */
  receiveClaimed: 'The offer pays',
  /** The note under a line led by `receiveClaimed`. */
  claimedNote: 'What the offer says. It is checked against your cat once your wallet is connected.',
} as const;
