import { NoAnswerError } from './request-limit.js';
import { checkCoins, LAST_TRY_MS } from './slots.js';
import { FundingUtxo } from '../cat21-fee/coin-selection.helper.js';
import {
  AnnotatedFundingUtxo,
  ExpertRequiredCause,
  expertRequiredCause,
  FundingRecommendation,
  FundingRecommendationStatus,
  isRefusedForDetails,
  LandingCovered,
  LandingFates,
  LandingRefusal,
  recommendFunding,
  WalletAddressTopology,
} from '../cat21-fee/funding-safety.js';
import { coversEverything } from '../cat21-fee/funding-notice-view.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { carriesManyAssets, classificationAssets, classificationVerdict, ContentScanPort, namesAssets, UtxoAssetDetail, UtxoClassification } from './ports.js';

const outpoint = (u: { txid: string; vout: number }): string => `${u.txid}:${u.vout}`;

type CoinContent = Required<Pick<FundingPinContent, 'bucket'>> & Pick<FundingPinContent, 'assets'>;

/**
 * One coin's content as the funding policy reads it: the port's verdict as a
 * bucket (`clean` / `assets`, `failed` when the scan rejects) plus the detail
 * it named. The detail travels as the port reported it, so a caller can name
 * what was found; whether it names anything is `recommendFunding`'s call
 * (`namesAssets`), so an empty detail travels too and reads as unnamed there.
 */
export async function classifyFundingCoin(
  scan: ContentScanPort,
  outpointKey: string,
): Promise<CoinContent> {
  try {
    return contentOf(await scan.classify(outpointKey));
  } catch {
    return { bucket: 'failed' };
  }
}

function contentOf(classification: UtxoClassification): CoinContent {
  const assets = classificationAssets(classification);
  return {
    bucket: classificationVerdict(classification) === 'clean' ? 'clean' : 'assets',
    ...(assets ? { assets } : {}),
  };
}

/**
 * The wallet's coins minus every coin the action already spends as a
 * non-funding input: the cat being sent, the cat being bid on, a sat source, a
 * padding coin. On a wallet with one address for everything those coins sit in
 * the same list as the funding coins, and offering one of them as funding
 * builds a transaction that spends the same outpoint twice.
 */
export function withoutActionInputs<T extends FundingUtxo>(
  utxos: ReadonlyArray<T>,
  spentByAction: ReadonlyArray<{ txid: string; vout: number } | undefined>,
): T[] {
  const spent = new Set(spentByAction.flatMap((u) => (u ? [outpoint(u)] : [])));
  return utxos.filter((u) => !spent.has(outpoint(u)));
}

/**
 * Content-checked coin selection — the async, port-driven form of
 * `FundingRecommendationService`. Force-classifies every COVERING candidate via
 * the `ContentScanPort` (regardless of size, so the "never auto-spend a valuable
 * coin" guarantee holds even for large funding UTXOs), then applies the pure
 * `recommendFunding`:
 *
 * - a content-clean coin covers  -> `auto` (auto-selected, no picker)
 * - only asset coins cover, the port NAMED the assets (`namesAssets`), and
 *   the wallet keeps a SEPARATE payment address
 *                                -> `asset-notice` (proceed, but say what the
 *                                   coin carries)
 * - only named-asset coins cover, and the wallet uses ONE address for
 *   everything                   -> `expert-required` (block; surface the picker)
 * - the port answers `has-assets` without naming anything (the bare string,
 *   or an object whose detail is absent or names nothing)
 *                                -> that coin is an UNNAMED-asset coin; when no
 *                                   clean or named-asset coin covers,
 *                                   `expert-required` on every topology,
 *                                   cause `unnamed-assets`
 * - a covering coin's scan fails -> that coin is `failed`, never auto-spent;
 *                                   when no clean or asset coin covers,
 *                                   `expert-required` on every topology,
 *                                   cause `unknown-content`
 * - nothing covers               -> `insufficient`
 *
 * A coin refused for its details (`isRefusedForDetails`) is `failed` without a
 * scan: nothing on it matters while the coin itself is in doubt.
 *
 * Non-covering coins stay `unscanned` (never auto-picked anyway, so no wasted
 * scan). No RxJS — the wallet and bots consume it as plain async;
 * cat21.space wraps it in its reactive veneer.
 *
 * `preferredSats` (optional) is the WITH-CHANGE + dust headroom target, above
 * the no-change feasibility `targetSats`. When given, the auto-pick is biased
 * toward a clean coin that clears it, so the tx emits an above-dust change and
 * the realised fee-rate lands on the requested rate instead of absorbing a
 * sub-dust leftover into the fee (a dust-cliff over-pay). It only biases the
 * pick; `targetSats` stays the coverage gate, so a wallet of only tight coins
 * still selects one (bounded over-pay, never a false `insufficient`).
 */
