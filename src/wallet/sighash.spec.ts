/**
 * @test-kind unit
 * Real:   signatureFlags, nonAllSighashFlag
 * Faked:  nothing; the inputs are written by hand
 * Proves: a legacy scriptSig gives the flag of its signature, and one whose bytes cannot be decoded gives none
 *         instead of an error
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { nonAllSighashFlag, signatureFlags } from './sighash.js';

const read = (finalScriptSig: Uint8Array) => ({ flags: signatureFlags({ finalScriptSig }), violation: nonAllSighashFlag({ finalScriptSig }) });
const legacy = (flag: number) => btc.Script.encode([Uint8Array.from([...new Uint8Array(70).fill(1), flag]), new Uint8Array(33).fill(2)]);

describe('the signature in a scriptSig', () => {
  it('its last byte is the flag', () => {
    expect([read(legacy(0x01)), read(legacy(0x02))]).toEqual([
      { flags: [{ kind: 'ECDSA', flag: 1 }], violation: null },
      { flags: [{ kind: 'ECDSA', flag: 2 }], violation: 'ECDSA sig sighash flag byte = 0x2, expected 0x01' },
    ]);
  });

  it('bytes that end in the middle of a push hold no readable signature', () => {
    expect(read(hex.decode('4b0102'))).toEqual({ flags: [], violation: null });
  });
});
