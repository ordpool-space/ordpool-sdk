import { describe, expect, it } from '@jest/globals';

import { feeRateInputError, formatFeeRateInput, parseFeeRateInput } from './fee-rate-input.js';

describe('parseFeeRateInput', () => {
  it('reads a dot and a comma as the same decimal point', () => {
    expect(parseFeeRateInput('1.5')).toBe(1.5);
    expect(parseFeeRateInput('1,5')).toBe(1.5);
    expect(parseFeeRateInput(' 0,2 ')).toBe(0.2);
  });

  it('answers null for empty or non-numeric input, never NaN', () => {
    expect(parseFeeRateInput('')).toBeNull();
    expect(parseFeeRateInput('   ')).toBeNull();
    expect(parseFeeRateInput('abc')).toBeNull();
    expect(parseFeeRateInput('1.5abc')).toBeNull();
    expect(parseFeeRateInput('1e999')).toBeNull();
  });
});

describe('formatFeeRateInput', () => {
  it('shows two decimals at most, with a decimal point and no grouping', () => {
    expect(formatFeeRateInput(1.511)).toBe('1.51');
    expect(formatFeeRateInput(0.2)).toBe('0.2');
    expect(formatFeeRateInput(250)).toBe('250');
    expect(formatFeeRateInput(1000)).toBe('1000');
  });
});

describe('feeRateInputError', () => {
  it('names each refusal in the words every page shows', () => {
    expect(feeRateInputError(null)).toBe('Enter a fee rate.');
    expect(feeRateInputError(Number.NaN)).toBe('Enter a fee rate.');
    expect(feeRateInputError(0.09)).toBe('Enter at least 0.1 sat/vB; lower rates do not relay.');
    expect(feeRateInputError(1000.01)).toBe('Enter at most 1000 sat/vB.');
  });

  it('accepts the min relay fee and the cap themselves', () => {
    expect(feeRateInputError(0.1)).toBeNull();
    expect(feeRateInputError(1000)).toBeNull();
    expect(feeRateInputError(1.51)).toBeNull();
  });
});
