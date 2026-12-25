import { insufficientFundsOf, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { computePsbtVsize } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { resolveCatTxFee } from '../cat21-fee/resolve-cat-tx-fee.helper.js';
import { AnnotatedFundingUtxo, ExpertRequiredCause, FundingRecommendation, recommendFunding, WalletAddressTopology } from '../cat21-fee/funding-safety.js';
import { FundingBlockedError } from '../cat21-fee/funding-blocked-error.js';
import { assertPinnedFundingHeld } from '../cat21-fee/funding-selection-changed-error.js';
import { assertAssetSpendPermitted, ExecuteFundingOptions } from '../cat21-fee/asset-spend-not-permitted-error.js';
import { CandidateFeeRow, resolveCandidateFees } from '../cat21-fee/candidate-fees.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { finalizeBidBuyerInputs } from '../cat21-bid/finalize-bid-buyer-inputs.js';
import { assertBidCanConfirm } from '../cat21-bid/verify-bid-can-confirm.js';
import { createBidCounterparties } from '../cat21-bid/bid-counterparties.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import {
  ContentScanPort,
  CoreFundingUtxo,
  BidCreateSignPort,
  UtxosPort,
} from './ports.js';
import type { CatId } from './cat-id.js';
import {
  assertBidAcceptable,
  namedCoinContentOf,
  readBidAcceptContent,
  type CatUtxoContent,
  type CatUtxoContentPort,
} from './cat-utxo-content.js';
import type { InscriptionId } from './inscription-id.js';
import { describeFundingPick, DroppedSelection, FundingPinContent, pickedFundingStatus, selectFunding, unpickedFundingStatus, type FundingStatus } from './select-funding.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { fundingBlockedBy, readPayingCoins } from './coin-details.js';


/**
 * Everything the create-bid core needs, framework-agnostic. The BUYER builds
 * and buyer-signs a bid PSBT for a specific cat; the seller later signs
 * input 0 and broadcasts. The buyer funds `price + cat value + fee`; the cat's
 * whole UTXO value is preserved to output 0 (ord parity).
 */
export interface CreateBidCoreParams {
  walletType: KnownOrdinalWalletType;
  network: Network;
  /** Buyer's payment identity — funds the bid + receives change. */
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  /** Where the cat lands for the buyer (their ordinals address). */
  buyerReceiveAddress: string;
  /** Seller's payment address (paid `price + sellerInput.value`). */
  sellerPaymentAddress: string;
  /** The cat being bought — the seller's cat UTXO (its whole value is preserved). */
  targetCat: { txid: string; vout: number; value: number; scriptPubKey: Uint8Array };
  /**
   * Every cat on the seller's UTXO, bonus cats included, by cat id: with
   * `expectedInscriptionIds`, everything the buyer bids on, named as the
   * seller names it on accept (ord's repeatable `--inscription`). The bid is
   * refused when a name repeats, when the UTXO carries something not listed,
   * or when a listed one is not on it. Both null only to preview what is on
   * the UTXO (`simulateCreateBid` then names it in `catUtxoContent`);
   * `createBid` refuses null.
   */
  expectedCatIds: readonly CatId[] | null;
  /** Every ord inscription on the seller's UTXO, by inscription id. A lockTime-21 reveal is in both lists. */
  expectedInscriptionIds: readonly InscriptionId[] | null;
  priceSats: number;
  feeRatePerVbyte: number;
  /**
   * Expert-mode explicit funding pick; omitted ⇒ the safe auto coin.
   * Carries what was shown on the coin when it was chosen (`bucket`,
   * `assets`); absent reads as clean. A coin whose scan now finds more is
   * dropped as `contents-changed` and execute throws
   * `FundingSelectionChangedError`.
   */
  selectedFundingUtxo?: (CoreFundingUtxo & FundingPinContent) | null;
  /**
   * How the CALLER's wallet lays out its addresses, from
   * `isOneAddressWallet({ paymentAddress, ordinalsAddress })`.
   *
   * Passed in rather than derived here for two reasons. This layer holds
   * `paymentAddress` but not `ordinalsAddress` (`recipientAddress` is a
   * destination, which may be someone else entirely), so it cannot derive the
   * answer correctly. And the same core serves UI flows and autonomous agent
   * flows: the notice-versus-warning relaxation is a policy about what a HUMAN
   * is shown before clicking, so an unattended caller must be able to decline
   * it by simply not passing anything. Omitted means the blocking branch, which
   * is the correct direction for a caller that forgot.
   */
  fundingTopology?: WalletAddressTopology;
}

