import { getDummyKeypair } from './dummy-keypair.js';
import { Network, toScureNetwork } from '../network.js';

/**
 * Value of the synthetic coin a price estimate is funded from before a wallet
 * is connected: `MAX_MONEY`, 21 000 000 BTC (Bitcoin Core v30.2
 * `src/consensus/amount.h`), so no mint or inscription is ever too expensive
 * to quote.
 *
 * It is not a statistic about what people hold, and it does not enter the
 * price: the estimate is the with-change price, which is the same for every
 * coin that leaves change (`pre-connect-estimate.spec.ts` pins that for
 * 0.0001, 0.1 and 10 BTC). A coin that cannot leave change pays its leftover
 * to the miners, and the connected flow shows that.
 */
export const PRE_CONNECT_FUNDING_SATS = 2_100_000_000_000_000;

/**
 * The one wallet shape every pre-connect estimate is built against, so cubes,
 * the ordpool.space mint and cat21.space quote the same number for the same
 * form: a native segwit (P2WPKH) payment address that funds and takes the
 * change, and a taproot (P2TR) ordinals address that receives the new asset.
 *
 * The keys are the SDK's well-known dummy keys (`getDummyKeypair`).
 * Simulation only, never broadcast.
 */
export interface PreConnectWallet {
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  recipientAddress: string;
  fundingUtxo: { txid: string; vout: number; value: number; status: { confirmed: true } };
}

export function preConnectWallet(network: Network): PreConnectWallet {
  const dummy = getDummyKeypair(toScureNetwork(network));
  return {
    paymentPublicKey: dummy.dummyPublicKey,
    paymentAddress: dummy.addressP2WPKH,
    recipientAddress: dummy.addressP2TR,
    fundingUtxo: { txid: 'f'.repeat(64), vout: 0, value: PRE_CONNECT_FUNDING_SATS, status: { confirmed: true } },
  };
}
