import { insufficientFundsOf, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { landingInfoFields, type LandingInfoFields, type ToldSentence } from './asset-names.js';
import { computePsbtVsize } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { resolveCatTxFee } from '../cat21-fee/resolve-cat-tx-fee.helper.js';
import { AnnotatedFundingUtxo, ExpertRequiredCause, FundingRecommendation, LandingCovered, recommendFunding, WalletAddressTopology } from '../cat21-fee/funding-safety.js';
import { FundingBlockedError } from '../cat21-fee/funding-blocked-error.js';
import { assertPinnedFundingHeld } from '../cat21-fee/funding-selection-changed-error.js';
import { assertAssetSpendPermitted, ExecuteFundingOptions } from '../cat21-fee/asset-spend-not-permitted-error.js';
import { CandidateFeeRow, resolveCandidateFees } from '../cat21-fee/candidate-fees.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import {
  BuildCat21MintResult,
  buildCat21MintPsbt,
  CAT21_MINT_CHANGE_DUST_LIMIT_SATS,
} from '../cat21-mint/cat21-mint.helper.js';
import { prepareMintInputForWallet } from '../cat21-mint/cat21-mint-input-adapter.js';
import {
  BroadcastOutcome,
  BroadcastPort,
  ContentScanPort,
  CoreFundingUtxo,
  SignPort,
  UtxosPort,
} from './ports.js';
import { describeFundingPick, DroppedSelection, FundingPinContent, pickedFundingStatus, readOncePerOutpoint, recommendAvoidingConfirmation, recommendedUsable, selectFunding, unpickedFundingStatus, type FundingStatus } from './select-funding.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { broadcastSigned, spendOfSignedTx } from './broadcast-spend.js';
import type { AssetConsent, AssetConsentRequest } from './asset-consent.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { assertInscribeConsented, consentRequestsOf, inscribeConsentContext, inscribeLandingCovered, inscribeLandingInfo, landingRefusalOf, readFundingLanding, singleTxFlowOf } from '../inscribe/inscribe-asset-consent.js';
import { InscribeInputError, isConsentRefusalCode } from '../inscribe/inscribe-errors.js';


/**
 * Everything the mint core needs, framework-agnostic. A mint CREATES a fresh
 * cat at 546 sats (`CAT21_POSTAGE_SATS`) at `recipientAddress`; the funding coin
 * (at `paymentAddress`) covers the postage + optional tip + miner fee.
 */
export interface MintCoreParams {
  walletType: KnownOrdinalWalletType;
  network: Network;
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  /** Where the fresh cat lands (typically the wallet's ordinals address). */
  recipientAddress: string;
  feeRatePerVbyte: number;
  /** Optional developer-tip output. */
  tip?: { address: string; valueSats: number };
  /**
   * Expert-mode explicit funding pick — spent even if it carries assets.
   * Omitted ⇒ the safe auto-recommendation is used.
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
  /**
   * Confirmations that the new cat goes onto a sat of the funding coin that
   * already carries a cat or an inscription (`AssetConsentRequest`, from a
   * refusal's `consentRequestsOf` or `MintSimulationResult.assetConsentRequests`).
   * Omitted means none: such a funding coin is refused.
   */
  assetConsents?: ReadonlyArray<AssetConsent>;
  /**
   * The wallet's other addresses (its ordinals address): a new cat and what
   * its sat already carries that go there are stated as staying yours.
   * Omitted means none, and that destination is named as the recipient.
   *
   * SECURITY: only from the wallet connection (its ordinals address), never
   * from a request, an intent or user input. Every address here makes a
   * destination the wallet's own, so what goes there is told as information
   * and needs no confirmation; a recipient taken from a request would send
   * an asset away unconfirmed. The operation gates refuse an intent that
   * carries it.
   */
  ownAddresses?: ReadonlyArray<string>;
}

/**
 * `asset-notice` is `ready` plus an obligation: a funding coin WAS selected and
 * the flow may proceed, but the coin carries assets, so the caller must show
 * the user what is on it BEFORE they can act. Kept distinct from `ready` so a
 * consumer renders the status instead of re-deriving the distinction from the
 * recommendation, which is how two surfaces drift apart.
 */
export type MintStatus = FundingStatus;