/**
 * `asset-notice` is `ready` plus an obligation: a funding coin WAS selected and
 * the flow may proceed, but the coin carries assets, so the caller must show
 * the user what is on it BEFORE they can act. Kept distinct from `ready` so a
 * consumer renders the status instead of re-deriving the distinction from the
 * recommendation, which is how two surfaces drift apart.
 */
export type CreateBidStatus = FundingStatus;

export interface CreateBidSimulationResult {
  /**
   * Everything that moves with the cat: every cat and ord inscription on the
   * cat's sat (`CatUtxoContent.assets`), read before anything is built. A page
   * shows it before the click; an agent receives the same list.
   */
  catUtxoContent: CatUtxoContent;
  status: CreateBidStatus;
  /**
   * Set when an explicit pick was replaced: the coin the user chose is gone,
   * or no longer covers the action at this rate. `null` when the resolved coin
   * IS the chosen one, or when nothing was chosen.
   */
  droppedSelection: DroppedSelection | null;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  /**
   * The coin that will be SPENT, an explicit pick included, with its scan
   * bucket and the assets the scan named on it (`assets`). That is what an
   * `asset-notice` must show; `recommendation.recommended` is the coin the SDK
   * would choose, which differs whenever the user picked another one.
   */
  buyerFundingUtxo: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /**
   * Why the funding coin is not plain bitcoin: `named-assets`, `unnamed-assets`
   * (assets the scan could not name) or `unknown-content` (its scan failed).
   * Null when it is clean or nothing resolves. An `asset-notice` notice reads
   * this for what it can truthfully say.
   */
  fundingCause: ExpertRequiredCause | null;
  vsize: number | null;
  feeSats: number | null;
  /** Of `feeSats`, what the buyer's bid funding pays over the rate (`CandidateFeeRow.absorbedSubDustSats`, same figure as its row); null with no coin picked. */
  absorbedSubDustSats: number | null;
  changeSats: number | null;
  /**
   * The two targets selection actually uses. `fundingRequirementSats` is the
   * feasibility floor: a coin below it cannot fund the bid at all.
   * `fundingPreferredSats` is the change-headroom target, and selection PREFERS
   * a candidate clearing it whenever any does. Anyone choosing a coin size from
   * the requirement alone is working from half the rule.
   */
  fundingRequirementSats: number;
  /**
   * What to tell the person when nothing covers: the case, the amount to
   * send and where (`insufficientFunds`). Set exactly when `status` is
   * `insufficient` and the price is known; an agent reads the same.
   */
  insufficientFunds: InsufficientFunds | null;
  fundingPreferredSats: number;
  /**
   * What each candidate coin would cost as the funding input. Present so a coin
   * picker (a screen or an agent's API) can show the fee per row: the
   * dust-absorb rule makes the realised fee differ between coins, so the cost
   * is part of the choice, not a constant.
   */
  candidateFees: CandidateFeeRow[];
  /**
   * The seller this bid trades with, as `AgentActionContext
   * .counterpartyAddresses` takes it: the seller's payment address and the
   * cat UTXO's address (`createBidCounterparties`).
   */
  counterpartyAddresses: string[];
}

export interface CreateBidArtifact {
  /** Buyer-signed bid PSBT bytes — the bid. Input 0 stays for the seller. */
  bidPsbt: Uint8Array;
  buyerFundingUtxo: CoreFundingUtxo;
  feeSats: number;
  changeSats: number;
  /** Everything the buyer receives: every cat and ord inscription on the seller's UTXO, each named. */
  catUtxoContent: CatUtxoContent;
}

