import { insufficientFundsOf, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { landingInfoFields, type ToldSentence } from './asset-names.js';
import { firstValueFrom, from } from 'rxjs';

import { AnnotatedFundingUtxo, ExpertRequiredCause, FundingRecommendation, LandingCovered, recommendFunding, WalletAddressTopology } from '../cat21-fee/funding-safety.js';
import { FundingBlockedError } from '../cat21-fee/funding-blocked-error.js';
import { assertPinnedFundingHeld } from '../cat21-fee/funding-selection-changed-error.js';
import { assertAssetSpendPermitted, ExecuteFundingOptions } from '../cat21-fee/asset-spend-not-permitted-error.js';
import { CandidateFeeRow } from '../cat21-fee/candidate-fees.js';
import {
  createInscribeTransactionsOf,
  InscribeAndBroadcastArgs,
  InscribeAndBroadcastResult,
  inscribeAndBroadcast,
} from '../inscribe/inscribe-orchestrator.js';
import { simulateInscribeFees } from '../inscribe/inscription-fee.helper.js';
import { prepareInscribeFundingInput } from '../inscribe/inscription-input-adapter.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { ContentScanPort, CoreFundingUtxo, UtxosPort } from './ports.js';
import type { InscribeBroadcastTransport } from '../inscribe/inscribe-package-broadcast.js';
import { describeFundingPick, DroppedSelection, FundingPinContent, pickedFundingStatus, readOncePerOutpoint, recommendAvoidingConfirmation, recommendedUsable, selectFunding, unpickedFundingStatus, type FundingStatus } from './select-funding.js';
import { readingPickAhead } from './silent-index.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';
import { consentedLanding, consentRequestsOf, type ChosenRareSat, inscribeConsentContext, inscribeFlowOf, landingInfoOf, landingRefusalOf, readActionInputs, readFundingLanding, type InscribeLeaving } from '../inscribe/inscribe-asset-consent.js';
import type { AssetConsent, AssetConsentRequest } from './asset-consent.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { unfundedError, type PayingCoin, readPayingCoins } from './coin-details.js';
import { refusedCoinRow } from '../cat21-fee/candidate-fees.js';

/**
 * Everything the inscribe core needs, framework-agnostic. Reuses the existing
 * commit+reveal engine (`inscribeAndBroadcast`) but selects the funding coin
 * through the SAME content-checked safe-auto path as the other flows — so an
 * inscribe never auto-spends a coin that carries an inscription / rune / cat /
 * rare sat. It is the full `inscribeAndBroadcast` arg set minus the coin (the
 * core selects it) and the transport (injected as ports).
 */
export interface InscribeCoreParams
  extends Omit<InscribeAndBroadcastArgs, 'paymentOutput' | 'ordinalsAddress' | 'transport' | 'promptForSignedPsbt' | 'actionInputs'> {
  /**
   * Confirmations of what leaves with the coin holding the chosen sat or the
   * padding coin (`AssetConsentRequest`, from a refusal's `consentRequest`
   * or `InscribeSimulation.assetConsentRequests`). Omitted means none: such
   * a coin is refused, as without confirmations.
   */
  assetConsents?: ReadonlyArray<AssetConsent>;
  /**
   * The wallet's other addresses (its ordinals address): what goes there is
   * stated as staying yours. Omitted means none, and that destination is
   * named as the recipient.
   *
   * SECURITY: only from the wallet connection (its ordinals address), never
   * from a request, an intent or user input. Every address here makes a
   * destination the wallet's own, so what goes there is told as information
   * and needs no confirmation; a recipient taken from a request would send
   * an asset away unconfirmed. The operation gates refuse an intent that
   * carries it.
   */
  ownAddresses?: ReadonlyArray<string>;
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
export type InscribeStatus = FundingStatus;

export interface InscribeSimulation {
  /**
   * What the inscribe moves off the coin holding the chosen sat or the
   * padding coin beyond the chosen sat, as confirmed by `assetConsents`:
   * shown with its statements while the confirmation stands. Empty when
   * nothing leaves.
   */
  assetConsentRequests: AssetConsentRequest[];
  /**
   * What the new inscription lands on where that stays the wallet's own (a
   * reinscription, the sat of a cat), one line each, shown as information.
   * Never a gate. Empty when the landing sat carries nothing.
   */
  landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  landingInfoDetails: ToldSentence[];
  /**
   * False when the recommended coin is refused outright by the landing check
   * (`recommendation.recommended.landingRefusal.kind === 'hard'`): it stays
   * the recommendation for want of another, but is never shown as the best
   * fit. True otherwise.
   */
  recommendedUsable: boolean;
  status: InscribeStatus;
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
  /** commit output + commit fee the funding coin must cover. Null if the content is unbuildable. */
  fundingRequirementSats: number | null;
  /**
   * What to tell the person when nothing covers: the case, the amount to
   * send and where (`insufficientFunds`). Set exactly when `status` is
   * `insufficient` and the price is known; an agent reads the same.
   */
  insufficientFunds: InsufficientFunds | null;
  /**
   * The CHANGE-HEADROOM target: the requirement plus this payment address's
   * dust floor. Selection PREFERS a candidate clearing it whenever any
   * candidate does, so a coin between the two is fundable in principle and
   * never chosen in a pool where something else clears it. Exposed because a
   * caller sizing a coin from the requirement alone is working from half the
   * rule.
   */
  fundingPreferredSats: number | null;
  /**
   * Why the targets are null, when they are. Null on a healthy plan. A caller
   * seeing `insufficient` with populated targets has a coin problem; one seeing
   * `insufficient` with a message here has a PARAMS problem, and those want
   * opposite fixes.
   */
  fundingTargetError: string | null;
  /**
   * What each candidate coin would cost as the funding input (commit + reveal).
   * Present so a coin picker (a screen or an agent's API) can show the fee per
   * row: the dust-absorb rule makes the realised fee differ between coins, so
   * the cost is part of the choice, not a constant.
   */
  candidateFees: CandidateFeeRow[];
}

interface InscribePlan {
  /** What leaves with the action inputs, read with positions (`readActionInputs`). */
  leavings: InscribeLeaving[];
  /** The rare sat the sat source was chosen for, told in the information lines (`readActionInputs`). */
  chosenRareSat: ChosenRareSat | null;
  /** The confirmed requests for the pick's build; empty when nothing leaves. */
  assetConsentRequests: AssetConsentRequest[];
  /** The information lines for the pick's build (`inscribeLandingInfo`). */
  landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  landingInfoDetails: ToldSentence[];
  /** What those lines cover on the funding coin, left out of its notice (`inscribeLandingCovered`). */
  landingCovered?: LandingCovered;
  /** The pick's landing sat refused outright (an asset without a position): thrown at the consent check, after the coins are priced. */
  fundingRefusal?: InscribeInputError;
  status: InscribeStatus;
  droppedSelection: DroppedSelection | null;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  pick: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /** Why the pick is not plain bitcoin (`pickedFundingStatus`); null when clean or there is no pick. */
  pickCause: ExpertRequiredCause | null;
  fundingRequirementSats: number | null;
  /**
   * The CHANGE-HEADROOM target: the requirement plus this payment address's
   * dust floor. Selection PREFERS a candidate clearing it whenever any
   * candidate does, so a coin between the two is fundable in principle and
   * never chosen in a pool where something else clears it. Exposed because a
   * caller sizing a coin from the requirement alone is working from half the
   * rule.
   */
  fundingPreferredSats: number | null;
  /**
   * Why the targets are null, when they are. Null on a healthy plan. A caller
   * seeing `insufficient` with populated targets has a coin problem; one seeing
   * `insufficient` with a message here has a PARAMS problem, and those want
   * opposite fixes.
   */
  fundingTargetError: string | null;
  candidateFees: CandidateFeeRow[];
}

/**
 * The inscription's funding requirement (commit output + commit fee), derived
 * from the content + fee rate via `simulateInscribeFees` against a
 * wallet-default-shaped dummy funding input — known before any coin is chosen.
 * Returns null when the content can't be simulated (unbuildable).
 */
/**
 * The feasibility target, plus WHY when it cannot be computed.
 *
 * Everything here runs inside a try, because a malformed param set throws deep
 * in address or key handling rather than returning anything. Swallowing that
 * into a bare null is what made a caller's `insufficient` unexplainable: a
 * missing `network`, an address that does not match its network, or a pubkey
 * that is not a curve point all looked identical to "your coin is too small".
 * So the reason travels with the null.
 */
/* jscpd:ignore-start -- per-operation funding-plan and PSBT-build flow. Inscribe mirrors
   the mint/transfer/bid structure but on its own commit+reveal fee model (two-tx split,
   simulations[].preview); folding it into a shared pipeline would couple that distinct
   money-path fee logic. Marked, not extracted, per the typed-triple rule. */
function inscribeFundingTarget(params: InscribeCoreParams): { target: number | null; error: string | null } {
  if (!params.feeRatePerVbyte || params.feeRatePerVbyte <= 0) {
    return { target: null, error: `feeRatePerVbyte must be positive; got ${String(params.feeRatePerVbyte)}` };
  }
  try {
    const fundingInput = prepareInscribeFundingInput({
      utxo: { txid: '0'.repeat(64), vout: 0, value: 100_000_000, status: { confirmed: true } },
      paymentPublicKey: params.paymentPublicKey,
      paymentAddress: params.paymentAddress,
      isSimulation: true,
      network: params.network,
    });
    const sim = simulateInscribeFees({
      feeRatePerVbyte: params.feeRatePerVbyte,
      body: params.body,
      contentType: params.contentType,
      envelopeFields: params.envelopeFields,
      minimalTagPush: params.minimalTagPush,
      fundingInput,
      senderChangeAddress: params.paymentAddress,
      recipientAddress: params.recipientAddress,
      ephemeralPubkeyXonly: new Uint8Array(32).fill(0x02),
      tip: params.tip,
      walletType: params.walletType,
      // Same floor as the real build, so target and transaction agree.
      changeDustLimitSats: changeDustFloor(params.paymentAddress),
      network: params.network,
    });
    return { target: sim.fundingRequirementSats, error: null };
  } catch (e) {
    return {
      target: null,
      error:
        `could not measure the inscribe target: ${(e as Error).message}. ` +
        'Check that `network` is set and that paymentAddress / recipientAddress belong to it, ' +
        'and that paymentPublicKey is the key for paymentAddress.',
    };
  }
}

/**
 * What each candidate coin would cost to inscribe with: the commit + reveal
 * package fee, measured per coin.
 *
 * Unlike the single-tx flows this is a two-transaction package, so the cost is
 * `totalFeeSats` (commit + reveal) and the size is `combinedVsize`. The commit
 * half already reflects the dust-absorb rule, which is why the number differs
 * between coins rather than being one figure for the whole pool.
 *
 * A coin below the feasibility target cannot fund the commit at all and is
 * reported unfundable without simulating. For the rest, a throw is
 * COIN-specific: the caller only reaches here once `inscribeFundingTarget`
 * measured successfully, so a malformed param set has already been reported as
 * `fundingTargetError` rather than being hidden behind a row of nulls.
 */
function inscribeCandidateFees(
  params: InscribeCoreParams,
  candidates: readonly PayingCoin[],
  targetSats: number,
): CandidateFeeRow[] {
  return candidates.map((candidate) => {
    const refused = refusedCoinRow(candidate);
    if (refused) return refused;
    const unfundable = {
      txid: candidate.txid, vout: candidate.vout,
      finalFeeSats: null, vsize: null, absorbedSubDustSats: null,
    };
    if (candidate.value < targetSats) return unfundable;
    try {
      const fundingInput = prepareInscribeFundingInput({
        utxo: { txid: candidate.txid, vout: candidate.vout, value: candidate.value, status: { confirmed: true } },
        paymentPublicKey: params.paymentPublicKey,
        paymentAddress: params.paymentAddress,
        isSimulation: true,
        network: params.network,
      });
      const sim = simulateInscribeFees({
        feeRatePerVbyte: params.feeRatePerVbyte,
        body: params.body,
        contentType: params.contentType,
        envelopeFields: params.envelopeFields,
        minimalTagPush: params.minimalTagPush,
        fundingInput,
        senderChangeAddress: params.paymentAddress,
        recipientAddress: params.recipientAddress,
        ephemeralPubkeyXonly: new Uint8Array(32).fill(0x02),
        tip: params.tip,
        walletType: params.walletType,
        // Per-address floor, the same one the real build passes.
        changeDustLimitSats: changeDustFloor(params.paymentAddress),
        network: params.network,
      });
      return {
        txid: candidate.txid,
        vout: candidate.vout,
        finalFeeSats: sim.totalFeeSats,
        vsize: sim.combinedVsize,
        // The commit's own fold. The reveal has no equivalent: its fee is
        // reserved inside the commit output rather than funded by a coin whose
        // change could fall below dust.
        absorbedSubDustSats: sim.commitAbsorbedSubDustSats,
      };
    } catch {
      return unfundable;
    }
  });
}

/** The ports a plan reads: funding coins, their scan, and the positions of what sits on an action input. */
type InscribePlanPorts = { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort };

/**
 * The funding plan plus everything that leaves with a spent coin: what sits
 * on the action inputs and on the funding coin. On its sat the inscription
 * goes onto (the first, or the one at satOffset; none with a sat source) an
 * inscription makes it a reinscription.
 */
async function planInscribe(params: InscribeCoreParams, ports: InscribePlanPorts): Promise<InscribePlan> {
  const funded = await planInscribeFunding(params, ports);
  if (!funded.pick) return funded;
  // A refusal no confirmation lifts is kept on the plan rather than thrown,
  // so a preview still carries the priced coins for another pick.
  try {
    const fundingLeaving = await readFundingLanding(funded.pick, landingOffsetOf(params), 'inscribe', ports.catUtxoContent);
    return fundingLeaving ? { ...funded, leavings: [...funded.leavings, fundingLeaving] } : funded;
  } catch (err) {
    if (!(err instanceof InscribeInputError)) throw err;
    return { ...funded, fundingRefusal: err };
  }
}

/** The funding coin's sat the inscription goes onto; null when a sat source carries it. */
const landingOffsetOf = (params: InscribeCoreParams): number | null => (params.satSource ? null : params.satOffset ?? 0);

/** The consent context of an inscribe with these params: home, the tip, the spent coins. */
function inscribeContextOf(params: InscribeCoreParams) {
  return inscribeConsentContext({
    action: 'inscribe',
    network: params.network,
    paymentAddress: params.paymentAddress,
    ownAddresses: params.ownAddresses ?? [],
    spentCoinScripts: params.satSource ? [params.satSource.scriptPubKey] : [],
    tipAddress: params.tip && params.tip.value > 0 ? params.tip.address : null,
  });
}

/** The engine's build args for these params on `coin`. */
function inscribeArgsOn(params: InscribeCoreParams, coin: CoreFundingUtxo) {
  const { selectedFundingUtxo: _ignored, assetConsents: _consents, ownAddresses: _own, ...inscribeArgs } = params;
  return { ...inscribeArgs, paymentOutput: fundingOutputOf(coin) };
}

/**
 * The plan with its leavings checked against the confirmations on the
 * transactions the pick builds. A coin with something leaving and no funding
 * coin to build with stays refused: there is no destination to confirm yet.
 */
function consentedInscribe(params: InscribeCoreParams, plan: InscribePlan): InscribePlan {
  if (plan.fundingRefusal) throw plan.fundingRefusal;
  if (plan.leavings.length === 0 && !plan.chosenRareSat) return plan;
  if (!plan.pick) {
    if (plan.leavings.length > 0) throw plan.leavings[0].refusal;
    return plan;
  }
  const flow = inscribeFlowOf(createInscribeTransactionsOf(inscribeArgsOn(params, plan.pick)), params.network);
  const ctx = inscribeContextOf(params);
  const { requests, ...landing } = consentedLanding(plan.leavings, flow, ctx, plan.chosenRareSat, params.assetConsents);
  return { ...plan, assetConsentRequests: requests, ...landing };
}

function fundingOutputOf(pick: CoreFundingUtxo): InscribeAndBroadcastArgs['paymentOutput'] {
  return { txid: pick.txid, vout: pick.vout, value: pick.value, status: { confirmed: true }, transactionHex: pick.transactionHex };
}

async function planInscribeFunding(params: InscribeCoreParams, ports: InscribePlanPorts): Promise<InscribePlan> {
  // The coin holding the chosen sat and the padding coin are spent whole:
  // read what else is on each, with positions, before anything is priced.
  // What no confirmation lifts refuses here.
  const { leavings, chosenRareSat } = await readActionInputs(ports.scan, ports.catUtxoContent, [
    ...(params.satSource ? [{ role: 'sat-source' as const, txid: params.satSource.txid, vout: params.satSource.vout, offset: params.satSource.offset }] : []),
    ...(params.paddingUtxo ? [{ role: 'padding' as const, txid: params.paddingUtxo.txid, vout: params.paddingUtxo.vout, offset: -1 }] : []),
  ]);
  const base = { leavings, chosenRareSat, assetConsentRequests: [], ...landingInfoFields([]) };
  const empty = recommendFunding<CoreFundingUtxo & AnnotatedFundingUtxo>([], 0);
  const { target, error: targetError } = inscribeFundingTarget(params);
  if (target == null) {
    return {
      ...base,
      status: 'insufficient', droppedSelection: null, recommendation: empty, pick: null, pickCause: null,
      fundingRequirementSats: null, fundingPreferredSats: null, fundingTargetError: targetError,
      candidateFees: [],
    };
  }
  const utxos = await readPayingCoins(ports.utxos, params, [params.satSource, params.paddingUtxo]);
  // `target` already reflects the WITH-CHANGE commit fee (simulated against a
  // large synthetic funding input). Adding the change address's dust floor gives
  // the change-headroom preferred target: a coin >= this keeps its commit change
  // above dust, so the realised commit fee-rate lands on the typed rate instead
  // of a sub-dust leftover being absorbed into the fee. selectFunding falls back
  // to a tight coin when none has headroom — never a false insufficient.
  const preferredTarget = target + changeDustFloor(params.paymentAddress);
  const scanned = await selectFunding(utxos, target, readingPickAhead(ports.scan, ports.catUtxoContent, params.selectedFundingUtxo), preferredTarget, params.fundingTopology, params.selectedFundingUtxo);
  // A coin with something that would need a checkbox or be refused is never
  // recommended while another covers. Asked on the real build,
  // without confirmations, and also beside an explicit pick, as for a mint.
  const recommendation = await recommendAvoidingConfirmation(
    scanned, target, preferredTarget, params.fundingTopology, ports.catUtxoContent,
    async (coin, port) => {
      try {
        const leaving = await readFundingLanding(coin, landingOffsetOf(params), 'inscribe', port);
        if (!leaving) return null;
        const flow = inscribeFlowOf(createInscribeTransactionsOf(inscribeArgsOn(params, coin)), params.network);
        const { landingCovered: covered, landingFates: fates } = consentedLanding([leaving], flow, inscribeContextOf(params), null, []);
        return { covered, fates };
      } catch (err) {
        return landingRefusalOf(err);
      }
    },
  );
  const candidateFees = inscribeCandidateFees(params, recommendation.candidates, target);
  const { pick, droppedSelection } = describeFundingPick(recommendation, target, params.selectedFundingUtxo);
  if (!pick) {
    return {
      ...base,
      status: unpickedFundingStatus(recommendation.status),
      droppedSelection,
      recommendation,
      pick: null, pickCause: null,
      fundingRequirementSats: target,
      fundingPreferredSats: preferredTarget,
      fundingTargetError: null,
      candidateFees,
    };
  }
  // Status and cause come from the pick's own content (`pickedFundingStatus`).
  // 'asset-notice' is enabled-with-warning; the blocking answers return above
  // with pick === null.
  return {
    ...base,
    ...pickedFundingStatus(pick),
    droppedSelection,
    recommendation,
    pick,
    fundingRequirementSats: target,
    fundingPreferredSats: preferredTarget,
    fundingTargetError: null,
    candidateFees,
  };
}

/**
 * Preview an inscribe: the funding requirement + content-checked selection, no
 * signing. `ready` = a safe funding coin covers the requirement.
 */
/* jscpd:ignore-end */

export async function simulateInscribe(
  params: InscribeCoreParams,
  ports: InscribePlanPorts,
): Promise<InscribeSimulation> {
  const { simulation, refusal } = await previewInscribe(params, ports);
  if (refusal) throw refusal;
  return simulation;
}

/**
 * `simulateInscribe` for a page: a refusal of what an inscribe moves (a
 * request to confirm, or a funding coin refused outright) comes back beside
 * the priced coins instead of being thrown, so the page keeps the
 * recommendation and the rows and can offer another coin. The simulation
 * then carries the refusal's requests and the information lines, and
 * resolves no coin.
 */
export async function previewInscribe(
  params: InscribeCoreParams,
  ports: InscribePlanPorts,
): Promise<{ simulation: InscribeSimulation; refusal: InscribeInputError | null }> {
  ports = { ...ports, catUtxoContent: readOncePerOutpoint(ports.catUtxoContent) };
  const planned = await planInscribe(params, ports);
  try {
    return { simulation: simulationOf(consentedInscribe(params, planned), params), refusal: null };
  } catch (err) {
    if (!(err instanceof InscribeInputError)) throw err;
    return {
      simulation: { ...simulationOf(planned, params), assetConsentRequests: consentRequestsOf(err), ...landingInfoOf(err), fundingUtxo: null, fundingCause: null },
      refusal: err,
    };
  }
}

function simulationOf(plan: InscribePlan, params: InscribeCoreParams): InscribeSimulation {
  return {
    assetConsentRequests: plan.assetConsentRequests,
    landingInfo: plan.landingInfo,
    landingInfoDetails: plan.landingInfoDetails,
    status: plan.status,
    droppedSelection: plan.droppedSelection,
    recommendation: plan.recommendation,
    fundingUtxo: plan.pick && plan.landingCovered ? { ...plan.pick, landingCovered: plan.landingCovered } : plan.pick,
    recommendedUsable: recommendedUsable(plan.recommendation),
    fundingCause: plan.pickCause,
    fundingRequirementSats: plan.fundingRequirementSats,
    insufficientFunds: insufficientFundsOf('inscribe', params.paymentAddress, { status: plan.status, requiredSats: plan.fundingRequirementSats, candidates: plan.recommendation.candidates }),
    fundingPreferredSats: plan.fundingPreferredSats,
    fundingTargetError: plan.fundingTargetError,
    candidateFees: plan.candidateFees,
  };
}

/**
 * Execute an inscribe end-to-end: safe-auto funding selection, then the
 * commit+reveal engine (build both, collect the wallet's signature, validate
 * the pair and send it as one package). Throws `FundingBlockedError`
 * (cause, recommended coin, named assets) when the recommendation is
 * `expert-required`, and a plain `Error` when nothing covers. Throws
 * `FundingSelectionChangedError`, before anything is signed, when
 * `selectedFundingUtxo` is set and that coin is gone or no longer covers.
 * Throws `AssetSpendNotPermittedError`, before anything is signed, when
 * `options.assetSpend` is `'refuse'` and the coin to spend is not clean.
 * `promptForSignedPsbt` is the watch-only signing bridge (Promise form;
 * adapted internally).
 */
export async function executeInscribe(
  params: InscribeCoreParams & Pick<InscribeAndBroadcastArgs, 'ordinalsAddress'>,
  ports: InscribePlanPorts & {
    /** Where the signed commit and reveal go, validated and sent together. */
    transport: InscribeBroadcastTransport;
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>;
  },
  options: ExecuteFundingOptions,
): Promise<InscribeAndBroadcastResult> {
  // One read per coin for this call: the pick and the checks see the same answer.
  ports = { ...ports, catUtxoContent: readOncePerOutpoint(ports.catUtxoContent) };
  const plan = await planInscribe(params, ports);
  assertPinnedFundingHeld(params.selectedFundingUtxo, plan);
  // 'asset-notice' executes: a coin will be spent and it carries assets, which
  // the money-path rule calls an enabled CTA with a notice. Requiring 'ready'
  // refused the separate-payment-address auto-pick.
  const proceeds = plan.status === 'ready' || plan.status === 'asset-notice';
  if (!proceeds || !plan.pick) {
    throw unfundedError(plan.status, plan.recommendation, 'Insufficient funds for inscribe at the current fee rate');
  }
  assertAssetSpendPermitted(options, plan.pick, plan.recommendation);
  // A refusal no confirmation lifts is not a leaving the engine checks:
  // it stops here, before anything is built for the wallet.
  if (plan.fundingRefusal) throw plan.fundingRefusal;
  // Which coin may be spent is settled above; what leaves with it is checked
  // against the confirmations by the engine, before anything is signed.
  const { selectedFundingUtxo: _ignored, assetConsents, ownAddresses, ...inscribeArgs } = params;
  const prompt = ports.promptForSignedPsbt;
  return firstValueFrom(
    inscribeAndBroadcast({
      ...inscribeArgs,
      paymentOutput: fundingOutputOf(plan.pick),
      actionInputs: { leavings: plan.leavings, assetConsents, ownAddresses },
      transport: ports.transport,
      promptForSignedPsbt: prompt ? (unsigned) => from(prompt(unsigned)) : undefined,
    }),
  );
}
