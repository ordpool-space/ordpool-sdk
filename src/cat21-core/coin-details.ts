import * as btc from '@scure/btc-signer';

import { UNCHECKED_LINE } from '../cat21-fee/coin-card.js';
import { FundingBlockedError } from '../cat21-fee/funding-blocked-error.js';
import { COIN_DETAILS_DIFFER_CODE, COIN_DETAILS_UNREAD_CODE, type AnnotatedFundingUtxo, type FundingRecommendation, type LandingRefusal } from '../cat21-fee/funding-safety.js';
import { isSegWit } from '../cat21-script/address-format.js';
import { CoinDetailsDifferError, previousTransactionOf } from '../cat21-script/prepare-cat21-input.js';
import { type Network, toScureNetwork } from '../network.js';
import type { CoreFundingUtxo, UtxosPort } from './ports.js';
import { withoutActionInputs } from './select-funding.js';

/** A coin of the payment address, with the refusal when its details do not hold or could not be read. */
export type PayingCoin = CoreFundingUtxo & { landingRefusal?: LandingRefusal };

/**
 * The coins that may pay for an action: the port's list without the coins the
 * action itself spends (`withoutActionInputs`).
 *
 * A signature on a segwit input commits to the value of its coin, one on a
 * legacy input does not. A legacy coin is therefore held against the
 * transaction it comes from, here where the list is read: with other details
 * than that transaction says, or without that transaction, it stays in the
 * list and never pays.
 */
export async function readPayingCoins(
  port: UtxosPort,
  { paymentAddress, network }: { paymentAddress: string; network: Network },
  spentByAction: ReadonlyArray<{ txid: string; vout: number } | undefined> = [],
): Promise<PayingCoin[]> {
  const coins = withoutActionInputs(await port.spendableUtxos(paymentAddress), spentByAction);
  if (isSegWit(paymentAddress)) return coins;
  const script = btc.OutScript.encode(btc.Address(toScureNetwork(network)).decode(paymentAddress));
  return coins.map((coin) => {
    const refusal = refusalOf(coin, script);
    return refusal ? { ...coin, landingRefusal: refusal } : coin;
  });
}

function refusalOf(coin: CoreFundingUtxo, script: Uint8Array): LandingRefusal | null {
  if (!coin.transactionHex) return { code: COIN_DETAILS_UNREAD_CODE, userMessage: UNCHECKED_LINE.text, userMessageCounts: [], kind: 'hard' };
  try {
    previousTransactionOf(coin, script, coin.transactionHex);
    return null;
  } catch (err) {
    if (!(err instanceof CoinDetailsDifferError)) throw err;
    return { code: COIN_DETAILS_DIFFER_CODE, userMessage: err.message, userMessageCounts: [], kind: 'hard' };
  }
}

/** The error of an action no coin pays for without the person: which coin is in the way, and why. */
export function fundingBlockedBy(recommendation: FundingRecommendation<AnnotatedFundingUtxo>): FundingBlockedError | CoinDetailsDifferError {
  const coin = recommendation.recommended;
  return coin?.landingRefusal?.code === COIN_DETAILS_DIFFER_CODE
    ? new CoinDetailsDifferError(`${coin.txid}:${coin.vout}`, 'the previous transaction says otherwise')
    : new FundingBlockedError(recommendation);
}