export async function selectFunding<T extends FundingUtxo & Pick<AnnotatedFundingUtxo, 'landingRefusal'>>(
  utxos: ReadonlyArray<T>,
  targetSats: number,
  scan: ContentScanPort,
  preferredSats?: number,
  topology?: WalletAddressTopology,
): Promise<FundingRecommendation<T & AnnotatedFundingUtxo>> {
  if (!targetSats || targetSats <= 0 || utxos.length === 0) {
    return recommendFunding<T & AnnotatedFundingUtxo>([], targetSats > 0 ? targetSats : 0);
  }

  const bucketByOutpoint = new Map<string, UtxoScanBucket>();
  const assetsByOutpoint = new Map<string, UtxoAssetDetail>();
  const covering = utxos.filter((u) => u.value >= targetSats && !isRefusedForDetails(u));
  const answers = await checkCoins(covering, async (u) => contentOf(await scan.classify(outpoint(u))));
  covering.forEach((u, i) => {
    const answer = answers[i];
    const content: CoinContent = answer.status === 'fulfilled' ? answer.value : { bucket: 'failed' };
    bucketByOutpoint.set(outpoint(u), content.bucket);
    if (content.assets) {
      assetsByOutpoint.set(outpoint(u), content.assets);
    }
  });

  const annotated = utxos.map((u): T & AnnotatedFundingUtxo => {
    const detail = assetsByOutpoint.get(outpoint(u));
    return {
      ...u,
      bucket: isRefusedForDetails(u) ? 'failed' : bucketByOutpoint.get(outpoint(u)) ?? 'unscanned',
      ...(detail ? { assets: detail } : {}),
    };
  });
  return recommendFunding(annotated, targetSats, preferredSats, topology);
}

/**
 * Resolve the funding coin a flow will spend:
 *
 * - the user's EXPLICIT expert-mode pick when it still covers the target and
 *   carries nothing beyond what was shown when it was pinned, honoured even
 *   when it carries assets, because they chose it with those assets in view;
 * - otherwise the recommended coin when the flow may PROCEED, which is `auto`
 *   (a clean coin covers) and `asset-notice` (only a coin with NAMED assets
 *   covers, but the wallet keeps a separate payment address, so the UI informs
 *   rather than obstructs);
 * - otherwise null, which is what BLOCKS the flow: `expert-required` (a
 *   one-address wallet, or a recommended coin whose assets are unnamed or
 *   whose content is unknown because its scan failed; the user must override
 *   deliberately), `scanning`, `insufficient`.
 *
 * Returning the coin on `asset-notice` is the half of the policy that makes it
 * a notice and not a wall. The UI still owes the user the notice; this only
 * decides whether a coin is available to spend.
 */
/**
 * Why an explicit pick is not the coin that will be spent.
 *
 * `gone`: the outpoint left the candidate set. `below-requirement`: still
 * there, no longer covers at this rate. `contents-changed`: still there and
 * covering, but the scan now finds something on it that was not shown when it
 * was pinned (`pinContentHeld`). `scan-failed`: still there and covering, but
 * its scan failed or could not check all of it, and found nothing new; the
 * coin may be as it was, so checking again is the remedy. `not-scanned`: still
 * there, but its scan has no answer yet, so nothing is known about what it would spend. Different
 * remedies, so a reason rather than a
 * boolean.
 */
export interface DroppedSelection {
  txid: string;
  vout: number;
  reason: 'gone' | 'below-requirement' | 'contents-changed' | 'scan-failed' | 'not-scanned';
}

/**
 * What the person saw on a pinned coin when they chose it: its scan bucket and
 * the assets the scan named. Absent means they saw nothing on it, which is
 * read as `clean`.
 */
export type FundingPinContent = Partial<Pick<AnnotatedFundingUtxo, 'bucket' | 'assets'>>;

/** A pinned funding coin: its outpoint, plus what was shown on it when it was chosen. */
export type FundingPin = { txid: string; vout: number } & FundingPinContent;

const namedAssetKeys = (d: UtxoAssetDetail | undefined): string[] => d
  ? [
      ...d.inscriptionIds.map((id) => `inscription:${id}`),
      ...d.runeNames.map((name) => `rune:${name}`),
      ...d.catIds.map((id) => `cat:${id}`),
      ...(d.rareSat ? [`rare-sat:${d.rareSat.sat}`] : []),
      ...d.rareSats.map((r) => `rare-sat:${r.sat}`),
    ]
  : [];

