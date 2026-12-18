/**
 * The content-scan setting for specs whose data is not about palindromes:
 * regtest with the rare palindrome check off, so a coin's cleanliness depends
 * only on what the spec puts on it. Specs about palindromes set their own.
 */
import type { ContentScanSetting } from '../cat21-mint/content-scan-setting.js';
import { Network } from '../network.js';

export const SCAN_WITHOUT_PALINDROMES: ContentScanSetting = { network: Network.Regtest, rarePalindromes: 'off' };
