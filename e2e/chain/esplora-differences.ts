/**
 * Where electrs and rbitcoin answer differently, agreed one by one. Every chain
 * spec that asks both reads the differences here and expects each server's own
 * answer, so a difference that is not in this table fails, and so does one that
 * went away.
 */
const UNKNOWN_HASH = '11'.repeat(32);

/** rbitcoin says that it does not know the thing asked for; electrs answers as if it did. */
export const GET_DIFFERENCES = [
  { path: `/tx/${UNKNOWN_HASH}/outspend/0`, electrs: { status: 200, body: { spent: false } }, rbitcoin: { status: 404 } },
  { path: `/block/${UNKNOWN_HASH}/status`, electrs: { status: 200, body: { in_best_chain: false } }, rbitcoin: { status: 404 } },
] as const;

/**
 * A transaction of a block whose outputs are all spent, tested and sent again.
 * electrs hands on what bitcoind says, which knows a transaction by its unspent
 * outputs only; rbitcoin knows every transaction of the chain.
 */
export const SPENT_ON_REFUSAL = {
  electrs: { tested: 'missing-inputs', sent: 'bad-txns-inputs-missingorspent' },
  rbitcoin: { tested: 'txn-already-known', sent: 'txn-already-known' },
} as const;

/**
 * A transaction of a block, tested again after bitcoind wrote its coin cache
 * out. bitcoind recognises the transaction by outputs in that cache only, so
 * electrs hands on that its inputs are missing.
 */
export const IN_A_BLOCK_REFUSAL = { electrs: 'missing-inputs', rbitcoin: 'txn-already-known' } as const;
