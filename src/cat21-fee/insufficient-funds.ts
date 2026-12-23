/**
 * What to tell a person, and an agent, when no coin of the wallet pays for
 * the action (`insufficient`): which of the three cases it is, how much to
 * send where, and the sentence. The SDK pays an action from one coin, never
 * from several, so the amount is the value of one new coin.
 */
import { amountSentence, sentenceWithFiat, type SentencePart } from '../format/amount-sentence.js';
import type { AnnotatedFundingUtxo } from './funding-safety.js';

type PayingCoin = Pick<AnnotatedFundingUtxo, 'value' | 'bucket'>;

/**
 * Why nothing covers:
 *   - `no-coins`: the wallet has no coin to pay with;
 *   - `too-little`: all its coins together hold less than needed;
 *   - `no-single-coin`: together they hold enough, but no coin does alone.
 */
export type InsufficientFundsKind = 'no-coins' | 'too-little' | 'no-single-coin';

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
  const kind: InsufficientFundsKind = usable.length === 0 ? 'no-coins'
    : requiredSats !== null && usable.reduce((sum, c) => sum + c.value, 0) >= requiredSats ? 'no-single-coin'
      : 'too-little';
  const userMessageParts = sentence(kind, SUBJECT[args.action], requiredSats, paymentAddress);
  return { code: 'insufficient-funds', kind, userMessage: sentenceWithFiat(userMessageParts, null), userMessageParts, requiredSats, paymentAddress };
}

function sentence(kind: InsufficientFundsKind, subject: string, requiredSats: number | null, address: string): SentencePart[] {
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

/**
 * A snapshot write that sets the funding status brings the matching
 * `insufficientFunds`, null unless the write says otherwise, so the sentence
 * never outlives its status.
 */
export function withInsufficientFunds<T extends { resolvedFundingStatus?: unknown; insufficientFunds?: InsufficientFunds | null }>(next: T): T {
  return 'resolvedFundingStatus' in next && next.insufficientFunds === undefined ? { ...next, insufficientFunds: null } : next;
}