export interface MintSimulationResult {
  /**
   * The confirmed request when the new cat goes onto a sat of the funding
   * coin that carries an inscription and that sat leaves the wallet; empty
   * otherwise.
   */
  assetConsentRequests: AssetConsentRequest[];
  /**
   * The new cat lands on the sat of an inscription that stays the wallet's
   * own: one line, shown as information. Never a gate. Empty otherwise.
   */
  landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  landingInfoDetails: ToldSentence[];
  /** False when the recommended coin is refused outright by the landing check: never shown as the best fit (see `InscribeSimulation.recommendedUsable`). */
  recommendedUsable: boolean;
  status: MintStatus;
  /**
   * Set when an explicit pick was silently replaced: the coin the user chose
   * is gone, or no longer covers the action at this rate. `null` when the
   * resolved coin IS the chosen one, or when nothing was chosen.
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
  /** Of `feeSats`, what the mint pays over the rate (`CandidateFeeRow.absorbedSubDustSats`, same figure as its row); null with no coin picked. */
  absorbedSubDustSats: number | null;
  changeSats: number | null;
  /**
   * The two targets selection actually uses, exposed because a caller sizing a
   * coin has to know BOTH.
   *
   * `fundingRequirementSats` is the feasibility floor: a coin below it cannot
   * fund the spend at all. `fundingPreferredSats` is the change-headroom
   * target, the with-change fee plus a dust floor, and selection PREFERS a
   * candidate clearing it whenever any candidate does, falling back to the
   * feasibility set only when none does.
   *
   * A coin sized between the two is fundable in principle and, in a pool where
   * anything clears headroom, is never selected. Anyone choosing a coin size
   * from the requirement alone is working from half the rule.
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

interface MintPlan {
  status: MintStatus;
  droppedSelection: DroppedSelection | null;
  requirementSats: number;
  preferredSats: number;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  pick: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  /** Why the pick is not plain bitcoin (`pickedFundingStatus`); null when clean or there is no pick. */
  pickCause: ExpertRequiredCause | null;
  built: BuildCat21MintResult | null;
  vsize: number | null;
  buildFeeSats: number | null;
  absorbedSubDustSats: number | null;
  /** What each candidate coin would cost as the funding input. */
  candidateFees: CandidateFeeRow[];
}

/* jscpd:ignore-start -- per-operation funding-plan and PSBT-build flow, deliberately
   mirrored across mint/transfer/bid. Each has its own fee math (target, feeBudget)
   and plan return shape; a shared abstraction over this money-path fee/funding pipeline
   is what the typed-triple rule prevents, so the parallelism is marked, not extracted. */
function buildMint(
  params: MintCoreParams,
  funding: CoreFundingUtxo,
  feeSats: number,
  isSimulation: boolean,
): BuildCat21MintResult {
  const fundingInput = prepareMintInputForWallet(
    {
      txid: funding.txid,
      vout: funding.vout,
      value: funding.value,
      status: { confirmed: true },
      transactionHex: funding.transactionHex,
    },
    params.paymentPublicKey,
    params.paymentAddress,
    isSimulation,
    params.network,
  );
  return buildCat21MintPsbt({
    walletType: params.walletType,
    network: params.network,
    fundingInput,
    destinations: {
      recipientAddress: params.recipientAddress,
      senderChangeAddress: params.paymentAddress,
      tip: params.tip ? { address: params.tip.address, valueSats: params.tip.valueSats } : undefined,
    },
    feeSats,
    // Per-address floor, the same one the broadcast path passes.
    changeDustLimitSats: changeDustFloor(params.paymentAddress),
  });
}