/**
 * Whether a pinned coin still carries nothing beyond what was shown when it was
 * pinned. A coin now clean always passes. A coin that now carries assets passes
 * only when it was shown with assets and every asset the scan names now was
 * named then; an unnamed answer passes only against an unnamed one. A failed
 * or missing scan passes only against the same bucket. A pin with no content
 * was shown as clean. A coin whose scan has no answer yet never passes,
 * whatever was shown: a pick is spent only on a finished scan.
 */
export function pinContentHeld(pin: FundingPinContent, current: AnnotatedFundingUtxo): boolean {
  if (current.bucket === 'clean') return true;
  if (isPendingBucket(current.bucket)) return false;
  const shown = pin.bucket ?? 'clean';
  if (current.bucket !== 'assets') return shown === current.bucket;
  if (shown !== 'assets') return false;
  // A partly checked coin holds only against a pin that was shown as partly
  // checked and has gained nothing since.
  if (current.assets?.incomplete) {
    if (!pin.assets?.incomplete) return false;
    const shownKeys = new Set(namedAssetKeys(pin.assets));
    return namedAssetKeys(current.assets).every((k) => shownKeys.has(k));
  }
  if (!namesAssets(current.assets)) return !namesAssets(pin.assets);
  // More than the list shows now, and all of it shown then: something was added.
  if (current.assets?.moreRareSats && !pin.assets?.moreRareSats) return false;
  const seen = new Set(namedAssetKeys(pin.assets));
  return namedAssetKeys(current.assets).every((k) => seen.has(k));
}

/** Why a pinned coin whose content did not hold (`pinContentHeld`) is not spent. */
export function pinContentLost(pin: FundingPinContent, current: Pick<AnnotatedFundingUtxo, 'bucket' | 'assets'>): 'contents-changed' | 'scan-failed' | 'not-scanned' {
  if (isPendingBucket(current.bucket)) return 'not-scanned';
  if (current.bucket === 'failed') return 'scan-failed';
  if (!current.assets?.incomplete) return 'contents-changed';
  // A partial answer that names nothing beyond what was shown says only that the rest could not be checked.
  const seen = new Set(namedAssetKeys(pin.assets));
  return namedAssetKeys(current.assets).every((k) => seen.has(k)) ? 'scan-failed' : 'contents-changed';
}

/**
 * The pick, plus why an explicit selection was replaced.
 *
 * Rendering only the resolved coin is correct about the spend and silent about
 * the swap. A consumer comparing outpoints to detect it is re-deriving funding
 * policy, which the asset-safety rule forbids.
 */
export function describeFundingPick<T extends AnnotatedFundingUtxo>(
  recommendation: FundingRecommendation<T>,
  target: number,
  explicitSelection?: FundingPin | null,
): { pick: T | null; droppedSelection: DroppedSelection | null } {
  const stillPresent = explicitSelection
    ? recommendation.candidates.find(
        (c) => c.txid === explicitSelection.txid && c.vout === explicitSelection.vout,
      )
    : undefined;
  const covers = stillPresent !== undefined && stillPresent.value >= target;
  const contentHeld = covers && explicitSelection ? pinContentHeld(explicitSelection, stillPresent) : false;
  const refused = stillPresent !== undefined && isRefusedForDetails(stillPresent);
  if (stillPresent && covers && contentHeld && !refused) {
    return { pick: stillPresent, droppedSelection: null };
  }
  const mayProceed =
    recommendation.status === 'auto' || recommendation.status === 'asset-notice';
  const pick = mayProceed ? recommendation.recommended : null;
  const droppedSelection: DroppedSelection | null = explicitSelection
    ? {
        txid: explicitSelection.txid,
        vout: explicitSelection.vout,
        reason: !stillPresent ? 'gone'
          : !covers ? 'below-requirement'
          : pinContentLost(explicitSelection, stillPresent),
      }
    : null;
  return { pick, droppedSelection };
}

const isPendingBucket = (bucket: UtxoScanBucket): boolean => bucket === 'unscanned' || bucket === 'scanning';

/**
 * Every status an action's funding answer takes, the same for mint, inscribe,
 * transfer and create-bid. A consumer renders exactly these; nothing else
 * reaches it (`pickedFundingStatus`, `unpickedFundingStatus`).
 */
export const FUNDING_STATUSES = ['ready', 'asset-notice', 'expert-required', 'scanning', 'insufficient'] as const;