interface BidPlan {
  status: CreateBidStatus;
  droppedSelection: DroppedSelection | null;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  pick: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /** Why the pick is not plain bitcoin (`pickedFundingStatus`); null when clean or there is no pick. */
  pickCause: ExpertRequiredCause | null;
  vsize: number | null;
  /** Two-pass miner fee (fed to the real build). */
  feeSats: number | null;
  absorbedSubDustSats: number | null;
  changeSats: number | null;
  requirementSats: number;
  preferredSats: number;
  candidateFees: CandidateFeeRow[];
}

/**
 * Build the bid PSBT for one buyer funding pick + fee. Exported so the
 * framework-agnostic create-bid orchestrator reuses it instead of
 * duplicating the prepare-inputs + `buildCat21BidPsbt` composition. Throws
 * instead of handing out a bid for signing whose values do not add up.
 */
/* jscpd:ignore-start -- per-operation funding-plan and PSBT-build flow, deliberately
   mirrored across mint/transfer/bid. Bid differs load-bearingly: its fee derives
   from changeSats and its plan return carries feeSats/changeSats, not built/buildFeeSats.
   A shared abstraction over this money-path fee/funding pipeline is what the typed-triple
   rule prevents, so the parallelism is marked, not extracted. */
export function buildBid(
  params: CreateBidCoreParams,
  funding: CoreFundingUtxo,
  feeSats: number,
  isSimulation: boolean,
): { psbt: Uint8Array; changeSats: number } {
  const buyerInput = prepareBidBuyerInput({
    utxo: {
      txid: funding.txid,
      vout: funding.vout,
      value: funding.value,
      status: { confirmed: true },
      transactionHex: funding.transactionHex,
    },
    paymentPublicKey: params.paymentPublicKey,
    paymentAddress: params.paymentAddress,
    isSimulation,
    network: params.network,
  });
  const built = buildCat21BidPsbt({
    walletType: params.walletType,
    network: params.network,
    sellerInput: {
      txid: params.targetCat.txid,
      vout: params.targetCat.vout,
      value: params.targetCat.value,
      scriptPubKey: params.targetCat.scriptPubKey,
    },
    buyerInputs: [buyerInput],
    destinations: {
      buyerReceiveAddress: params.buyerReceiveAddress,
      sellerPaymentAddress: params.sellerPaymentAddress,
      buyerChangeAddress: params.paymentAddress,
    },
    priceSats: params.priceSats,
    feeSats,
  });
  if (!isSimulation) assertBidCanConfirm(built.psbt);
  return { psbt: built.psbt, changeSats: built.changeSats };
}

/**
 * Reads the cat UTXO first and applies ord's accept rule to it, the rule the
 * seller's accept will apply (`assertBidAcceptable`; without names only the
 * part that needs none, `readBidAcceptContent`), then plans the funding.
 */
