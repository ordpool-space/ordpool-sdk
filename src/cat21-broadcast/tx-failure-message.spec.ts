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
import { handOut } from './hand-out.js';
import { describe, expect, it } from '@jest/globals';

import {
  coinsUnavailableFailure, describeTxFailure, WALLET_LEFT, WALLET_CHANGED_TRANSACTION, WALLET_SIGNED_PARTLY, SIGNED_PSBT_PROBLEMS, COIN_SPENT_SENTENCES, handedOutFailure, isSurelyUnsent, resendFailure, NO_TX_FAILURE, bidUnreadableFailure,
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
    [electrs('non-final'), 'not-accepted-yet'],
    [electrs('non-BIP68-final'), 'not-accepted-yet'],
    [electrs('mempool-script-verify-flag-failed (Signature must be zero for failed CHECK(MULTI)SIG operation)'), 'signature-or-script-refused'],
    [electrs('mandatory-script-verify-flag-failed (Invalid Schnorr signature)'), 'signature-or-script-refused'],
    // src/policy/policy.cpp
    [electrs('dust'), 'not-standard'],
    [electrs('tx-size'), 'not-standard'],
    [electrs('scriptpubkey'), 'not-standard'],
    [electrs('version'), 'not-standard'],
    // src/rpc/mempool.cpp and src/common/messages.cpp, as bitcoind's RPC reports them
    ['missing-inputs', 'inputs-missing-or-spent'],
    ['non-final', 'not-accepted-yet'],
    ['non-BIP68-final', 'not-accepted-yet'],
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
    [electrs('non-final'), true],
    [electrs('non-BIP68-final'), true],
    [electrs('mempool-script-verify-flag-failed (Invalid Schnorr signature)'), true],
    [electrs('bad-txns-inputs-missingorspent'), false],
    [electrs('txn-mempool-conflict'), false],
    [electrs('txn-already-in-mempool'), false],
    [electrs('txn-same-nonwitness-data-in-mempool'), false],
    [electrs('a reason nobody has seen yet'), false],
    ['The network is busy and did not take the transaction. Nothing was sent. Try again shortly.', true],
    ['The transaction may have been sent. Check your wallet activity before you try again. (broadcast HTTP 502: )', false],
    ['Failed to fetch', false],
    ['HTTP 404: not found', false],
    ...[...Object.values(SIGNED_PSBT_PROBLEMS), WALLET_CHANGED_TRANSACTION, WALLET_SIGNED_PARTLY].map((sentence): [string, boolean] => [sentence, true]),
  ];

  it.each(answers)('%s: %s when it is the first time, never when it was sent before', (raw, sure) => {
    const { code } = describeTxFailure(raw);
    expect([isSurelyUnsent(code, { sentBefore: false }), isSurelyUnsent(code, { sentBefore: true })]).toEqual([sure, false]);
  });
});

