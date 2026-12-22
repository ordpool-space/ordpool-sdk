/**
 * @test-kind unit
 * Real:   describeTxFailure, txFailureFields, isSurelyUnsent
 * Faked:  nothing
 * Proves: each Bitcoin Core v30.2 reject reason, as electrs and bitcoind
 *         relay it, maps to its own plain sentence with what to do; a wallet
 *         refusal and an unreachable network get theirs; a builder message
 *         that merely mentions dust is not read as a node refusal; no error
 *         means no message; only a refusal by the node, of a transaction never sent
 *         before, says that surely nothing went out
 */
import { describe, expect, it } from '@jest/globals';

import {
  coinsUnavailableFailure, describeTxFailure, isSurelyUnsent, NO_TX_FAILURE, bidUnreadableFailure,
  previewFailure, sendFailure, txFailureFields,
} from './tx-failure-message.js';

// electrs' wrapping of a bitcoind sendrawtransaction refusal.
const electrs = (message: string) => `sendrawtransaction RPC error: {"code":-26,"message":"${message}"}`;

describe('describeTxFailure: Core v30.2 reject reasons', () => {
  it.each([
    // src/validation.cpp, with the debug string Core appends
    [electrs('min relay fee not met, 100 < 141'), 'fee-below-relay-minimum'],
    [electrs('mempool min fee not met, 141 < 282'), 'fee-below-relay-minimum'],
    [electrs('mempool full'), 'fee-below-relay-minimum'],
    [electrs('insufficient fee, rejecting replacement abc, not enough additional fees to relay; 0.00000002 < 0.0000002'), 'replacement-fee-too-low'],
    [electrs('too many potential replacements, rejecting replacement abc; too many potential replacements (101 > 100)'), 'replacement-fee-too-low'],
    [electrs('bad-txns-inputs-missingorspent'), 'inputs-missing-or-spent'],
    [electrs('txn-mempool-conflict'), 'inputs-missing-or-spent'],
    [electrs('bad-txns-spends-conflicting-tx'), 'inputs-missing-or-spent'],
    [electrs('txn-already-in-mempool'), 'already-sent'],
    [electrs('txn-already-known'), 'already-sent'],
    [electrs('txn-same-nonwitness-data-in-mempool'), 'already-sent'],
    [electrs('bip125-replacement-disallowed'), 'inputs-missing-or-spent'],
    [electrs('replacement-adds-unconfirmed, replacement ab adds unconfirmed input'), 'inputs-missing-or-spent'],
    [electrs('too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]'), 'unconfirmed-chain-too-long'],
    [electrs('max feerate exceeded'), 'fee-above-node-maximum'],
    [electrs('bad-txns-nonstandard-inputs'), 'not-standard'],
    [electrs('non-final'), 'not-standard'],
    [electrs('mempool-script-verify-flag-failed (Signature must be zero for failed CHECK(MULTI)SIG operation)'), 'not-standard'],
    [electrs('mandatory-script-verify-flag-failed (Invalid Schnorr signature)'), 'not-standard'],
    // src/policy/policy.cpp
    [electrs('dust'), 'not-standard'],
    [electrs('tx-size'), 'not-standard'],
    [electrs('scriptpubkey'), 'not-standard'],
    [electrs('version'), 'not-standard'],
    // src/rpc/mempool.cpp and src/common/messages.cpp, as bitcoind's RPC reports them
    ['missing-inputs', 'inputs-missing-or-spent'],
    ['dust', 'not-standard'],
    ['sendrawtransaction RPC error: dust', 'not-standard'],
    ['dust, 100 < 294', 'not-standard'],
    ['Transaction outputs already in utxo set', 'already-sent'],
    ['max-fee-exceeded', 'fee-above-node-maximum'],
    ['Fee exceeds maximum configured by user (e.g. -maxtxfee, maxfeerate)', 'fee-above-node-maximum'],
  ])('%s -> %s', (detail, code) => {
    expect(describeTxFailure(detail).code).toBe(code);
  });

  it('every code has its own sentence', () => {
    const sentences = new Set([
      electrs('min relay fee not met, 100 < 141'), electrs('insufficient fee'), electrs('bad-txns-inputs-missingorspent'),
      electrs('txn-already-in-mempool'), electrs('too-long-mempool-chain'), electrs('max feerate exceeded'), electrs('dust'),
      'User rejected request', 'TypeError: Failed to fetch', 'something else',
    ].map((d) => describeTxFailure(d).userMessage));
    expect(sentences.size).toBe(10);
  });

  it('the fee sentence says what to do', () => {
    expect(describeTxFailure(electrs('min relay fee not met, 100 < 141')).userMessage)
      .toBe('The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.');
  });
});

