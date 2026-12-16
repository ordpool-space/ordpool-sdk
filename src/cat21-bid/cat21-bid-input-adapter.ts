import { prepareCat21Input, PrepareCat21InputArgs } from '../cat21-script/prepare-cat21-input.js';
import { Cat21BidBuyerInput } from './cat21-bid.types.js';

/**
 * Layer-2 input adapter for the BUYER side of the CAT-21 bid flow.
 *
 * The buyer-initiated bid PSBT has the seller's cat UTXO at input 0
 * (unsigned, referenced out-of-band — NOT prepared here) and the
 * buyer's funding UTXOs at inputs 1..N (prepared here). Thin wrapper
 * over the shared `prepareCat21Input`.
 */
export type PrepareBidBuyerInputArgs = PrepareCat21InputArgs;

export function prepareBidBuyerInput(args: PrepareBidBuyerInputArgs): Cat21BidBuyerInput {
  return prepareCat21Input(args);
}