describe('resendFailure: the sentence of a second attempt', () => {
  it.each([
    [electrs('min relay fee not met'), 'The fee of this transaction is below what the network accepts right now. The fee cannot be changed, but you can send it again later, when fees are lower.'],
    [electrs('mempool min fee not met'), 'The fee of this transaction is below what the network accepts right now. The fee cannot be changed, but you can send it again later, when fees are lower.'],
    [electrs('insufficient fee'), 'Another transaction already spends the same coin, and this one does not pay enough to replace it, so it was not accepted. Its fee cannot be changed.'],
    [electrs('too many potential replacements'), 'Another transaction already spends the same coin, and this one cannot replace it, so it was not accepted.'],
    [electrs('too-long-mempool-chain'), 'Too many of your transactions are still waiting for confirmation. Wait for one to confirm, then try again.'],
    [electrs('max feerate exceeded'), 'The fee of this transaction is above the safety limit of the node that would send it, so it was not accepted. Its fee cannot be changed.'],
    [electrs('dust'), 'Bitcoin nodes do not pass on this transaction as it was built. Please report this.'],
    [electrs('non-final'), 'Bitcoin nodes do not accept this transaction yet. Try again later.'],
    [electrs('mempool-script-verify-flag-failed (Invalid Schnorr signature)'), 'The network did not accept a signature or script in this transaction. Sign it again, or try another wallet.'],
    ['The network is busy and did not take the transaction. Nothing was sent. Try again in 7 seconds.', 'The network is busy and did not take the transaction. Try again shortly.'],
  ])('%s: does not claim that nothing was sent', (raw, sentence) => {
    expect(resendFailure(raw)).toEqual({ ...sendFailure(raw), userMessage: sentence });
    expect(sendFailure(raw).userMessage).toMatch(/nothing was sent/i);
  });

  it.each(['min relay fee not met', 'mempool min fee not met', 'mempool full', 'insufficient fee', 'too many potential replacements', 'max feerate exceeded', 'max-fee-exceeded', 'Fee exceeds maximum configured by user (e.g. -maxtxfee, maxfeerate)'])(
    '%s: no advice to change the fee of a signed transaction', (reason) => {
      expect(sendFailure(electrs(reason)).userMessage).toMatch(/(raise|lower) the fee/i);
      expect(resendFailure(electrs(reason)).userMessage).not.toMatch(/(raise|lower) the fee/i);
    });

  it('any other failure reads as on the first attempt', () => {
    expect(resendFailure('Failed to fetch')).toEqual(sendFailure('Failed to fetch'));
  });
});

describe('after the transaction was handed to a wallet outside the browser', () => {
  const CHECK = 'Check your wallet activity before you try again: if you sent this before, it may already be on its way.';
  it.each([
    [electrs('min relay fee not met'), `The fee rate is below what Bitcoin nodes accept right now. ${CHECK} Raise the fee rate and try again.`],
    [electrs('mempool-script-verify-flag-failed (Invalid Schnorr signature)'), `The network did not accept a signature or script in this transaction. ${CHECK} Sign it again, or try another wallet.`],
    ['User rejected request', `The signature was declined in the wallet. ${CHECK}`],
    [WALLET_LEFT, `You disconnected the wallet or switched accounts before it signed. ${CHECK} Connect it and try again.`],
    [WALLET_CHANGED_TRANSACTION, `Your wallet returned a different transaction than the one it was asked to sign. ${CHECK}`],
    ['The network is busy and did not take the transaction. Nothing was sent. Try again in 7 seconds.', `The network is busy and did not take the transaction. ${CHECK} Try again shortly.`],
    [electrs('non-final'), 'Bitcoin nodes do not accept this transaction yet. Check your wallet activity before you try again: if you sent this before, it may already be on its way. Try again later.'],
  ])('%s: the advice to look there stands in place of the claim', (raw, sentence) => {
    expect(handedOutFailure(raw)).toEqual({ ...sendFailure(raw), userMessage: sentence });
  });

  it('a failure that claims nothing reads as always', () => {
    for (const raw of ['Failed to fetch', ...Object.values(SIGNED_PSBT_PROBLEMS), COIN_SPENT_SENTENCES.mint]) expect(handedOutFailure(raw)).toEqual(sendFailure(raw));
  });

  it('handOut: the usual sentence until the prompt is asked, the careful one from then on, also when it is refused', async () => {
    const raw = 'User rejected request';
    const asked: unknown[] = [];
    const { prompt, failure } = handOut(async (unsigned) => { asked.push(unsigned); throw new Error(raw); });
    expect(failure(raw)).toEqual(sendFailure(raw));
    await expect(prompt!({ base64: 'b', hex: 'h' })).rejects.toThrow(raw);
    expect([asked, failure(raw)]).toEqual([[{ base64: 'b', hex: 'h' }], handedOutFailure(raw)]);
    expect(handOut(undefined).prompt).toBeUndefined();
  });
});
