/**
 * @test-kind unit
 * Real:   the main entry and ordpool-sdk/core
 * Faked:  nothing
 * Proves: a consumer that builds its own contentScan setting can name its
 *         type and read it through the public entries, not only through
 *         `Cat21SdkConfig['contentScan']`.
 */
import { describe, expect, it } from '@jest/globals';

import { Network } from '../network.js';
import * as core from '../core.js';
import * as main from '../index.js';

describe('ContentScanSetting and rarePalindromesOn are public', () => {
  it.each([['main entry', main], ['core', core]] as const)('%s exports rarePalindromesOn, typed by ContentScanSetting', (_name, entry) => {
    const mainnet: main.ContentScanSetting = { network: Network.Mainnet };
    const regtestOff: core.ContentScanSetting = { network: Network.Regtest, rarePalindromes: 'off' };
    expect([entry.rarePalindromesOn(mainnet), entry.rarePalindromesOn(regtestOff)]).toEqual([true, false]);
  });
});
