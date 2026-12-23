/**
 * @test-kind unit
 * Real:   inscribeFailure, InscribeInputError, sendFailure, previewFailure, describeTxFailure
 * Faked:  nothing
 * Proves: every way an inscribe can fail has a code and a sentence: a refusal of the input keeps its own,
 *         anything else gets the shared code for what was being done, and the raw text is never the sentence
 */
import { describe, expect, it } from '@jest/globals';

import { previewFailure, sendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { InscribeInputError } from './inscribe-errors.js';
import { inscribeFailure } from './inscribe-failure.js';

describe('inscribeFailure', () => {
  it('an input refusal keeps its own code and sentence, whatever was being done', () => {
    const err = new InscribeInputError('reveal-too-heavy', 'reveal weight over the limit', 'This file is too large to inscribe.');
    const expected = { errorMessage: 'reveal weight over the limit', userMessage: 'This file is too large to inscribe.', userMessageCounts: [], userMessageParts: ['This file is too large to inscribe.'], failureCode: 'reveal-too-heavy' };
    expect([inscribeFailure(err, sendFailure), inscribeFailure(err, previewFailure)]).toEqual([expected, expected]);
  });

  it.each([
    ['User rejected the request', 'wallet-declined', 'The signature was declined in the wallet. Nothing was sent.'],
    ['Failed to fetch', 'network-unreachable', 'The network could not be reached, so the transaction may not have been sent. Check your connection and your wallet history, then try again.'],
    ['x is not a function', 'unknown', 'Something went wrong. Check your wallet activity before you try again.'],
  ])('while signing or sending: %s', (raw, failureCode, userMessage) => {
    expect(inscribeFailure(new Error(raw), sendFailure)).toEqual({ errorMessage: raw, userMessage, userMessageCounts: [], failureCode });
  });

  it('while preparing: any other exception is preview-failed', () => {
    expect(inscribeFailure(new TypeError('x is undefined'), previewFailure)).toEqual({
      errorMessage: 'x is undefined', failureCode: 'preview-failed', userMessageCounts: [], userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.',
    });
  });

  it('a thrown value that is no Error still gets a code and a sentence', () => {
    expect(inscribeFailure('boom', sendFailure)).toMatchObject({ failureCode: 'unknown', userMessage: 'Something went wrong. Check your wallet activity before you try again.' });
  });
});
