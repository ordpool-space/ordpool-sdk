/**
 * The words of the funding notice box for the coin the action will spend, so
 * no surface builds them (HQ FORM-CONCEPT.md, "The notice box"). The box never
 * claims assets it cannot name: a coin whose scan failed, or whose assets the
 * scan could not name, gets a heading that says exactly that.
 */

import { namesAssets, UtxoAssetDetail } from '../cat21-core/ports.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { CoinCardContentLine, CoinCardOptions, coinAssetLines, INCOMPLETE_LINE, UNCHECKED_LINE, UNNAMED_LINE } from './coin-card.js';
import { AssetIds, FundingRecommendationStatus, LandingCovered, LandingFates, WalletAddressTopology } from './funding-safety.js';
import type { FundingStatus } from '../cat21-core/select-funding.js';

/** Every string of the notice box. */
export interface FundingNoticeView {
  heading:
    | 'Choose a coin for this payment'
    | 'This payment uses a coin that carries assets'
    | 'This payment uses a coin whose contents could not be checked'
    | 'This payment uses a coin with assets that could not be named';
  /** One line per named asset, as on the coin card. With nothing named: empty for the coin being spent, whose heading says so; the card's line for a coin still to be chosen. */
  assetLines: CoinCardContentLine[];
  /** Where whatever is on the coin goes. One sentence, never per asset. */
  sentence: string;
  /** The muted line about the wallet's address layout, when the caller passed the topology. */
  layoutLine?: 'Your wallet pays from a separate payment address.' | 'Your wallet keeps bitcoin and assets at one address.';
}

/** The coin the notice is about: the resolved funding coin, with its scan answer. */
export interface FundingNoticePick {
  bucket: UtxoScanBucket;
  assets?: UtxoAssetDetail;
  /** What its landing sat carries that stays the wallet's own; the notice about the coin being spent leaves it out (the SDK sets it on the resolved coin). */
  landingCovered?: LandingCovered;
  /** Where each asset would go (`AnnotatedFundingUtxo.landingFates`); read while a coin still has to be chosen. */
  landingFates?: LandingFates;
}

/** `assets` without what `covered` names: those stay the wallet's own and are told as information. */
/**
 * Whether the information lines and statements name everything on the coin:
 * a fully checked coin with named assets, nothing left beyond `covered`.
 * Then the coin needs no notice, and on a one-address wallet it is not
 * blocked (`recommendAvoidingConfirmation`).
 */
export function coversEverything(assets: UtxoAssetDetail | undefined, covered: LandingCovered | undefined): boolean {
  if (!assets || !covered || !namesAssets(assets)) return false;
  const rest = withoutCovered(assets, covered);
  return !namesAssets(rest) && !rest.incomplete;
}

/** The coin's assets without those an information line or a statement already names (`LandingCovered`). */
function withoutCovered(assets: UtxoAssetDetail, covered: LandingCovered | undefined): UtxoAssetDetail {
  if (!covered) return assets;
  const inscriptions = new Set(covered.inscriptionIds);
  const cats = new Set(covered.catIds);
  const rare = new Set(covered.rareSats);
  const runes = new Set(covered.runeNames);
  return {
    ...assets,
    inscriptionIds: assets.inscriptionIds.filter((id) => !inscriptions.has(id)),
    catIds: assets.catIds.filter((id) => !cats.has(id)),
    cats: assets.cats.filter((c) => !cats.has(c.catId)),
    rareSats: assets.rareSats.filter((r) => !rare.has(r.sat)),
    runeNames: assets.runeNames.filter((n) => !runes.has(n)),
    // The card falls back to the headline rare sat when the list is empty.
    rareSat: assets.rareSat && rare.has(assets.rareSat.sat) ? null : assets.rareSat,
  };
}

export interface FundingNoticeOptions extends Pick<CoinCardOptions, 'runeEtchingTxid' | 'linkFor'> {
  /**
   * The funding status the page shows the coin in. On `expert-required` no
   * coin is chosen yet and the notice is about the one pointed at, so the
   * heading asks for a choice; otherwise the coin is the one being spent.
   */
  status: FundingStatus | FundingRecommendationStatus;
  /** The wallet's layout. Omitted: no `layoutLine`. */
  topology?: WalletAddressTopology;
}

const NAMED_SENTENCE =
  'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';
/**
 * For a coin whose every asset the SDK followed through the build
 * (`landingCovered`, a mint or an inscribe): what goes elsewhere is named in
 * an information line or a statement, so what the notice still names comes
 * back to the wallet.
 */
const HOME_SENTENCE = 'They leave the coin and come back to you, so they stay yours.';
/** For a coin still to be chosen that was followed through the build: what happens to its assets when it is picked. */
const STAY_IF_PICKED = 'They stay yours when you pay with this coin.';
const LEAVE_IF_PICKED =
  'When you pay with this coin, they leave your wallet and go to whoever this transaction pays or to the miners. You are asked to confirm that after you pick it.';
const SOME_LEAVE_IF_PICKED =
  'When you pay with this coin, some of them leave your wallet and go to whoever this transaction pays or to the miners. The others stay yours. You are asked to confirm the ones that leave after you pick it.';
const UNKNOWN_SENTENCE =
  'Whatever it carries leaves the coin and goes to whoever this transaction pays, back to you as change, or to the miners.';