/** One of `FUNDING_STATUSES`. */
export type FundingStatus = (typeof FUNDING_STATUSES)[number];

/**
 * The status when no coin resolves: `insufficient` and `scanning` say so,
 * every other answer (a coin that needs an explicit pick) is
 * `expert-required`. Shared so a CTA disabled while a scan runs says that,
 * not that the person has to choose.
 */
export function unpickedFundingStatus(
  status: FundingRecommendationStatus,
): 'insufficient' | 'scanning' | 'expert-required' {
  return status === 'insufficient' || status === 'scanning' ? status : 'expert-required';
}

/**
 * The status of a resolved pick, and why it is not plain bitcoin.
 *
 * Read off the coin that will be spent, never off the recommendation's
 * topology-shaped status, so the same action answers the same way on every
 * wallet. A clean coin is `ready`. Any other coin reaches here either as the
 * recommendation's `asset-notice` pick (named assets) or as a deliberate pick,
 * and is `asset-notice`: enabled, with a notice. `pickCause` says what the
 * notice can truthfully say: `named-assets` (it names them),
 * `unnamed-assets` (assets the scan could not name) or `unknown-content` (the
 * scan failed). A surface and an agent read the same field.
 *
 * Throws on a coin whose scan has no answer yet: `describeFundingPick` never
 * resolves one, so reaching it means a caller built a pick another way.
 */
export function pickedFundingStatus(pick: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail }): {
  status: 'ready' | 'asset-notice';
  pickCause: ExpertRequiredCause | null;
} {
  if (pick.bucket === 'clean') return { status: 'ready', pickCause: null };
  const pickCause = expertRequiredCause({ recommended: pick });
  if (pickCause === null) {
    throw new Error(`pickedFundingStatus: a coin whose scan has no answer (${pick.bucket}) is never a pick`);
  }
  return { status: 'asset-notice', pickCause };
}

/** The pick alone, for a caller that does not render the drop. */
export function resolveFundingPick<T extends AnnotatedFundingUtxo>(
  recommendation: FundingRecommendation<T>,
  target: number,
  explicitSelection?: FundingPin | null,
): T | null {
  return describeFundingPick(recommendation, target, explicitSelection).pick;
}

/**
 * What the landing check answers for one coin on the real build: a refusal
 * (a checkbox, or refused outright), or what an information line names on its
 * landing sat (`covered`) when nothing needs a word beyond that. Without
 * `covered` the coin could not be read. `null`: the coin carries nothing the
 * check reads.
 */
export type LandingRead = (LandingRefusal & { fates?: LandingFates }) | { covered?: LandingCovered; fates: LandingFates } | null;

function refusalOfRead(r: LandingRead): LandingRefusal | null {
  if (r === null || !('code' in r)) return null;
  const { fates: _, ...refusal } = r;
  return refusal;
}

/**
 * The recommendation without a coin the person would have to confirm or that
 * would be refused outright. `readLanding` answers for one coin whether
 * spending it on this action needs a checkbox (unchecked content, an asset
 * leaving for someone else's address or the miner) or is refused (an asset
 * without a position, a cat under a new cat). Only the coin the
 * recommendation would pick is asked, and only when it is not clean; such a
 * coin is set aside and the pick made again from the remaining candidates,
 * already scanned and priced, until one needs nothing or none covers. A coin
 * that needs a confirmation is then spent only by a deliberate pick: with no
 * coin left that needs nothing, the original recommendation stands, and the
 * page shows its request. The candidate list stays whole for the picker.
 *
 * On a one-address wallet a coin with named assets is `expert-required`. It
 * becomes `asset-notice` when every asset on it stays on the landing sat and
 * stays the wallet's own (`stayEntirely`): nothing then leaves and nothing
 * else on the coin moves, so the information line is the whole story. A coin
 * with many assets keeps `expert-required` even then: only the person's
 * explicit pick spends it (`carriesManyAssets`).
 *
 * `readLanding` reads the coin through the port it is handed, which is
 * `catUtxoContent` with an eye on silence. The coins are read one after the
 * other, so a silent index is waited for once here too: after a read without
 * an answer, and after a scan that failed, the next one has `LAST_TRY_MS`, and
 * when that passes without an answer no further coin is read. The original
 * recommendation then stands, as when every coin needs a confirmation. An
 * answer, also a refusal, gives the next coin its full time again.
 */