describe('describeTxFailure: outside the node', () => {
  it.each([
    ['User rejected request', 'wallet-declined'],
    ['User rejected the request.', 'wallet-declined'],
    ['TypeError: Failed to fetch', 'network-unreachable'],
    ['TypeError: fetch failed', 'network-unreachable'],
    ['connect ECONNREFUSED 127.0.0.1:3000', 'network-unreachable'],
    ['the commit output of 200 sats is below its 330-sat dust limit; raise the fee rate or add a tip', 'unknown'],
    ['the change would be below dust', 'unknown'],
    ['the version', 'unknown'],
    ['wallet error: version mismatch', 'unknown'],
    ['[object Object]', 'unknown'],
  ])('%s -> %s', (detail, code) => {
    expect(describeTxFailure(detail).code).toBe(code);
  });

  it('an unrecognised failure does not claim the transaction stayed unsent', () => {
    expect(describeTxFailure('[object Object]').userMessage)
      .toBe('Something went wrong. Check your wallet activity before you try again.');
  });

  it('no error, no message', () => {
    expect(txFailureFields(null)).toEqual({ userMessage: null, failureCode: null });
  });
});

describe('failures before anything is signed name their kind and never read the text', () => {
  // A node reason in the raw text must not turn a load or pricing failure
  // into a "not sent" sentence: the kind is chosen where the failure happens.
  const nodeText = electrs('min relay fee not met, 100 < 141');

  it.each([
    [coinsUnavailableFailure, 'coins-unavailable', 'The coins in your wallet could not be loaded. Check your connection and reload the page.'],
    [previewFailure, 'preview-failed', 'This could not be prepared right now, so nothing is spent. Try again in a moment.'],
    [bidUnreadableFailure, 'bid-unreadable', 'This is not a valid bid. Check that you pasted the whole bid, then try again.'],
  ] as const)('%p -> %s, whatever the text says', (fn, failureCode, userMessage) => {
    expect(fn(nodeText)).toEqual({ errorMessage: nodeText, userMessage, userMessageCounts: [], failureCode });
    expect(/sent/i.test(userMessage)).toBe(false);
  });

  it('sendFailure reads the text; NO_TX_FAILURE clears them all', () => {
    expect(sendFailure(nodeText).failureCode).toBe('fee-below-relay-minimum');
    expect(NO_TX_FAILURE).toEqual({ errorMessage: null, userMessage: null, userMessageCounts: [], failureCode: null });
  });
});

describe('isSurelyUnsent', () => {
  const answers: Array<[string, boolean]> = [
    [electrs('min relay fee not met, 100 < 141'), true],
    [electrs('mempool full'), true],
    [electrs('insufficient fee, rejecting replacement ab'), true],
    [electrs('too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]'), true],
    [electrs('max feerate exceeded'), true],
    [electrs('dust'), true],
    [electrs('mempool-script-verify-flag-failed (Invalid Schnorr signature)'), true],
    [electrs('bad-txns-inputs-missingorspent'), false],
    [electrs('txn-mempool-conflict'), false],
    [electrs('txn-already-in-mempool'), false],
    [electrs('txn-same-nonwitness-data-in-mempool'), false],
    [electrs('a reason nobody has seen yet'), false],
    ['The network is busy and did not take the transaction. Nothing was sent. Try again shortly.', false],
    ['The transaction may have been sent. Check your wallet activity before you try again. (broadcast HTTP 502: )', false],
    ['Failed to fetch', false],
    ['HTTP 404: not found', false],
  ];

  it.each(answers)('%s: %s when it is the first time, never when it was sent before', (raw, sure) => {
    const { code } = describeTxFailure(raw);
    expect([isSurelyUnsent(code, { sentBefore: false }), isSurelyUnsent(code, { sentBefore: true })]).toEqual([sure, false]);
  });
});
