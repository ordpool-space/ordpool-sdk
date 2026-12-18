/**
 * Which network a content scan runs for, and with it whether rare palindrome
 * sats count as rare sats (`docs/sat-palindrome-mapping.md`).
 *
 * It travels with the endpoints (`Cat21SdkConfig.contentScan`,
 * `ClassifyOutpointOptions.contentScan`), never with an environment variable,
 * so the setting that reads a chain is the one that was configured for it.
 *
 * On mainnet the check is always on: the type admits nothing else, and
 * `rarePalindromesOn` throws on an 'off' that arrives anyway. On a test
 * network the caller states 'on' or 'off', with no default. Regtest sat
 * numbers are short, so palindromes sit far closer together there than on
 * mainnet; most regtest runs leave the check off to keep clean coins, and
 * the runs that test the warning turn it on and use those palindromes as
 * real data.
 */

import { Network } from '../network.js';

export type ContentScanSetting =
  | { network: Network.Mainnet; rarePalindromes?: 'on' }
  | {
      network: Network.Testnet3 | Network.Testnet4 | Network.Signet | Network.Regtest;
      rarePalindromes: 'on' | 'off';
    };

/** Whether this scan counts rare palindrome sats. Throws on a setting the type forbids. */
export function rarePalindromesOn(setting: ContentScanSetting): boolean {
  // Read loosely: a JavaScript caller or a cast can hand over any value.
  const { network, rarePalindromes } = setting as { network?: unknown; rarePalindromes?: unknown };
  if (network === Network.Mainnet) {
    if (rarePalindromes !== undefined && rarePalindromes !== 'on') {
      throw new Error(`the rare palindrome check cannot be turned off on mainnet (got ${String(rarePalindromes)})`);
    }
    return true;
  }
  if (network === Network.Testnet3 || network === Network.Testnet4 || network === Network.Signet || network === Network.Regtest) {
    if (rarePalindromes !== 'on' && rarePalindromes !== 'off') {
      throw new Error(`on ${network} the rare palindrome check must be set to 'on' or 'off' (got ${String(rarePalindromes)})`);
    }
    return rarePalindromes === 'on';
  }
  throw new Error(`content scan for an unknown network: ${String(network)}`);
}

/**
 * Throws unless the scan's network is `network`, the one the caller derived
 * its endpoints and addresses from. A second network setting can disagree
 * with the first, for instance a regtest setting copied into a mainnet
 * consumer, which would switch the mainnet check off without anyone deciding
 * it.
 */
export function assertScanNetwork(setting: ContentScanSetting, network: Network, where: string): void {
  if (setting.network !== network) {
    throw new Error(`${where}: the content scan is set for ${String(setting.network)}, but this runs on ${network}`);
  }
}

/**
 * Throws unless `address` is an address on the scan's network, read from its
 * prefix: `bc1`, `1` and `3` are mainnet; `bcrt1` is regtest; `tb1` is
 * testnet3, testnet4 or signet (they share it); the base58 `m`, `n` and `2`
 * are shared by every test network including regtest. The address comes from
 * the chain (ord's `/output`) or from the wallet, so a scan set for the wrong
 * network fails on its first answer. An address with none of these prefixes
 * throws too: its network cannot be told.
 */
export function assertAddressOnScanNetwork(setting: ContentScanSetting, address: string, where: string): void {
  const network = setting.network as Network;
  const onIt = address.startsWith('bcrt1') ? network === Network.Regtest
    : address.startsWith('bc1') || /^[13]/.test(address) ? network === Network.Mainnet
    : address.startsWith('tb1') ? network === Network.Testnet3 || network === Network.Testnet4 || network === Network.Signet
    : /^[mn2]/.test(address) ? network !== Network.Mainnet
    : false;
  if (!onIt) {
    throw new Error(`${where}: the content scan is set for ${String(setting.network)}, but ${address} is not an address on it`);
  }
}