async function planMint(
  params: MintCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<MintPlan> {
  const empty = recommendFunding<CoreFundingUtxo & AnnotatedFundingUtxo>([], 0);
  if (!params.feeRatePerVbyte || params.feeRatePerVbyte <= 0) {
    return {
      droppedSelection: null,
      status: 'insufficient', recommendation: empty,
      // Not measurable on this path: the targets come from a real build, and
      // there is either no fee rate or no coin to build against. 0 says
      // "unknown" honestly rather than implying a floor nobody computed.
      requirementSats: 0, preferredSats: 0,
      pick: null, pickCause: null, absorbedSubDustSats: null, built: null, vsize: null, buildFeeSats: null, candidateFees: [],
    };
  }
  const utxos = await ports.utxos.spendableUtxos(params.paymentAddress);
  const tipValue = params.tip?.valueSats ?? 0;
  const fixedOutputs = CAT21_POSTAGE_SATS + tipValue;
  const measureVsize = (built: { psbt: Uint8Array }) =>
    computePsbtVsize({ psbt: built.psbt, network: toScureNetwork(params.network) });

  // Guess-free coverage target: cat postage + tip + the NO-CHANGE miner fee,
  // measured from a real build (no vB estimate). The no-change form is the
  // cheapest a mint can be, so any coin >= this target can mint and any coin
  // below it cannot — the exact feasibility threshold.
  // Measured on a stand-in coin: the size depends on the address types,
  // not on the coin, so the requirement is known for an empty wallet too.
  const measuringCoin: CoreFundingUtxo = { txid: '0'.repeat(64), vout: 0, value: fixedOutputs + 100_000_000 };
  const noChangeVsize = measureVsize(buildMint(params, measuringCoin, measuringCoin.value - fixedOutputs, true));
  const target = fixedOutputs + feeSatsAtRate(noChangeVsize, params.feeRatePerVbyte);
  // Preferred (change-headroom) target: cat postage + tip + the WITH-CHANGE
  // miner fee + a dust floor. A coin >= this leaves an above-dust change at the
  // requested rate, so the realised fee-rate lands on the typed rate instead of
  // a sub-dust leftover being absorbed into the fee (a 7-13% over-pay in the
  // dust-cliff band). selectFunding biases the auto-pick toward such a coin and
  // falls back to a feasibility-only (tight) coin when none exists — bounded
  // over-pay, never a false insufficient.
  //
  // The dust floor is the PAYMENT ADDRESS's own, matching what the builder
  // applies (`getMinimumUtxoSize(paymentAddress)`) and what inscribe and
  // transfer use. A flat 546 here would ask a native-segwit wallet to clear a
  // bar ~250 sats above the change its own builder would actually emit, so the
  // target and the builder would disagree about when a change output fits.
  const withChangeVsize = measureVsize(buildMint(params, measuringCoin, 0, true));
  const preferredTarget =
    fixedOutputs +
    feeSatsAtRate(withChangeVsize, params.feeRatePerVbyte) +
    changeDustFloor(params.paymentAddress);

  const scanned = await selectFunding(utxos, target, ports.scan, preferredTarget, params.fundingTopology);
  // A coin whose first sat would need a checkbox or be refused is never
  // recommended while another covers: it is set aside and the pick made
  // again. Asked on the real mint build, without confirmations, and also when
  // the person picked a coin: the recommendation says the same beside a pick.
  const recommendation = await recommendAvoidingConfirmation(
    scanned, target, preferredTarget, params.fundingTopology,
    async (coin) => {
      try {
        // The build this coin would really be spent with, change included:
        // where each asset on it goes depends on it.
        const resolved = resolveCatTxFee({
          simulate: (feeSats) => {
            const built = buildMint(params, coin, feeSats, true);
            return { built, vsize: measureVsize(built), finalFeeSats: built.finalFeeSats };
          },
          feeRatePerVbyte: params.feeRatePerVbyte,
          feeBudgetSats: coin.value - fixedOutputs,
        });
        // No fee resolves for a coin the selection says covers: nothing was
        // checked on it, so it is refused rather than let through. Every
        // candidate pays from the same payment address, so its no-change
        // build has the size the target was measured with and this does not
        // occur; it is closed here all the same.
        if (!resolved) return { code: 'preview-failed', userMessage: previewFailure('no fee resolves for this funding coin').userMessage, userMessageCounts: [], kind: 'hard' };
        return { covered: (await consentedMint({ ...params, assetConsents: [] }, coin, resolved.built.psbt, ports.catUtxoContent)).landingCovered };
      } catch (err) {
        return landingRefusalOf(err);
      }
    },
  );
  // Per-coin cost for the picker, on every status: the surface that renders a
  // choice needs the fee for each row, not only for the row we would have
  // picked. Same two-pass resolution the chosen coin goes through.
  const candidateFees = resolveCandidateFees(recommendation.candidates, {
    simulate: (candidate, feeSats) => {
      const built = buildMint(params, candidate, feeSats, true);
      return { vsize: measureVsize(built), finalFeeSats: built.finalFeeSats };
    },
    feeBudgetFor: (candidate) => candidate.value - fixedOutputs,
    feeRatePerVbyte: params.feeRatePerVbyte,
  });
  const { pick, droppedSelection } = describeFundingPick(recommendation, target, params.selectedFundingUtxo);
  if (!pick) {
    return {
      droppedSelection,
      status: unpickedFundingStatus(recommendation.status),
      recommendation,
      requirementSats: target,
      preferredSats: preferredTarget,
      pick: null, pickCause: null, absorbedSubDustSats: null,
      built: null,
      vsize: null,
      buildFeeSats: null,
      candidateFees,
    };
  }
  // Guess-free per-coin fee: measures the with-change form, falls back to the
  // no-change (absorb-all) form when it doesn't fit — so a coin that genuinely
  // fits is never falsely rejected.
  const resolved = resolveCatTxFee({
    simulate: (feeSats) => {
      const built = buildMint(params, pick, feeSats, true);
      return { built, vsize: measureVsize(built), finalFeeSats: built.finalFeeSats };
    },
    feeRatePerVbyte: params.feeRatePerVbyte,
    feeBudgetSats: pick.value - fixedOutputs,
  });
  if (!resolved) {
    // Past measurement, so the targets are known and worth reporting: a caller
    // seeing `insufficient` here can compare them against the coin it offered.
    return {
      droppedSelection,
      status: 'insufficient', recommendation,
      requirementSats: target, preferredSats: preferredTarget,
      pick: null, pickCause: null, absorbedSubDustSats: null, built: null, vsize: null, buildFeeSats: null, candidateFees,
    };
  }
  // Status and cause come from the pick's own content (`pickedFundingStatus`).
  // 'asset-notice' is enabled-with-warning; the blocking answers return above
  // with pick === null.
  return {
    ...pickedFundingStatus(pick),
    droppedSelection,
    recommendation,
    requirementSats: target,
    preferredSats: preferredTarget,
    pick,
    built: resolved.built,
    vsize: resolved.vsize,
    buildFeeSats: resolved.finalFeeSats,
    absorbedSubDustSats: resolved.absorbedSubDustSats,
    candidateFees,
  };
}

/**
 * Preview a mint: content-checked funding selection + two-pass fee, no signing.
 * `ready` = a safe funding coin covers postage + tip + fee; `expert-required` =
 * only asset coins cover; `insufficient` = nothing covers.
 */
export async function simulateMint(
  params: MintCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<MintSimulationResult> {
  const { simulation, refusal } = await previewMint(params, ports);
  if (refusal) throw refusal;
  return simulation;
}

/**
 * `simulateMint` for a page: a refusal of the funding coin's first sat
 * (`funding-sat-unconfirmed`, with or without a request to confirm) comes
 * back beside the priced coins instead of being thrown, so the page keeps
 * the recommendation and the rows and can offer another coin. The
 * simulation then carries the refusal's requests and resolves no coin
 * (`fundingUtxo` null).
 */
export async function previewMint(
  params: MintCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort },
): Promise<{ simulation: MintSimulationResult; refusal: InscribeInputError | null }> {
  ports = { ...ports, catUtxoContent: readOncePerOutpoint(ports.catUtxoContent) };
  const plan = await planMint(params, ports);
  let consented: LandingInfoFields & { requests: AssetConsentRequest[]; landingCovered?: LandingCovered };
  let refusal: InscribeInputError | null = null;
  try {
    consented = await consentedMint(params, plan.pick, plan.built?.psbt ?? null, ports.catUtxoContent);
  } catch (err) {
    if (!(err instanceof InscribeInputError) || !isConsentRefusalCode(err.code)) throw err;
    refusal = err;
    consented = { requests: consentRequestsOf(err), ...landingInfoFields([]) };
  }
  const simulation: MintSimulationResult = {
    assetConsentRequests: consented.requests,
    landingInfo: consented.landingInfo,
    landingInfoDetails: consented.landingInfoDetails,
    recommendedUsable: recommendedUsable(plan.recommendation),
    status: plan.status,
    droppedSelection: plan.droppedSelection,
    recommendation: plan.recommendation,
    fundingUtxo: plan.pick && consented.landingCovered ? { ...plan.pick, landingCovered: consented.landingCovered } : plan.pick,
    fundingCause: plan.pickCause,
    vsize: plan.vsize,
    feeSats: plan.built ? plan.built.finalFeeSats : null,
    absorbedSubDustSats: plan.absorbedSubDustSats,
    changeSats: plan.built ? plan.built.changeSats : null,
    fundingRequirementSats: plan.requirementSats,
    insufficientFunds: insufficientFundsOf('mint', params.paymentAddress, { status: plan.status, requiredSats: plan.requirementSats, candidates: plan.recommendation.candidates }),
    fundingPreferredSats: plan.preferredSats,
    candidateFees: plan.candidateFees,
  };
  return { simulation: refusal ? { ...simulation, fundingUtxo: null, fundingCause: null } : simulation, refusal };
}

/**
 * Execute a mint end-to-end: select → fee → build → sign → broadcast. Creates a
 * fresh 546-sat cat at `recipientAddress`, funded by the safe-auto-selected coin
 * (or the explicit expert pick). Throws `FundingBlockedError` (cause,
 * recommended coin, named assets) when the recommendation is
 * `expert-required`, and a plain `Error` when nothing covers. Throws
 * `FundingSelectionChangedError`, before anything is signed, when
 * `selectedFundingUtxo` is set and that coin is gone or no longer covers.
 * Throws `AssetSpendNotPermittedError`, before anything is signed, when
 * `options.assetSpend` is `'refuse'` and the coin to spend is not clean.
 */
/* jscpd:ignore-end */

export async function executeMint(
  params: MintCoreParams,
  ports: { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort; sign: SignPort; broadcast: BroadcastPort },
  options: ExecuteFundingOptions,
): Promise<BroadcastOutcome & { feeSats: number }> {
  // One read per coin for this call: the pick and the check before signing
  // see the same answer.
  ports = { ...ports, catUtxoContent: readOncePerOutpoint(ports.catUtxoContent) };
  const plan = await planMint(params, ports);
  assertPinnedFundingHeld(params.selectedFundingUtxo, plan);
  // 'asset-notice' executes: a coin will be spent and it carries assets, which
  // the money-path rule calls an enabled CTA with a notice. Requiring 'ready'
  // refused the separate-payment-address auto-pick.
  const proceeds = plan.status === 'ready' || plan.status === 'asset-notice';
  if (!proceeds || !plan.pick || plan.buildFeeSats == null) {
    if (plan.status === 'expert-required') {
      throw new FundingBlockedError(plan.recommendation);
    }
    throw new Error(
      plan.status === 'scanning'
        ? 'Still checking what the funding coins hold. Try again in a moment.'
        : 'Insufficient funds for mint at the current fee rate',
    );
  }
  assertAssetSpendPermitted(options, plan.pick, plan.recommendation);
  const built = buildMint(params, plan.pick, plan.buildFeeSats, false);
  await consentedMint(params, plan.pick, built.psbt, ports.catUtxoContent);
  const signed = await ports.sign.sign(built.psbt, 'all');
  const outcome = await broadcastSigned(ports.broadcast, signed.hex, () =>
    spendOfSignedTx(built.psbt, signed.hex, params.paymentAddress, params.network));
  // Realised miner fee (incl. absorbed sub-dust change) so consumers can record
  // the spend / display the fee without re-simulating.
  return { ...outcome, feeSats: built.finalFeeSats };
}

/**
 * The new cat goes onto the funding coin's first sat (output 0 takes the
 * funding coin's leading sats). What already sits there (`readFundingLanding`)
 * is told as information when that sat stays the wallet's own, and needs a
 * confirmation when it leaves, checked on `psbt`; without a built
 * transaction there is no destination yet, so such a coin stays refused.
 * Returns the confirmed requests and the information lines.
 */
export async function consentedMint(
  params: Pick<MintCoreParams, 'network' | 'paymentAddress' | 'tip' | 'assetConsents' | 'ownAddresses'>,
  pick: { txid: string; vout: number; bucket?: string } | null,
  psbt: Uint8Array | null,
  port: CatUtxoContentPort,
): Promise<LandingInfoFields & { requests: AssetConsentRequest[]; landingCovered: LandingCovered }> {
  const none = { requests: [], ...landingInfoFields([]), landingCovered: { inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] } };
  if (!pick) return none;
  const leaving = await readFundingLanding(pick, 0, 'mint', port);
  if (!leaving) return none;
  if (!psbt) throw leaving.refusal;
  const flow = singleTxFlowOf(psbt, params.network);
  const ctx = inscribeConsentContext({
    action: 'mint',
    network: params.network,
    paymentAddress: params.paymentAddress,
    ownAddresses: params.ownAddresses ?? [],
    spentCoinScripts: [],
    tipAddress: params.tip && params.tip.valueSats > 0 ? params.tip.address : null,
  });
  return {
    requests: assertInscribeConsented([leaving], flow, ctx, params.assetConsents),
    ...landingInfoFields(inscribeLandingInfo([leaving], flow, ctx, null)),
    landingCovered: inscribeLandingCovered([leaving], flow, ctx),
  };
}
