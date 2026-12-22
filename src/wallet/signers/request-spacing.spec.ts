/**
 * @test-kind unit
 * Real:   createRequestSpacing
 * Faked:  the clock (jest fake timers), the wallet's answers (subjects)
 * Proves: the first request goes out at once; one sent right after an answer, signed or refused, waits out the
 *         spacing and is then sent once; a later one does not wait; a clock set back holds nothing longer than
 *         the spacing; a request given up while waiting is never sent
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { of, Subject, switchMap } from 'rxjs';

import { createRequestSpacing, REQUEST_SPACING_MS } from './request-spacing.js';

const START = 1_700_000_000_000;
beforeEach(() => { jest.useFakeTimers({ now: START }); });
afterEach(() => { jest.useRealTimers(); });

function setup() {
  const spaced = createRequestSpacing();
  const sent: string[] = [];
  const send = (name: string, answer = new Subject<string>()) => {
    const request = spaced(() => { sent.push(`${name}@${Date.now() - START}`); return answer; });
    return { request, answer };
  };
  return { send, sent };
}

describe('createRequestSpacing', () => {
  it('is 500 ms, well above the slowest window measured to close (24 ms after the answer)', () => {
    expect(REQUEST_SPACING_MS).toBe(500);
  });

  it('a reveal chained onto the commit\'s answer goes out one spacing later, and answers', () => {
    const { send, sent } = setup();
    const commit = send('commit');
    const reveal = send('reveal');
    const got: string[] = [];
    commit.request.pipe(switchMap(() => reveal.request)).subscribe((v) => got.push(v));
    jest.advanceTimersByTime(3_000);
    commit.answer.next('signed commit');
    jest.advanceTimersByTime(REQUEST_SPACING_MS - 1);
    expect(sent).toEqual(['commit@0']);
    jest.advanceTimersByTime(1);
    reveal.answer.next('signed reveal');
    expect({ sent, got }).toEqual({ sent: ['commit@0', `reveal@${3_000 + REQUEST_SPACING_MS}`], got: ['signed reveal'] });
  });

  it('a refusal counts as an answer', () => {
    const { send, sent } = setup();
    const first = send('first');
    const errors: unknown[] = [];
    first.request.subscribe({ error: (e) => errors.push(e) });
    first.answer.error('refused');
    send('second').request.subscribe();
    jest.advanceTimersByTime(REQUEST_SPACING_MS);
    expect({ errors, sent }).toEqual({ errors: ['refused'], sent: ['first@0', `second@${REQUEST_SPACING_MS}`] });
  });

  it('a request after the spacing goes out at once', () => {
    const { send, sent } = setup();
    send('first', of('signed') as never).request.subscribe();
    jest.advanceTimersByTime(REQUEST_SPACING_MS);
    send('second').request.subscribe();
    expect(sent).toEqual(['first@0', `second@${REQUEST_SPACING_MS}`]);
  });

  it('with the system clock set back an hour, the wait is still one spacing', () => {
    const { send, sent } = setup();
    send('first', of('signed') as never).request.subscribe();
    jest.setSystemTime(START - 3_600_000);
    send('second').request.subscribe();
    jest.advanceTimersByTime(REQUEST_SPACING_MS);
    expect(sent).toEqual(['first@0', `second@${REQUEST_SPACING_MS - 3_600_000}`]);
  });

  it('a request given up while it waits is never sent', () => {
    const { send, sent } = setup();
    send('first', of('signed') as never).request.subscribe();
    send('second').request.subscribe().unsubscribe();
    jest.advanceTimersByTime(10 * REQUEST_SPACING_MS);
    expect(sent).toEqual(['first@0']);
  });
});
