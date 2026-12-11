import { describe, expect, it } from '@jest/globals';

import { RECONNECT_BASE_MS, RECONNECT_MAX_MS, reconnectDelayMs } from './reconnect-backoff.js';

describe('reconnectDelayMs', () => {

  it('starts at the base delay and caps at one minute', () => {
    expect({ base: RECONNECT_BASE_MS, max: RECONNECT_MAX_MS }).toEqual({ base: 2_000, max: 60_000 });
  });

  it.each([
    [0, 0, 1_000],
    [0, 1, 2_000],
    [1, 0.5, 3_000],
    [4, 1, 32_000],
    [5, 0, 30_000],
    [5, 1, 60_000],
    [40, 1, 60_000],
  ])('attempt %i with random %f waits %i ms (half fixed, half jitter, capped)', (attempt, r, expected) => {
    expect(reconnectDelayMs(attempt, () => r)).toBe(expected);
  });

  it('rounds a fractional delay to the nearest millisecond', () => {
    expect(reconnectDelayMs(0, () => 0.0007)).toBe(1_001);
  });

  it('treats a negative attempt as the first one', () => {
    expect(reconnectDelayMs(-3, () => 0)).toBe(1_000);
  });

  it('draws the jitter from Math.random by default, within half and all of the capped delay', () => {
    const delays = Array.from({ length: 200 }, () => reconnectDelayMs(2));
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(4_000);
    expect(Math.max(...delays)).toBeLessThanOrEqual(8_000);
    expect(new Set(delays).size).toBeGreaterThan(1);
  });
});