async function planBid(
  params: CreateBidCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<BidPlan & { catUtxoContent: CatUtxoContent }> {
  const outpoint = `${params.targetCat.txid}:${params.targetCat.vout}`;
  const names = namedCoinContentOf(params);
  const catUtxoContent = names
    ? await assertBidAcceptable(ports.catUtxoContent, outpoint, names, 'create-bid')
    : await readBidAcceptContent(ports.catUtxoContent, outpoint, 'create-bid');
  return { ...await planBidFunding(params, ports), catUtxoContent };
}

async function planBidFunding(
  params: CreateBidCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<BidPlan> {
  const empty = recommendFunding<CoreFundingUtxo & AnnotatedFundingUtxo>([], 0);
  if (!params.feeRatePerVbyte || params.feeRatePerVbyte <= 0 || !params.priceSats || params.priceSats <= 0) {
    return {
      status: 'insufficient', droppedSelection: null, recommendation: empty, pick: null, pickCause: null, absorbedSubDustSats: null, vsize: null, feeSats: null, changeSats: null,
      // Not measurable on this path: the targets come from a real build, and
      // there is either no fee rate or no coin to build against. 0 says
      // "unknown" honestly rather than implying a floor nobody computed.
      requirementSats: 0, preferredSats: 0, candidateFees: [],
    };
  }
  const utxos = await readPayingCoins(ports.utxos, params, [params.targetCat]);
  // Buyer funds price + the cat's REAL UTXO value (output 0, ord parity) + fee.
  // `feeBudget(coinValue)` is the max fee once price + cat value are set aside.
  const feeBudget = (coinValue: number) => coinValue - params.priceSats - params.targetCat.value;
  const bidVsize = (built: { psbt: Uint8Array }) =>
    computePsbtVsize({
      psbt: built.psbt,
      network: toScureNetwork(params.network),
      // Input 0 is the seller's cat UTXO (they sign later); fake its witness.
      nonSignableInputs: [0],
    });

  // Guess-free coverage target: price + cat value + the NO-CHANGE bid fee,
  // measured from a real build (no vB estimate).
  // Measured on a stand-in coin: the size depends on the address types,
  // not on the coin, so the requirement is known for an empty wallet too.
  const measuringCoin: CoreFundingUtxo = { txid: '0'.repeat(64), vout: 0, value: params.priceSats + params.targetCat.value + 100_000_000 };
  const noChangeVsize = bidVsize(buildBid(params, measuringCoin, feeBudget(measuringCoin.value), true));
  const target = params.priceSats + params.targetCat.value + feeSatsAtRate(noChangeVsize, params.feeRatePerVbyte);
  // Preferred (change-headroom) target: a coin >= this leaves an above-dust
  // change at the requested rate, so the realised fee-rate lands on the typed
  // rate instead of a sub-dust leftover being absorbed into the fee. Delta over
  // the feasibility `target`. The dust floor is the buyer change address's own
  // (`changeDustFloor(params.paymentAddress)`) — the SAME floor the bid
  // builder uses, so a P2WPKH/P2TR coin whose change lands in [floor, 546) is
  // recognised as headroom rather than excluded (which would fall back to a
  // dust-cliff coin that over-pays). selectFunding biases the auto-pick toward
  // such a coin, falling back to a tight one only when none has headroom.
  const withChangeVsize = bidVsize(buildBid(params, measuringCoin, 0, true));
  const preferredTarget =
    target +
    feeSatsAtRate(withChangeVsize, params.feeRatePerVbyte) -
    feeSatsAtRate(noChangeVsize, params.feeRatePerVbyte) +
    changeDustFloor(params.paymentAddress);
  const recommendation = await selectFunding(utxos, target, ports.scan, preferredTarget, params.fundingTopology);
  // Per-coin cost for the picker, on every status: the surface that renders a
  // choice needs the fee for each row, not only for the row we would have
  // picked. Same two-pass resolution the chosen coin goes through.
  const candidateFees = resolveCandidateFees(recommendation.candidates, {
    simulate: (candidate, feeSats) => {
      const built = buildBid(params, candidate, feeSats, true);
      return { vsize: bidVsize(built), finalFeeSats: feeBudget(candidate.value) - built.changeSats };
    },
    feeBudgetFor: (candidate) => feeBudget(candidate.value),
    feeRatePerVbyte: params.feeRatePerVbyte,
  });
  const { pick, droppedSelection } = describeFundingPick(recommendation, target, params.selectedFundingUtxo);
  if (!pick) {
    return {
      status: unpickedFundingStatus(recommendation.status),
      droppedSelection,
      recommendation,
      pick: null, pickCause: null, absorbedSubDustSats: null,
      vsize: null,
      feeSats: null,
      changeSats: null,
      requirementSats: target,
      preferredSats: preferredTarget,
      candidateFees,
    };
  }
  // Guess-free per-coin fee: with-change form, falling back to no-change/absorb.
  const budget = feeBudget(pick.value);
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildBid(params, pick, feeSats, true);
      return { built, vsize: bidVsize(built), finalFeeSats: budget - built.changeSats };
    },
    feeRatePerVbyte: params.feeRatePerVbyte,
    feeBudgetSats: budget,
  });
  if (!resolved) {
    return {
      status: 'insufficient', droppedSelection, recommendation, pick: null, pickCause: null, absorbedSubDustSats: null, vsize: null, feeSats: null, changeSats: null,
      requirementSats: target, preferredSats: preferredTarget, candidateFees,
    };
  }
  // Status and cause come from the pick's own content (`pickedFundingStatus`).
  // 'asset-notice' is enabled-with-warning; the blocking answers return above
  // with pick === null.
  return {
    ...pickedFundingStatus(pick),
    droppedSelection,
    recommendation,
    pick,
    vsize: resolved.vsize,
    feeSats: resolved.finalFeeSats,
    absorbedSubDustSats: resolved.absorbedSubDustSats,
    changeSats: resolved.built.changeSats,
    requirementSats: target,
    preferredSats: preferredTarget,
    candidateFees,
  };
}

