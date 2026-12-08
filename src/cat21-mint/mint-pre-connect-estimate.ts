import { computePsbtVsize } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import { resolveCatTxFee } from '../cat21-fee/resolve-cat-tx-fee.helper.js';
import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { prepareMintInputForWallet } from './cat21-mint-input-adapter.js';
import { buildCat21MintPsbt } from './cat21-mint.helper.js';

export interface EstimateMintBeforeConnectArgs {
  feeRatePerVbyte: number;
  network: Network;
  /** The surface's tip output, when its mint pays one. */
  tip?: { address: string; valueSats: number };
}

/**
 * The price of one CAT-21 mint, for a form shown before a wallet is
 * connected. Every field is an estimate: the real price depends on the
 * person's own coin and address types, and the connected flow
 * (`Cat21MintOrchestrator`) replaces it with that measurement.
 */
export interface MintBeforeConnectEstimate {
  /** Always true. A surface labels the number as an estimate. */
  isEstimate: true;
  /** What leaves the wallet: the cat's sats + the tip + the network fee. */
  totalSats: number;
  networkFeeSats: number;
  /** The sats the new cat lives on. */
  catSats: number;
  tipSats: number;
  vsize: number;
}

/**
 * Builds the mint for the shared pre-connect wallet (`preConnectWallet`) with
 * the same builder and fee resolution the connected flow uses, so the
 * estimate and the later real price differ only by the person's wallet.
 * Throws on a fee rate that is not positive.
 */
export function estimateMintBeforeConnect(args: EstimateMintBeforeConnectArgs): MintBeforeConnectEstimate {
  const wallet = preConnectWallet(args.network);
  const scureNetwork = toScureNetwork(args.network);
  const tipSats = args.tip?.valueSats ?? 0;
  const fundingInput = prepareMintInputForWallet(
    wallet.fundingUtxo, wallet.paymentPublicKey, wallet.paymentAddress, true, args.network,
  );
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildCat21MintPsbt({
        // The wallet type picks only the input sequence, which has the same
        // size for every wallet.
        walletType: KnownOrdinalWalletType.xverse,
        network: args.network,
        fundingInput,
        destinations: {
          recipientAddress: wallet.recipientAddress,
          senderChangeAddress: wallet.paymentAddress,
          tip: args.tip,
        },
        feeSats,
        changeDustLimitSats: changeDustFloor(wallet.paymentAddress),
      });
      return { vsize: computePsbtVsize({ psbt: built.psbt, network: scureNetwork }), finalFeeSats: built.finalFeeSats };
    },
    feeRatePerVbyte: args.feeRatePerVbyte,
    feeBudgetSats: wallet.fundingUtxo.value - CAT21_POSTAGE_SATS - tipSats,
  });
  if (!resolved) {
    throw new Error(`the pre-connect coin cannot fund a mint at ${args.feeRatePerVbyte} sat/vB`);
  }
  return {
    isEstimate: true,
    totalSats: CAT21_POSTAGE_SATS + tipSats + resolved.finalFeeSats,
    networkFeeSats: resolved.finalFeeSats,
    catSats: CAT21_POSTAGE_SATS,
    tipSats,
    vsize: resolved.vsize,
  };
}