/** What happens to the assets of a coin when it is picked; null unless every one of them was followed. */
function sentenceIfPicked(assets: UtxoAssetDetail, fates: LandingFates | undefined): string | null {
  if (!fates || assets.moreRareSats) return null;
  const rareSats = [...assets.rareSats, ...(assets.rareSat ? [assets.rareSat] : [])].map((r) => String(r.sat));
  const named: AssetIds = { inscriptionIds: assets.inscriptionIds, catIds: assets.catIds, rareSats, runeNames: assets.runeNames };
  const kinds = Object.keys(named) as Array<keyof AssetIds>;
  const within = (kind: keyof AssetIds, ids: string[]) => { const set = new Set(ids); return named[kind].filter((id) => set.has(id)).length; };
  const total = kinds.reduce((n, kind) => n + named[kind].length, 0);
  const stay = kinds.reduce((n, kind) => n + within(kind, fates.stays[kind]), 0);
  const leave = kinds.reduce((n, kind) => n + within(kind, fates.leaves[kind]), 0);
  if (stay + leave !== total) return null;
  if (leave === 0) return STAY_IF_PICKED;
  return stay === 0 ? LEAVE_IF_PICKED : SOME_LEAVE_IF_PICKED;
}

/**
 * The notice for `pick`, or null when the coin is plain bitcoin and there is
 * nothing to say. Never null on `expert-required` for a coin that is not clean. A coin whose content is not known (scan failed, not yet
 * scanned, still scanning) is described as unchecked, never as clean.
 */
export function fundingNoticeView(
  pick: FundingNoticePick | null,
  options: FundingNoticeOptions,
): FundingNoticeView | null {
  if (!pick || pick.bucket === 'clean') return null;
  const choosing = options.status === 'expert-required';
  // While a coin still has to be chosen the button is locked, and the notice
  // is what says why: it names everything on the coin.
  const covered = choosing ? undefined : pick.landingCovered;
  // What the landing sat carries and keeps is information, not a notice; a
  // coin with nothing else named needs no notice at all.
  if (coversEverything(pick.assets, covered)) return null;
  if (pick.assets && covered && namesAssets(pick.assets)) {
    pick = { ...pick, assets: withoutCovered(pick.assets, covered) };
  }

  let view: FundingNoticeView;
  if (pick.bucket === 'assets' && pick.assets?.incomplete) {
    view = {
      heading: 'This payment uses a coin whose contents could not be checked',
      assetLines: [...coinAssetLines(pick.assets, options), INCOMPLETE_LINE],
      sentence: UNKNOWN_SENTENCE,
    };
  } else if (pick.bucket === 'assets' && pick.assets && namesAssets(pick.assets)) {
    view = {
      heading: 'This payment uses a coin that carries assets',
      assetLines: coinAssetLines(pick.assets, options),
      // Rare sats beyond the list were not followed through the build.
      sentence: (choosing ? sentenceIfPicked(pick.assets, pick.landingFates) : null) ?? (covered && !pick.assets.moreRareSats ? HOME_SENTENCE : NAMED_SENTENCE),
    };
  } else if (pick.bucket === 'assets') {
    view = {
      heading: 'This payment uses a coin with assets that could not be named',
      assetLines: pick.assets ? coinAssetLines(pick.assets, options) : [],
      sentence: UNKNOWN_SENTENCE,
    };
  } else {
    view = {
      heading: 'This payment uses a coin whose contents could not be checked',
      assetLines: [],
      sentence: UNKNOWN_SENTENCE,
    };
  }

  if (choosing) {
    // This heading does not say what is unknown about the coin, so a line does.
    view.heading = 'Choose a coin for this payment';
    if (view.assetLines.length === 0) view.assetLines = [pick.bucket === 'assets' ? UNNAMED_LINE : UNCHECKED_LINE];
  }

  if (options.topology === 'separate-payment-address') {
    view.layoutLine = 'Your wallet pays from a separate payment address.';
  } else if (options.topology === 'one-address-for-everything') {
    view.layoutLine = 'Your wallet keeps bitcoin and assets at one address.';
  }
  return view;
}

/** The words for one coin a payment keeps out (a plain send names the coins it will not spend). */
export interface KeptOutCoinView {
  heading:
    | 'Kept out of this payment: it carries assets'
    | 'Kept out of this payment: it carries assets that could not be named'
    | 'Kept out of this payment: its contents could not be fully checked'
    | 'Kept out of this payment: its contents could not be checked';
  /** One line per named asset, as on the coin card; plus the unchecked-rest line for a partial scan. */
  assetLines: CoinCardContentLine[];
}

/**
 * Why a coin is kept out of a payment, or null for a clean coin, which is
 * never kept out for its content. The same facts the notice and the coin
 * card name, worded for a coin that will not be spent.
 */
export function keptOutCoinView(
  coin: FundingNoticePick,
  options: Pick<CoinCardOptions, 'runeEtchingTxid' | 'linkFor'> = {},
): KeptOutCoinView | null {
  if (coin.bucket === 'clean') return null;
  if (coin.bucket === 'assets' && coin.assets?.incomplete) {
    return { heading: 'Kept out of this payment: its contents could not be fully checked', assetLines: [...coinAssetLines(coin.assets, options), INCOMPLETE_LINE] };
  }
  if (coin.bucket === 'assets' && coin.assets && namesAssets(coin.assets)) {
    return { heading: 'Kept out of this payment: it carries assets', assetLines: coinAssetLines(coin.assets, options) };
  }
  if (coin.bucket === 'assets') {
    return { heading: 'Kept out of this payment: it carries assets that could not be named', assetLines: [] };
  }
  return { heading: 'Kept out of this payment: its contents could not be checked', assetLines: [] };
}
