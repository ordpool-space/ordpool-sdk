import { formatTold, joinAssetNames, mentionsOf, tell, type NamedAsset, type ToldSentence } from '../cat21-core/asset-names.js';
import { feeRateInputError } from '../cat21-fee/fee-rate-input.js';
import { formatSatAmount, keepNumbersOnOneLine } from '../format/mempool-format.js';
import { MAX_REPLACED_TRANSACTIONS, type DescendantsRefusal } from './replacement-descendants.js';

/** Why a waiting transaction does not get a higher fee. `detail` is for a log line. */
export type FeeBumpRefusal =
  | DescendantsRefusal
  /** The transaction, its status or one of its coins could not be read. */
  | { reason: 'transaction-unread'; detail: string }
  | { reason: 'already-confirmed' }
  | { reason: 'unconfirmed-input' }
  /** An input that is not a plain coin of this wallet: somebody else's, or a script spend. */
  | { reason: 'foreign-input' }
  /** A website or an unknown source built it, and an output it pays could be waiting for a follow-up only its builder knows. */
  | { reason: 'follow-up-possible' }
  | { reason: 'content-unknown'; detail: string }
  | { reason: 'many-rare-sats' }
  | { reason: 'runestone' }
  | { reason: 'position-unknown'; assets: NamedAsset[] }
  /** On sats the waiting transaction pays as fee, or burned by it, and no replacement brings them back. */
  | { reason: 'asset-lost'; assets: NamedAsset[] }
  | { reason: 'fee-rate-invalid'; feeRatePerVbyte: number }
  | { reason: 'fee-too-low'; minimumFeeSats: number; minimumFeeRatePerVbyte: number }
  /** No output of the wallet can pay it and no coin adds enough. */
  | { reason: 'no-coin'; requiredSats: number }
  /** Like `no-coin`, but coins that might have done it could not be checked. */
  | { reason: 'coins-unchecked'; detail: string };

const NOTHING_CHANGED = 'The waiting transaction stays as it is.';

/** The refusal as a person reads it, with the lists behind its counts. */
export function feeBumpRefusalSentence(refusal: FeeBumpRefusal): ToldSentence {
  return formatTold(sentence(refusal), keepNumbersOnOneLine);
}

const names = (assets: NamedAsset[]): ToldSentence => joinAssetNames(mentionsOf(assets));

function sentence(refusal: FeeBumpRefusal): ToldSentence {
  switch (refusal.reason) {
    case 'transaction-unread': return tell`The transaction could not be read completely, so its fee cannot be raised right now. ${NOTHING_CHANGED} Try again in a moment.`;
    case 'already-confirmed': return tell`This transaction is already confirmed, so there is no fee left to raise.`;
    case 'unconfirmed-input': return tell`This transaction spends a coin from an earlier transaction that is not confirmed yet. Its fee can be raised once the earlier transaction is confirmed.`;
    case 'foreign-input': return tell`This transaction spends a coin that this wallet cannot sign for on its own, so its fee cannot be raised here.`;
    case 'follow-up-possible': return tell`This transaction was not built in this wallet and pays an address that may be waiting for a second transaction, for example an inscription. Raising the fee would replace it and could make that second transaction worthless, so it is not offered.`;
    case 'content-unknown': return tell`Not every coin in this transaction could be checked for assets, so its fee cannot be raised right now. ${NOTHING_CHANGED} Try again in a moment.`;
    case 'many-rare-sats': return tell`A coin in this transaction carries more rare sats than can be followed one by one, so its fee cannot be raised here.`;
    case 'runestone': return tell`This transaction carries a rune instruction whose result could change with a new fee, so its fee cannot be raised here.`;
    case 'position-unknown': return tell`It is not known where ${names(refusal.assets)} would end up, so the fee cannot be raised here.`;
    case 'asset-lost': return tell`${names(refusal.assets)} would be lost with this transaction, and a higher fee cannot bring that back. The fee cannot be raised here.`;
    case 'fee-rate-invalid': return tell`${feeRateInputError(refusal.feeRatePerVbyte) ?? 'Enter a fee rate.'}`;
    case 'fee-too-low': return tell`The new fee is too low for the network to accept the replacement. It takes at least ${String(refusal.minimumFeeRatePerVbyte)} sat/vB, ${formatSatAmount(refusal.minimumFeeSats)} in total.`;
    case 'no-coin': return tell`No change in this transaction can pay the higher fee, and there is no confirmed coin without assets that could be added. It takes a coin of at least ${formatSatAmount(refusal.requiredSats)}.`;
    case 'coins-unchecked': return tell`No change in this transaction can pay the higher fee, and not every coin that could be added could be checked for assets. ${NOTHING_CHANGED} Try again in a moment.`;
    case 'descendants-unread': return tell`It could not be read which later transactions build on this one, so its fee cannot be raised right now. ${NOTHING_CHANGED} Try again in a moment.`;
    case 'too-many-replaced': return tell`Too many later transactions build on this one. The network replaces at most ${String(MAX_REPLACED_TRANSACTIONS)} at once, so the fee cannot be raised.`;
    case 'descendant-reveal': return tell`An inscription is waiting for this transaction (${refusal.txid}). A higher fee would replace the transaction, and the inscription would never be made, so it is not offered.`;
    case 'own-follow-up': return tell`Your later transaction ${refusal.txid} spends a coin from this one and would disappear with a higher fee here. Raise the fee of that later transaction instead.`;
    case 'descendant-mints-cat': return tell`A later transaction (${refusal.txid}) mints a cat with a coin from this one. A higher fee would undo that mint, so it is not offered.`;
    case 'descendant-moves-asset': return tell`A later transaction (${refusal.txid}) already moves an asset from this one, or its coin could not be checked. A higher fee would undo it, so it is not offered.`;
  }
}

/** Thrown by `executeFeeBump` when the fee cannot be raised. `message` is the sentence a person reads. */
export class FeeBumpRefusedError extends Error {
  readonly refusal: FeeBumpRefusal;
  constructor(refusal: FeeBumpRefusal) {
    super(feeBumpRefusalSentence(refusal).text);
    this.name = 'FeeBumpRefusedError';
    this.refusal = refusal;
  }
}

/** Thrown by `executeFeeBump`, before anything is signed, when the replacement is no longer the one the preview showed. */
export class FeeBumpChangedError extends Error {
  constructor() {
    super('Something changed since the new fee was shown. Nothing was signed. Look at the new fee again and confirm it.');
    this.name = 'FeeBumpChangedError';
  }
}
