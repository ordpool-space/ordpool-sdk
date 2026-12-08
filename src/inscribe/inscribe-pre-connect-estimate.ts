import { getDummyKeypair } from '../cat21-fee/dummy-keypair.js';
import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { toScureNetwork } from '../network.js';
import {
  simulateInscribeFees,
  type SimulateInscribeFeesArgs,
  type SimulateInscribeFeesResult,
} from './inscription-fee.helper.js';
import { prepareInscribeFundingInput } from './inscription-input-adapter.js';

/**
 * What the form decides. Everything about the wallet (funding coin, keys,
 * change and recipient addresses) comes from the shared pre-connect wallet.
 */
export type EstimateInscribeBeforeConnectArgs = Omit<
  SimulateInscribeFeesArgs,
  'fundingInput' | 'senderChangeAddress' | 'recipientAddress' | 'ephemeralPubkeyXonly' | 'walletType' |
  'changeDustLimitSats' | 'inscriptionOutputs' | 'satSource' | 'paddingInput' | 'satOffset'
>;

/**
 * The price of an inscription, for a form shown before a wallet is connected.
 * An estimate: the real price depends on the person's own coin and address
 * types, and the connected flow replaces it with that measurement.
 */
export interface InscribeBeforeConnectEstimate {
  /** Always true. A surface labels the number as an estimate. */
  isEstimate: true;
  /**
   * What leaves the wallet: the commit output (the inscription's sats, the
   * reveal fee and any tip) plus the commit fee. `simulation.fundingRequirementSats`.
   */
  totalSats: number;
  /** The full breakdown, for the "Details" rows. */
  simulation: SimulateInscribeFeesResult;
}

/**
 * Simulates the commit and reveal for the shared pre-connect wallet
 * (`preConnectWallet`) with `simulateInscribeFees`, the function the connected
 * flow uses. Throws whatever the simulation throws for content it cannot
 * build, so a surface shows why instead of a number.
 */
export function estimateInscribeBeforeConnect(args: EstimateInscribeBeforeConnectArgs): InscribeBeforeConnectEstimate {
  const wallet = preConnectWallet(args.network);
  const fundingInput = prepareInscribeFundingInput({
    utxo: wallet.fundingUtxo,
    paymentPublicKey: wallet.paymentPublicKey,
    paymentAddress: wallet.paymentAddress,
    isSimulation: true,
    network: args.network,
  });
  const simulation = simulateInscribeFees({
    ...args,
    fundingInput,
    senderChangeAddress: wallet.paymentAddress,
    recipientAddress: wallet.recipientAddress,
    ephemeralPubkeyXonly: getDummyKeypair(toScureNetwork(args.network)).xOnlyDummyPublicKey,
    changeDustLimitSats: changeDustFloor(wallet.paymentAddress),
  });
  return { isEstimate: true, totalSats: simulation.fundingRequirementSats, simulation };
}
