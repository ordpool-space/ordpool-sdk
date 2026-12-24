/**
 * What to tell a person, and an agent, when no coin of the wallet pays for
 * the action (`insufficient`): which case it is, how much to
 * send where, and the sentence. The SDK pays an action from one coin, never
 * from several, so the amount is the value of one new coin.
 */
import { amountSentence, sentenceWithFiat, type SentencePart } from '../format/amount-sentence.js';
import { ownChangeUnderway } from '../cat21-core/own-spends.js';
import type { Network } from '../network.js';
import { expertRequiredCause, type AnnotatedFundingUtxo } from './funding-safety.js';

type PayingCoin = Pick<AnnotatedFundingUtxo, 'value' | 'bucket'>;

/**
 * Why nothing covers:
 *   - `no-coins`: the wallet has no coin to pay with;
 *   - `too-little`: all its coins together hold less than needed;
 *   - `no-single-coin`: together they hold enough, but no coin does alone;
 *   - `waiting-for-block`: the change of a transaction sent from this page
 *     covers it, once that transaction is in a block.
 */
export type InsufficientFundsKind = 'no-coins' | 'too-little' | 'no-single-coin' | 'waiting-for-block';

/** The action nothing pays for, as the sentence names it. */
export type FundedAction = 'mint' | 'inscribe' | 'transfer' | 'create-bid';

export interface InsufficientFunds {
  code: 'insufficient-funds';
  kind: InsufficientFundsKind;
  /** The sentence to show, word for word. */
  userMessage: string;
  /** The same sentence for `sentenceWithFiat`, which adds the value of the amount in the visitor's currency. */
  userMessageParts: SentencePart[];
  /**
   * The smallest coin that pays for the action on its own at this fee rate:
   * exactly this much covers, one sat less does not. Null while an input the
   * price depends on (the fee rate, the content, the price) is missing.
   */
  requiredSats: number | null;
  /** The wallet's payment address, where the new coin has to arrive. */
  paymentAddress: string;
}

const SUBJECT: Record<FundedAction, string> = {
  mint: 'this mint', inscribe: 'this inscription', transfer: 'this transfer', 'create-bid': 'this bid',
};

export function insufficientFunds(args: {
  action: FundedAction;
  /** The coins that may pay: without the coins the action itself spends. */
  candidates: ReadonlyArray<PayingCoin>;
  requiredSats: number | null;
  paymentAddress: string;
}): InsufficientFunds {
  const { requiredSats, paymentAddress } = args;
  // A coin known to carry assets, or that could not be read, is not money to
  // pay with. A coin below the requirement is not scanned, so it counts.
  const usable = args.candidates.filter((c) => c.bucket !== 'assets' && c.bucket !== 'failed');
  const kind = usable.length === 0 ? 'no-coins'
    : requiredSats !== null && usable.reduce((sum, c) => sum + c.value, 0) >= requiredSats ? 'no-single-coin'
      : 'too-little';
  const userMessageParts = sentence(kind, SUBJECT[args.action], requiredSats, paymentAddress);
  return { code: 'insufficient-funds', kind, userMessage: sentenceWithFiat(userMessageParts, null), userMessageParts, requiredSats, paymentAddress };
}

function sentence(kind: Exclude<InsufficientFundsKind, 'waiting-for-block'>, subject: string, requiredSats: number | null, address: string): SentencePart[] {
  const send = requiredSats === null ? [`Send bitcoin to ${address}`] : amountSentence`Send at least ${{ sats: requiredSats }} to ${address}`;
  switch (kind) {
    case 'no-coins':
      return ['There is no bitcoin in your wallet to pay with. ', ...send, ' to continue.'];
    case 'too-little':
      return [`There is not enough bitcoin in your wallet to pay for ${subject} at this fee rate. `, ...send, ', or lower the fee rate.'];
    case 'no-single-coin':
      return [`No single coin in your wallet is large enough to pay for ${subject} at this fee rate. `, ...send, ' in one payment, or lower the fee rate.'];
  }
}

/**
 * `insufficientFunds` for a plan or a snapshot: null unless its status is
 * `insufficient` and the requirement was measured.
 */
export function insufficientFundsOf(
  action: FundedAction,
  paymentAddress: string,
  plan: { status: string | null; requiredSats: number | null; candidates: ReadonlyArray<PayingCoin> },
): InsufficientFunds | null {
  if (plan.status !== 'insufficient' || !plan.requiredSats) return null;
  return insufficientFunds({ action, candidates: plan.candidates, requiredSats: plan.requiredSats, paymentAddress });
}

const WAITING_FOR_BLOCK = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';

/** The fields of a snapshot write that say whether a coin pays. */
interface FundingWrite {
  resolvedFundingStatus?: unknown;
  resolvedFundingUtxo?: unknown;
  insufficientFunds?: InsufficientFunds | null;
  fundingRecommendation?: { recommended: AnnotatedFundingUtxo | null };
}

/** Whose change a waiting person waits for, and how much has to be covered. */
export interface FundingPayer {
  paymentAddress: string;
  network: Network;
  requiredSats: number | null;
}

/** The connected wallet as the payer; null without one. */
export function payerOf(wallet: { paymentAddress: string } | null, network: Network, requiredSats: number | null): FundingPayer | null {
  return wallet && { paymentAddress: wallet.paymentAddress, network, requiredSats };
}

/**
 * A snapshot write that sets the funding status brings the matching
 * `insufficientFunds`, null unless the write says otherwise, so the sentence
 * never outlives its status.
 *
 * A wallet whose change is still on its way is told to wait, not to send more
 * bitcoin. That is so when nothing covers, and when the coin that would is that
 * change, which the indexes cannot read before it is in a block. A coin the
 * person chose is never talked over.
 */
export function withInsufficientFunds<T extends FundingWrite>(
  next: T,
  payer: FundingPayer | null,
): T {
  if (!('resolvedFundingStatus' in next)) return next;
  const shortfall = next.insufficientFunds ?? null;
  const requiredSats = shortfall ? shortfall.requiredSats : payer?.requiredSats ?? null;
  const told = { ...next, insufficientFunds: shortfall };
  if (!payer) return told;
  const recommended = next.fundingRecommendation?.recommended ?? null;
  const unread = next.resolvedFundingStatus === 'expert-required' && !next.resolvedFundingUtxo
    && next.fundingRecommendation && expertRequiredCause(next.fundingRecommendation) === 'unknown-content' ? recommended : null;
  if (!shortfall && !unread) return told;
  const underway = ownChangeUnderway(payer.paymentAddress, payer.network, requiredSats);
  if (unread ? !underway.includes(unread.txid) : underway.length === 0) return told;
  return {
    ...next,
    insufficientFunds: {
      code: 'insufficient-funds', kind: 'waiting-for-block', userMessage: WAITING_FOR_BLOCK, userMessageParts: [WAITING_FOR_BLOCK],
      requiredSats, paymentAddress: payer.paymentAddress,
    },
  };
}
