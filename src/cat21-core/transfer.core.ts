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
import {
  BuildCat21TransferResult,
  buildCat21TransferPsbt,
} from '../cat21-transfer/cat21-transfer.helper.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import {
  prepareTransferCatInput,
  prepareTransferFundingInput,
} from '../cat21-transfer/cat21-transfer-input-adapter.js';
import {
  BroadcastOutcome,
  BroadcastPort,
  ContentScanPort,
  CoreFundingUtxo,
  SignPort,
  UtxosPort,
} from './ports.js';
import { CatUtxoRefusedError, parseCatId, readCatUtxoForTransfer, satpointOfCat, satpointOffset, type CatUtxoContent, type CatUtxoContentPort, type CatUtxoRead } from './cat-utxo-content.js';
import { landingInfoFields, type LandingInfoFields } from './asset-names.js';
import { assertCatUtxoConsented, catUtxoStayInfo, type CatUtxoConsentContext } from './cat-utxo-consent.js';
import { satDestinationVout, type AssetConsent, type AssetConsentRequest } from './asset-consent.js';
import { flowTxOfPsbt, scriptHexOf } from './asset-consent-psbt.js';
import { describeFundingPick, DroppedSelection, FundingPinContent, pickedFundingStatus, selectFunding, unpickedFundingStatus, type FundingStatus } from './select-funding.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { broadcastSigned, spendOfSignedTx } from './broadcast-spend.js';
import { unfundedError, readPayingCoins } from './coin-details.js';


/**
 * Everything the transfer core needs, framework-agnostic. Pubkeys are raw bytes
 * (no wallet-object dependency). The cat rides input 0 (at `ordinalsAddress`);
 * funding rides inputs 1+ (at `paymentAddress`).
 */
export interface TransferCoreParams {
  walletType: KnownOrdinalWalletType;
  network: Network;
  ordinalsPublicKey: Uint8Array;
  ordinalsAddress: string;
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  /** The cat-bearing UTXO to move (preserved whole at output 0 by default). */
  catUtxo: { txid: string; vout: number; value: number };
  /**
   * The cat to move (`CatId`, its mint txid). A coin that was read and does
   * not carry it is refused as `not-on-input`, which no confirmation lifts.
   */
  expectedCatId: string;
  recipientAddress: string;
  feeRatePerVbyte: number;
  /**
   * Expert-mode explicit funding pick — spent even if it carries assets (the
   * user chose it). Omitted ⇒ the safe auto-recommendation is used.
   *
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
  /** Optional resize (GROW/SHRINK); omitted ⇒ PRESERVE the cat UTXO size. */
  targetPostageSats?: number;
  /**
   * Confirmations of what leaves with the cat coin beyond the cat's sat
   * (`AssetConsentRequest`, from a refusal's `consentRequest` or a result's
   * `assetConsentRequest`). Omitted means none: a coin carrying more than
   * the cat's sat is refused, as without confirmations.
   */
  assetConsents?: ReadonlyArray<AssetConsent>;
}

/**
 * `asset-notice` is `ready` plus an obligation: a funding coin WAS selected and
 * the flow may proceed, but the coin carries assets, so the caller must show
 * the user what is on it BEFORE they can act. Kept distinct from `ready` so a
 * consumer renders the status instead of re-deriving the distinction from the
 * recommendation, which is how two surfaces drift apart.
 */
export type TransferStatus = FundingStatus;

/** `landingInfo` tells which rare sats of the cat's coin stay the wallet's own, as change of a smaller cat coin for example. */
export interface TransferSimulationResult extends LandingInfoFields {
  /**
   * Everything that moves with the cat: every cat and ord inscription on the
   * cat's sat (`CatUtxoContent.assets`), read before anything is built. A page
   * shows it before the click; an agent receives the same list.
   */
  catUtxoContent: CatUtxoContent;
  /**
   * What the transfer moves beyond the cat's sat, as confirmed by
   * `assetConsents`: shown with its statements while the confirmation
   * stands. Null when nothing beyond the cat's sat leaves.
   */
  assetConsentRequest: AssetConsentRequest | null;
  status: TransferStatus;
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
  fundingUtxo: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /**
   * Why the funding coin is not plain bitcoin: `named-assets`, `unnamed-assets`
   * (assets the scan could not name) or `unknown-content` (its scan failed).
   * Null when it is clean or nothing resolves. An `asset-notice` notice reads
   * this for what it can truthfully say.
   */
  fundingCause: ExpertRequiredCause | null;
  vsize: number | null;
  /** Realised miner fee (incl. absorbed sub-dust change). */
  feeSats: number | null;
  /** Of `feeSats`, what the transfer pays over the rate (`CandidateFeeRow.absorbedSubDustSats`, same figure as its row); null with no coin picked. */
  absorbedSubDustSats: number | null;
  changeSats: number | null;
  /** Output-0 size actually emitted (the recipient's cat UTXO). */
  catOutputSats: number | null;
  /**
   * The two targets selection actually uses. `fundingRequirementSats` is the
   * feasibility floor: a coin below it cannot fund the transfer at all.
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
}

interface TransferPlan {
  status: TransferStatus;
  droppedSelection: DroppedSelection | null;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  pick: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /** Why the pick is not plain bitcoin (`pickedFundingStatus`); null when clean or there is no pick. */
  pickCause: ExpertRequiredCause | null;
  /** Pass-2 build result (size numbers) + the fee to feed the real build. */
  built: BuildCat21TransferResult | null;
  vsize: number | null;
  buildFeeSats: number | null;
  absorbedSubDustSats: number | null;
  requirementSats: number;
  preferredSats: number;
  candidateFees: CandidateFeeRow[];
}

