import { Network } from '../network.js';

/** The network names CAT-21 wallet's requests take in `network`; each is a network of its own in the wallet. */
export type Cat21WalletNetwork = 'mainnet' | 'testnet' | 'testnet4' | 'signet' | 'regtest';

const NAMES: Readonly<Record<Network, Cat21WalletNetwork>> = {
  [Network.Mainnet]: 'mainnet',
  // The wallet calls testnet3 `testnet`.
  [Network.Testnet3]: 'testnet',
  [Network.Testnet4]: 'testnet4',
  [Network.Signet]: 'signet',
  [Network.Regtest]: 'regtest',
};

/**
 * The name CAT-21 wallet knows `network` by. Every request to the wallet takes
 * its network from here, so an app connects and signs on the same one.
 *
 * Throws for a network the table does not hold: the wallet falls back to its
 * own current network when it does not know the name, so no request goes out.
 */
export function cat21WalletNetwork(network: Network): Cat21WalletNetwork {
  if (!Object.hasOwn(NAMES, network)) throw new Error(`CAT-21 wallet has no network "${network}"`);
  return NAMES[network];
}
