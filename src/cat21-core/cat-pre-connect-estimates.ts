import * as btc from '@scure/btc-signer';

import { computePsbtVsize } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { getDummyKeypair } from '../cat21-fee/dummy-keypair.js';
import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import { resolveCatTxFee } from '../cat21-fee/resolve-cat-tx-fee.helper.js';
import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { CreateBidCoreParams, buildBid } from './create-bid.core.js';
import { CoreFundingUtxo } from './ports.js';
import { TransferCoreParams, buildTransfer } from './transfer.core.js';

/** The network fee of a cat-touching transaction, for a form shown before a wallet is connected. */
interface CatTxBeforeConnectEstimate {
  /** Always true. A surface labels the number as an estimate. */
  isEstimate: true;
  /** What leaves the wallet. */
  totalSats: number;
  networkFeeSats: number;
  vsize: number;
}

export type TransferBeforeConnectEstimate = CatTxBeforeConnectEstimate;

export interface MakeBidBeforeConnectEstimate extends CatTxBeforeConnectEstimate {
  priceSats: number;
  /** The seller's coin, which the buyer pays and receives back with the cat. */
  catValueSats: number;
}

/**
 * The cat side of the pre-connect wallet: a taproot ordinals address holding
 * a cat on a fresh mint's 546 sats. The value does not change the fee (a
 * transfer preserves it whole), only the input type does.
 */
function preConnectCat(network: Network): { key: Uint8Array; address: string; utxo: { txid: string; vout: number; value: number } } {
  const dummy = getDummyKeypair(toScureNetwork(network));
  return {
    key: dummy.xOnlyDummyPublicKey,
    address: dummy.addressP2TR,
    utxo: { txid: 'c'.repeat(64), vout: 0, value: CAT21_POSTAGE_SATS },
  };
}

function fundingCoin(network: Network): CoreFundingUtxo {
  const { fundingUtxo } = preConnectWallet(network);
  return { txid: fundingUtxo.txid, vout: fundingUtxo.vout, value: fundingUtxo.value };
}

function unfundable(what: string, rate: number): Error {
  return new Error(`the pre-connect coin cannot fund ${what} at ${rate} sat/vB`);
}

/**
 * The network fee of sending one cat, before a wallet is connected. Built with
 * `buildTransfer` and `resolveCatTxFee`, as `simulateTransfer` does, for the
 * shared pre-connect wallet (`preConnectWallet`) whose cat sits on a taproot
 * address. The cat's sats travel with it, so the fee is all the sender pays.
 * Throws on a fee rate that is not positive.
 */
export function estimateTransferBeforeConnect(args: { feeRatePerVbyte: number; network: Network }): TransferBeforeConnectEstimate {
  const wallet = preConnectWallet(args.network);
  const cat = preConnectCat(args.network);
  const funding = fundingCoin(args.network);
  const params: Omit<TransferCoreParams, 'expectedCatId'> = {
    // The wallet type picks only the input sequence, which has the same size for every wallet.
    walletType: KnownOrdinalWalletType.xverse,
    network: args.network,
    ordinalsPublicKey: cat.key,
    ordinalsAddress: cat.address,
    paymentPublicKey: wallet.paymentPublicKey,
    paymentAddress: wallet.paymentAddress,
    catUtxo: cat.utxo,
    recipientAddress: wallet.recipientAddress,
    feeRatePerVbyte: args.feeRatePerVbyte,
  };
  const scureNetwork = toScureNetwork(args.network);
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildTransfer(params, funding, feeSats, true);
      return { vsize: computePsbtVsize({ psbt: built.psbt, network: scureNetwork }), finalFeeSats: built.finalFeeSats };
    },
    feeRatePerVbyte: args.feeRatePerVbyte,
    feeBudgetSats: funding.value,
  });
  if (!resolved) throw unfundable('a transfer', args.feeRatePerVbyte);
  return { isEstimate: true, totalSats: resolved.finalFeeSats, networkFeeSats: resolved.finalFeeSats, vsize: resolved.vsize };
}

/**
 * What a bid costs the buyer, before a wallet is connected: the price,
 * the seller's coin (paid to the seller and received back with the cat) and
 * the network fee. Built with `buildBid` and `resolveCatTxFee`, as
 * `simulateCreateBid` does, for the shared pre-connect wallet as the buyer.
 *
 * `catValueSats` is the value of the coin the cat sits on, which the page
 * knows from the cat it shows; it is required because it is part of the price
 * and a cat can sit on any size. The seller's cat is on a taproot address and
 * the seller is paid at a native segwit one: the seller's real address types
 * change the size by a few vbytes. Throws on a fee rate or price that is not
 * positive.
 */
export function estimateMakeBidBeforeConnect(args: {
  feeRatePerVbyte: number;
  network: Network;
  priceSats: number;
  catValueSats: number;
}): MakeBidBeforeConnectEstimate {
  if (!(args.priceSats > 0)) throw new Error(`priceSats must be positive; got ${args.priceSats}`);
  const wallet = preConnectWallet(args.network);
  const cat = preConnectCat(args.network);
  const funding = fundingCoin(args.network);
  const scureNetwork = toScureNetwork(args.network);
  const params: CreateBidCoreParams = {
    walletType: KnownOrdinalWalletType.xverse,
    network: args.network,
    paymentPublicKey: wallet.paymentPublicKey,
    paymentAddress: wallet.paymentAddress,
    buyerReceiveAddress: wallet.recipientAddress,
    sellerPaymentAddress: wallet.paymentAddress,
    targetCat: { ...cat.utxo, value: args.catValueSats, scriptPubKey: btc.p2tr(cat.key, undefined, scureNetwork).script },
    // An estimate before connecting: nothing is named, the read only previews.
    expectedCatIds: null,
    expectedInscriptionIds: null,
    priceSats: args.priceSats,
    feeRatePerVbyte: args.feeRatePerVbyte,
  };
  const budget = funding.value - args.priceSats - args.catValueSats;
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildBid(params, funding, feeSats, true);
      return {
        // Input 0 is the seller's cat, signed later by the seller.
        vsize: computePsbtVsize({ psbt: built.psbt, network: scureNetwork, nonSignableInputs: [0] }),
        finalFeeSats: budget - built.changeSats,
      };
    },
    feeRatePerVbyte: args.feeRatePerVbyte,
    feeBudgetSats: budget,
  });
  if (!resolved) throw unfundable('a bid', args.feeRatePerVbyte);
  return {
    isEstimate: true,
    totalSats: args.priceSats + args.catValueSats + resolved.finalFeeSats,
    networkFeeSats: resolved.finalFeeSats,
    vsize: resolved.vsize,
    priceSats: args.priceSats,
    catValueSats: args.catValueSats,
  };
}