/** Build the transfer PSBT for one funding pick + fee (sim or real). */
/**
 * Build the transfer PSBT for one funding pick + fee (simulation or real).
 * Exported so the framework-agnostic transfer orchestrator reuses it instead
 * of duplicating the prepare-inputs + `buildCat21TransferPsbt` composition.
 */
/* jscpd:ignore-start -- per-operation funding-plan and PSBT-build flow, deliberately
   mirrored across mint/transfer/bid. Each has its own fee math (target, feeBudget),
   its own simulate closure (transfer/mint read finalFeeSats; bid derives it from
   changeSats) and its own plan return shape (built/buildFeeSats vs feeSats/changeSats).
   A shared abstraction over this money-path fee/funding pipeline is exactly what the
   typed-triple rule prevents, so the structural parallelism is marked, not extracted. */
export function buildTransfer(
  params: Omit<TransferCoreParams, 'expectedCatId'>,
  funding: CoreFundingUtxo,
  feeSats: number,
  isSimulation: boolean,
): BuildCat21TransferResult {
  const catInput = prepareTransferCatInput({
    utxo: {
      txid: params.catUtxo.txid,
      vout: params.catUtxo.vout,
      value: params.catUtxo.value,
      status: { confirmed: true },
    },
    paymentPublicKey: params.ordinalsPublicKey,
    paymentAddress: params.ordinalsAddress,
    isSimulation,
    network: params.network,
  });
  const fundingInput = prepareTransferFundingInput({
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
  return buildCat21TransferPsbt({
    walletType: params.walletType,
    network: params.network,
    catUtxo: catInput,
    fundingInputs: [fundingInput],
    destinations: {
      recipientAddress: params.recipientAddress,
      senderChangeAddress: params.paymentAddress,
    },
    feeSats,
    targetPostageSats: params.targetPostageSats,
  });
}

/**
 * Reads the cat UTXO first (`readCatUtxoForTransfer`), then plans the funding.
 */
async function planTransfer(
  params: TransferCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<TransferPlan & { catUtxoRead: CatUtxoRead }> {
  const catUtxoRead = await readCatUtxoForTransfer(ports.catUtxoContent, `${params.catUtxo.txid}:${params.catUtxo.vout}`, params.expectedCatId);
  return { ...await planTransferFunding(params, ports), catUtxoRead };
}

/** The cat coin is input 0; output 0 goes to the recipient. */
function transferConsentContext(params: TransferCoreParams, psbt: Uint8Array): CatUtxoConsentContext {
  return {
    network: params.network,
    action: 'transfer',
    role: 'cat-utxo',
    outpoint: `${params.catUtxo.txid}:${params.catUtxo.vout}`,
    tx: flowTxOfPsbt(psbt, params.network),
    inputIndex: 0,
    counterparty: 'recipient',
    ownScripts: new Set([scriptHexOf(params.paymentAddress, params.network), scriptHexOf(params.ordinalsAddress, params.network)]),
  };
}

/**
 * Throws when the cat to move does not land in output 0. A smaller
 * `targetPostageSats` cuts the coin's end off output 0, and a cat can sit
 * there. A coin that could not be read gives no place to check: the request
 * for unchecked content says that the cat may not be on it.
 */
function assertCatInOutputZero(params: TransferCoreParams, content: CatUtxoContent, psbt: Uint8Array): void {
  const satpoint = satpointOfCat(content, parseCatId(params.expectedCatId));
  if (satpoint === null) return;
  const offset = satpointOffset(satpoint);
  if (satDestinationVout(flowTxOfPsbt(psbt, params.network), 0, BigInt(offset)) !== 0) {
    throw new Error(`the cat sits at offset ${offset} of its coin and would not land in output 0; pass a larger targetPostageSats or none`);
  }
}

/**
 * The confirmation check on a built transfer: the cat to move lands in
 * output 0, and what else leaves is confirmed. Without a built transaction
 * there is no destination to confirm, so a coin with something leaving
 * stays refused.
 */
export function consentedTransfer(params: TransferCoreParams, read: CatUtxoRead, psbt: Uint8Array | null): AssetConsentRequest | null {
  if (psbt) assertCatInOutputZero(params, read.content, psbt);
  if (!read.leaving) return null;
  // A rare sat is asked about with its destination; without a coin to pay from there is none, and that is what is said.
  if (!psbt && read.leaving.refusal.reason === 'rare-sats') return null;
  if (!psbt) throw new CatUtxoRefusedError(`${params.catUtxo.txid}:${params.catUtxo.vout}`, read.leaving.refusal);
  return assertCatUtxoConsented(read, transferConsentContext(params, psbt), params.assetConsents);
}

async function planTransferFunding(
  params: TransferCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<TransferPlan> {
  const empty = recommendFunding<CoreFundingUtxo & AnnotatedFundingUtxo>([], 0);
  if (!params.feeRatePerVbyte || params.feeRatePerVbyte <= 0) {
    return {
      status: 'insufficient', droppedSelection: null, recommendation: empty, pick: null, pickCause: null, absorbedSubDustSats: null, built: null, vsize: null, buildFeeSats: null,
      // Not measurable on this path: the targets come from a real build, and
      // there is either no fee rate or no coin to build against. 0 says
      // "unknown" honestly rather than implying a floor nobody computed.
      requirementSats: 0, preferredSats: 0, candidateFees: [],
    };
  }
  const utxos = await readPayingCoins(ports.utxos, params, [params.catUtxo]);
  const measureVsize = (built: { psbt: Uint8Array }) =>
    computePsbtVsize({ psbt: built.psbt, network: toScureNetwork(params.network) });
  // Cat preserved (funded by input 0); funding covers ONLY the miner fee. GROW
  // spends some funding on the padded cat output; SHRINK frees the cat's surplus
  // into the fee budget. `feeBudget(coinValue)` is the max fee a given funding
  // value can pay (whole coin, no change).
  const catOutputSats = params.targetPostageSats ?? params.catUtxo.value;
  const feeBudget = (coinValue: number) => coinValue + params.catUtxo.value - catOutputSats;

  // Guess-free coverage target: the no-change transfer fee plus any growth, measured from a real
  // build (vsize depends on input/output TYPES, not values).
  // Measured on a stand-in coin: the size depends on the address types,
  // not on the coin, so the requirement is known for an empty wallet too.
  const measuringCoin: CoreFundingUtxo = { txid: '0'.repeat(64), vout: 0, value: params.catUtxo.value + catOutputSats + 100_000_000 };
  const noChangeVsize = measureVsize(buildTransfer(params, measuringCoin, feeBudget(measuringCoin.value), true));
  // GROW: the coin also pays what the cat's output gains.
  const growthSats = Math.max(0, catOutputSats - params.catUtxo.value);
  const target = growthSats + feeSatsAtRate(noChangeVsize, params.feeRatePerVbyte);
  // Preferred (change-headroom) target: a coin >= this leaves an above-dust
  // change at the requested rate, so the realised fee-rate lands on the typed
  // rate instead of a sub-dust leftover being absorbed into the fee. Expressed
  // as a delta over the feasibility `target` so it inherits target's exact
  // (preserve / grow / shrink) semantics. selectFunding biases the auto-pick
  // toward such a coin, falling back to a tight coin when none exists.
  const withChangeVsize = measureVsize(buildTransfer(params, measuringCoin, 0, true));
  const preferredTarget =
    target +
    feeSatsAtRate(withChangeVsize, params.feeRatePerVbyte) -
    feeSatsAtRate(noChangeVsize, params.feeRatePerVbyte) +
    changeDustFloor(params.paymentAddress);
  const recommendation = await selectFunding(utxos, target, ports.scan, preferredTarget, params.fundingTopology, params.selectedFundingUtxo);
  // Per-coin cost for the picker, on every status: the surface that renders a
  // choice needs the fee for each row, not only for the row we would have
  // picked. Same two-pass resolution the chosen coin goes through.
  const candidateFees = resolveCandidateFees(recommendation.candidates, {
    simulate: (candidate, feeSats) => {
      const built = buildTransfer(params, candidate, feeSats, true);
      return { vsize: measureVsize(built), finalFeeSats: built.finalFeeSats };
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
      built: null,
      vsize: null,
      buildFeeSats: null,
      requirementSats: target,
      preferredSats: preferredTarget,
      candidateFees,
    };
  }
  // Guess-free per-coin fee: with-change form, falling back to no-change/absorb.
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildTransfer(params, pick, feeSats, true);
      return { built, vsize: measureVsize(built), finalFeeSats: built.finalFeeSats };
    },
    feeRatePerVbyte: params.feeRatePerVbyte,
    feeBudgetSats: feeBudget(pick.value),
  });
  if (!resolved) {
    return {
      status: 'insufficient', droppedSelection, recommendation, pick: null, pickCause: null, absorbedSubDustSats: null, built: null, vsize: null, buildFeeSats: null,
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
    built: resolved.built,
    vsize: resolved.vsize,
    buildFeeSats: resolved.finalFeeSats,
    absorbedSubDustSats: resolved.absorbedSubDustSats,
    requirementSats: target,
    preferredSats: preferredTarget,
    candidateFees,
  };
}

/**
 * Preview a transfer: content-checked funding selection + two-pass fee, no
 * signing or broadcast. `status: 'ready'` means a safe funding coin was found
 * and the tx is buildable; `expert-required` means only asset coins cover (the
 * UI must surface the picker); `insufficient` means nothing covers.
 */
export async function simulateTransfer(
  params: TransferCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<TransferSimulationResult> {
  const plan = await planTransfer(params, ports);
  const assetConsentRequest = consentedTransfer(params, plan.catUtxoRead, plan.built?.psbt ?? null);
  return {
    assetConsentRequest,
    ...landingInfoFields(plan.built ? catUtxoStayInfo(plan.catUtxoRead.content, transferConsentContext(params, plan.built.psbt)) : []),
    status: plan.status,
    droppedSelection: plan.droppedSelection,
    recommendation: plan.recommendation,
    fundingUtxo: plan.pick,
    fundingCause: plan.pickCause,
    vsize: plan.vsize,
    feeSats: plan.built ? plan.built.finalFeeSats : null,
    absorbedSubDustSats: plan.absorbedSubDustSats,
    changeSats: plan.built ? plan.built.changeSats : null,
    catOutputSats: plan.built ? plan.built.catOutputSats : null,
    fundingRequirementSats: plan.requirementSats,
    insufficientFunds: insufficientFundsOf('transfer', params.paymentAddress, { status: plan.status, requiredSats: plan.requirementSats, candidates: plan.recommendation.candidates }),
    fundingPreferredSats: plan.preferredSats,
    candidateFees: plan.candidateFees,
    catUtxoContent: plan.catUtxoRead.content,
  };
}

/**
 * Execute a transfer end-to-end: select → fee → build → sign → broadcast. The
 * cat UTXO is preserved whole; the fee comes from the safe-auto-selected
 * funding coin (or the explicit expert pick). Throws `FundingBlockedError`
 * (cause, recommended coin, named assets) when the recommendation is
 * `expert-required`, and a plain `Error` when nothing covers. Throws
 * `FundingSelectionChangedError`, before anything is signed, when
 * `selectedFundingUtxo` is set and that coin is gone or no longer covers.
 * Throws `AssetSpendNotPermittedError`, before anything is signed, when
 * `options.assetSpend` is `'refuse'` and the coin to spend is not clean.
 */
/* jscpd:ignore-end */

export async function executeTransfer(
  params: TransferCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort; sign: SignPort; broadcast: BroadcastPort },
  options: ExecuteFundingOptions,
): Promise<BroadcastOutcome & { feeSats: number; catUtxoContent: CatUtxoContent }> {
  const plan = await planTransfer(params, ports);
  assertPinnedFundingHeld(params.selectedFundingUtxo, plan);
  // 'asset-notice' executes: a coin will be spent and it carries assets, which
  // the money-path rule calls an enabled CTA with a notice. Requiring 'ready'
  // refused the separate-payment-address auto-pick.
  const proceeds = plan.status === 'ready' || plan.status === 'asset-notice';
  if (!proceeds || !plan.pick || plan.buildFeeSats == null || plan.built == null) {
    throw unfundedError(plan.status, plan.recommendation, 'Insufficient funds for transfer at the current fee rate');
  }
  assertAssetSpendPermitted(options, plan.pick, plan.recommendation);
  const built = buildTransfer(params, plan.pick, plan.buildFeeSats, false);
  consentedTransfer(params, plan.catUtxoRead, built.psbt);
  const signed = await ports.sign.sign(built.psbt, 'all');
  const outcome = await broadcastSigned(ports.broadcast, signed.hex, () =>
    spendOfSignedTx(built.psbt, signed.hex, params.paymentAddress, params.network));
  // Realised miner fee (incl. absorbed sub-dust change) for spend recording.
  return { ...outcome, feeSats: built.finalFeeSats, catUtxoContent: plan.catUtxoRead.content };
}