export async function recommendAvoidingConfirmation<T extends AnnotatedFundingUtxo>(
  recommendation: FundingRecommendation<T>,
  targetSats: number,
  preferredSats: number | undefined,
  topology: WalletAddressTopology | undefined,
  catUtxoContent: CatUtxoContentPort,
  readLanding: (coin: T, port: CatUtxoContentPort) => Promise<LandingRead>,
): Promise<FundingRecommendation<T>> {
  const read = new Map<string, LandingRead>();
  const key = (c: { txid: string; vout: number }) => `${c.txid}:${c.vout}`;
  const index = watchingForSilence(catUtxoContent);
  let current = recommendation;
  while (current.recommended && current.recommended.bucket !== 'clean' && !isRefusedForDetails(current.recommended)) {
    const coin = current.recommended;
    if (coin.bucket === 'failed') index.expectSilence();
    const answer = await readLanding(coin, index.port);
    read.set(key(coin), answer);
    if (refusalOfRead(answer) === null) break;
    if (index.isSilent()) {
      current = recommendation;
      break;
    }
    current = recommendFunding(recommendation.candidates.filter((c) => !refusalOfRead(read.get(key(c)) ?? null)), targetSats, preferredSats, topology);
  }
  // Each coin read carries what was found; the others carry no claim.
  const annotate = (c: T): T => {
    if (!read.has(key(c))) return c;
    const answer = read.get(key(c)) ?? null;
    return { ...c, landingRefusal: refusalOfRead(answer), ...(answer?.fates ? { landingFates: answer.fates } : {}) };
  };
  const candidates = recommendation.candidates.map(annotate);
  const chosen = current.recommended && !isRefusedForDetails(current.recommended) ? current : recommendation;
  const recommended = chosen.recommended ? annotate(chosen.recommended) : null;
  const answer = recommended ? read.get(key(recommended)) : undefined;
  if (chosen.status === 'expert-required' && recommended && answer && stayEntirely(recommended, answer)) {
    return { ...chosen, status: 'asset-notice', recommended: { ...recommended, landingCovered: answer.covered }, candidates };
  }
  return { ...chosen, recommended, candidates };
}

/** Reads one coin after the other through `port` and notices when it stops answering. */
function watchingForSilence(port: CatUtxoContentPort) {
  let isLastTry = false;
  let silent = false;
  return {
    /** The next read has `LAST_TRY_MS`: the index gave no usable answer about this coin before. */
    expectSilence: () => { isLastTry = true; },
    /** Whether the last try passed without an answer. */
    isSilent: () => silent,
    port: {
      inspectCatUtxo: async (outpoint: string) => {
        const wasLastTry = isLastTry;
        const read = port.inspectCatUtxo(outpoint);
        try {
          const content = await (wasLastTry ? withinLastTry(read) : read);
          isLastTry = false;
          return content;
        } catch (err) {
          isLastTry = err instanceof NoAnswerError;
          silent = wasLastTry && isLastTry;
          throw err;
        }
      },
    },
  };
}

async function withinLastTry<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswerError(`no answer within ${LAST_TRY_MS} ms`)), LAST_TRY_MS);
  });
  try {
    return await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether everything on the coin is named by the landing information and
 * nothing needs a checkbox: a fully checked coin whose assets the scan names,
 * each on the landing sat and the wallet's own after the spend. Never true for
 * a coin with many assets: that one is not spent without an explicit pick.
 */
function stayEntirely(coin: AnnotatedFundingUtxo, answer: LandingRead): answer is { covered: LandingCovered; fates: LandingFates } {
  if (answer === null || 'code' in answer) return false;
  return coin.bucket === 'assets' && !carriesManyAssets(coin.assets) && coversEverything(coin.assets, answer.covered);
}

/** True unless the recommended coin is refused outright by the landing check: a page shows such a coin, never as the best fit. */
export function recommendedUsable(recommendation: FundingRecommendation<AnnotatedFundingUtxo>): boolean {
  return recommendation.recommended?.landingRefusal?.kind !== 'hard';
}

/**
 * A `CatUtxoContentPort` that reads each outpoint once per call of the
 * action, so setting coins aside never reads one twice. A failed read stays
 * failed (and is answered as unchecked by the reader), never retried as clean.
 */
export function readOncePerOutpoint(port: CatUtxoContentPort): CatUtxoContentPort {
  const reads = new Map<string, ReturnType<CatUtxoContentPort['inspectCatUtxo']>>();
  return {
    inspectCatUtxo: (outpoint) => {
      let read = reads.get(outpoint);
      if (!read) {
        read = port.inspectCatUtxo(outpoint);
        reads.set(outpoint, read);
      }
      return read;
    },
  };
}
