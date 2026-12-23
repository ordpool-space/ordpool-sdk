/**
 * What Core's reason for refusing a signed transaction says about the
 * transaction itself (validation.cpp and policy/rbf.cpp, v30.2).
 *
 * - `known`: the node has it, in its mempool or in a block;
 * - `coins-gone`: a coin is not there. Core says so of a coin somebody else
 *   spent and of a transaction in a block whose own outputs are spent;
 * - `conflict`: another transaction in the mempool spends one of its coins;
 * - `fee-too-low`: the node does not have it, and its fee is below what the
 *   mempool takes now.
 */
export type RefusalSays = 'known' | 'coins-gone' | 'conflict' | 'fee-too-low';

export const CORE_REFUSALS: Readonly<Record<string, RefusalSays>> = {
  'txn-already-in-mempool': 'known',
  'txn-already-known': 'known',
  'txn-same-nonwitness-data-in-mempool': 'known',
  'missing-inputs': 'coins-gone',
  'bad-txns-inputs-missingorspent': 'coins-gone',
  'insufficient fee': 'conflict',
  'too many potential replacements': 'conflict',
  'replacement-adds-unconfirmed': 'conflict',
  'bad-txns-spends-conflicting-tx': 'conflict',
  'bip125-replacement-disallowed': 'conflict',
  'txn-mempool-conflict': 'conflict',
  'min relay fee not met': 'fee-too-low',
  'mempool min fee not met': 'fee-too-low',
};

/**
 * The table's word for a `reject-reason` of `testmempoolaccept`, which is
 * Core's bare reason, so it is compared as a whole; null for any reason the
 * table does not list, from which nothing follows.
 */
export function whatRefusalSays(reason: string): RefusalSays | null {
  return Object.hasOwn(CORE_REFUSALS, reason) ? CORE_REFUSALS[reason] : null;
}
