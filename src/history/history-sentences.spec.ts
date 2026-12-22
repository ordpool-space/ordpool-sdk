/**
 * @test-kind unit
 * Real:   historySentence and the button labels
 * Faked:  nothing
 * Proves: every finding has its sentence and only the button that fits it, and a stored status alone offers none
 */
import { describe, expect, it } from '@jest/globals';

import type { HistoryFinding } from './check-history-entry.js';
import { DISCARD_EXPORT_CONFIRMATION, HISTORY_ACTION_LABELS, historySentence } from './history-sentences.js';

const MISSING = 'Our node does not know this transaction any more. It may have been dropped or replaced. You can send the same signed transaction again. Your wallet is not asked, and the fee stays the same.';
const EITHER = 'Another transaction spends the same coin. We are waiting to see which one is confirmed.';
const UNAVAILABLE = 'We could not check this transaction just now. We will ask again.';
const EXPORTED = 'You exported this transaction to sign it. If you sent it from your wallet, keep this page open or come back in this browser, so the second one can follow.';

describe('historySentence', () => {
  it.each<[HistoryFinding, string, string | null]>([
    ['waiting', 'Your inscription was sent. Waiting for it to be confirmed in a block.', null],
    ['confirmed', 'Your inscription is confirmed.', null],
    ['commit-only', 'The first transaction is out, the second is not yet. Sending it again.', null],
    ['missing', MISSING, 'resend'],
    ['replaced-unconfirmed', EITHER, null],
    ['replaced-confirmed', 'The coin that paid for this inscription was spent in another transaction, so this one cannot be confirmed any more.', 'remove'],
    ['not-sent', 'The network did not accept these transactions, so nothing was sent.', null],
    ['exported', EXPORTED, 'discard'],
    ['exported-obsolete', 'This exported transaction cannot be sent any more, because its coin was spent in another one. We removed it from this list.', null],
    ['unavailable', UNAVAILABLE, null],
  ])('an inscription, %s', (finding, sentence, action) => {
    expect(historySentence({ kind: 'inscribe', status: 'pending' }, finding)).toEqual({ sentence, action });
  });

  it.each<[HistoryFinding, string, string | null]>([
    ['waiting', 'Your mint was sent. Waiting for it to be confirmed in a block.', null],
    ['confirmed', 'Your cat is confirmed.', null],
    ['missing', MISSING, 'resend'],
    ['replaced-unconfirmed', EITHER, null],
    ['replaced-confirmed', 'The coin that paid for this mint was spent in another transaction, so this one cannot be confirmed any more.', 'remove'],
    ['not-sent', 'The network did not accept this mint, so nothing was sent.', null],
    ['unavailable', UNAVAILABLE, null],
  ])('a cat, %s', (finding, sentence, action) => {
    expect(historySentence({ kind: 'cat-mint', status: 'pending' }, finding)).toEqual({ sentence, action });
  });

  it('before the node was asked the stored status speaks, without a button', () => {
    expect([
      historySentence({ kind: 'cat-mint', status: 'missing' }, undefined),
      historySentence({ kind: 'inscribe', status: 'commit-missing' }, undefined),
      historySentence({ kind: 'inscribe', status: 'exported' }, undefined),
    ]).toEqual([{ sentence: MISSING, action: null }, { sentence: MISSING, action: null }, { sentence: EXPORTED, action: null }]);
  });

  it('the buttons and the confirmation', () => {
    expect([HISTORY_ACTION_LABELS, DISCARD_EXPORT_CONFIRMATION]).toEqual([
      { resend: 'Send again', remove: 'Remove from this list', discard: 'Discard' },
      'Discard this only if you did not send the first transaction and never will. Without the second one your inscription is lost.',
    ]);
  });
});