/**
 * Preview a bid: content-checked buyer-funding selection + two-pass fee,
 * no signing. `ready` = a safe funding coin covers price + cat value + fee.
 */
/* jscpd:ignore-end */

export async function simulateCreateBid(
  params: CreateBidCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<CreateBidSimulationResult> {
  const plan = await planBid(params, ports);
  return {
    status: plan.status,
    droppedSelection: plan.droppedSelection,
    recommendation: plan.recommendation,
    buyerFundingUtxo: plan.pick,
    fundingCause: plan.pickCause,
    vsize: plan.vsize,
    feeSats: plan.feeSats,
    absorbedSubDustSats: plan.absorbedSubDustSats,
    changeSats: plan.changeSats,
    fundingRequirementSats: plan.requirementSats,
    insufficientFunds: insufficientFundsOf('create-bid', params.paymentAddress, { status: plan.status, requiredSats: plan.requirementSats, candidates: plan.recommendation.candidates }),
    fundingPreferredSats: plan.preferredSats,
    candidateFees: plan.candidateFees,
    catUtxoContent: plan.catUtxoContent,
    counterpartyAddresses: createBidCounterparties({
      sellerPaymentAddress: params.sellerPaymentAddress,
      targetCatScriptPubKey: params.targetCat.scriptPubKey,
      network: params.network,
    }),
  };
}

/**
 * Build + buyer-sign a bid and return the bid artifact (the partial PSBT;
 * input 0 stays unsigned for the seller). Does NOT broadcast. Throws
 * `FundingBlockedError` (cause, recommended coin, named assets) when the
 * recommendation is `expert-required`, and a plain `Error` when nothing covers. Throws
 * `FundingSelectionChangedError`, before anything is signed, when
 * `selectedFundingUtxo` is set and that coin is gone or no longer covers.
 * Throws `AssetSpendNotPermittedError`, before anything is signed, when
 * `options.assetSpend` is `'refuse'` and the coin to spend is not clean.
 */
export async function createBid(
  params: CreateBidCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort; signBid: BidCreateSignPort },
  options: ExecuteFundingOptions,
): Promise<CreateBidArtifact> {
  if (!namedCoinContentOf(params)) {
    throw new Error('Name every cat and inscription on the seller UTXO (expectedCatIds, expectedInscriptionIds) before creating the bid');
  }
  const plan = await planBid(params, ports);
  assertPinnedFundingHeld(params.selectedFundingUtxo, plan);
  // 'asset-notice' executes: a coin will be spent and it carries assets, which
  // the money-path rule calls an enabled CTA with a notice. Requiring 'ready'
  // refused the separate-payment-address auto-pick.
  const proceeds = plan.status === 'ready' || plan.status === 'asset-notice';
  if (!proceeds || !plan.pick || plan.feeSats == null || plan.changeSats == null) {
    if (plan.status === 'expert-required') {
      throw fundingBlockedBy(plan.recommendation);
    }
    throw new Error(
      plan.status === 'scanning'
        ? 'Still checking what the funding coins hold. Try again in a moment.'
        : 'Insufficient funds for bid at the current price + fee rate',
    );
  }
  assertAssetSpendPermitted(options, plan.pick, plan.recommendation);
  const { psbt } = buildBid(params, plan.pick, plan.feeSats, false);
  // Buyer inputs are 1..N (input 0 is the seller's cat). One funding coin => [1].
  const bidPsbt = finalizeBidBuyerInputs(await ports.signBid.signBuyerInputs(psbt, [1]), psbt);
  return { bidPsbt, buyerFundingUtxo: plan.pick, feeSats: plan.feeSats, changeSats: plan.changeSats, catUtxoContent: plan.catUtxoContent };
}
