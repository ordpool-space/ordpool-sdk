/**
 * `ordpool-sdk/funding-view`: every string a funding coin card, the coin list
 * and the funding notice show, plus the fee row they read.
 *
 * A subpath so a page or a component test renders the cards without the
 * package barrel, whose wallet connectors pull sats-connect and axios into the
 * bundle. `walletPickerView` is not here: it detects installed wallets and so
 * needs the connector graph.
 */
export * from '../cat21-fee/candidate-fees.js';
export { insufficientFunds, type FundedAction, type InsufficientFunds, type InsufficientFundsKind } from '../cat21-fee/insufficient-funds.js';
export * from '../cat21-fee/coin-card.js';
export type { AssetKind, AssetLink, LandingInfoFields, NamedAsset, SentenceCount, ToldSentence } from '../cat21-core/asset-names.js';
export * from '../cat21-fee/funding-notice-view.js';
export * from '../cat21-fee/ledger-labels.js';
export * from '../cat21-fee/fee-tier-labels.js';
export * from '../cat21-fee/fee-tier-marker.js';
export * from '../cat21-fee/cost-line-labels.js';
export * from '../cat21-fee/proceeds-ledger.js';
export { formatSatAmount } from '../format/mempool-format.js';
export { satsWithFiat, sentenceWithFiat, type FiatRate, type SentencePart } from '../format/amount-sentence.js';
