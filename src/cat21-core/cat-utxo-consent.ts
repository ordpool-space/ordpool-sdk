/**
 * The confirmation side of a cat coin read (`readCatUtxoForTransfer`,
 * `readCatUtxoForAccept`): the request for what leaves with the coin in a
 * built transaction, and the check against the confirmations given. Kept
 * apart from `cat-utxo-content.ts`, whose subpath loads with no package at
 * all; the token needs a hash.
 */
import type { Network } from '../network.js';
import {
  assetConsentRequest, consentGiven, consentItem, consentStaleOf, destinationOf, leavingDestinationsOfInput, needsConsent, runeDestinationVout, satDestinationVout, satRangesOfInput,
  type AssetConsent, type AssetConsentAction, type AssetConsentItem, type AssetConsentRequest, type AssetConsentRole, type FlowTx,
} from './asset-consent.js';
import {
  CatUtxoRefusedError, satpointOffset,
  type CatUtxoContent, type CatUtxoLeaving, type CatUtxoRead,
} from './cat-utxo-content.js';
import { countAssets, formatTold, joinAssetNames, mentionsOf, tell, type ToldSentence } from './asset-names.js';
import { capitalised } from '../format/capitalised.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { namedAssetOf, namedRareSatOf, namedRuneOf, rareSatGroups } from './named-asset.js';
import { isUnanswered } from './unanswered-read.js';

/** How to build the request for a cat coin spent as input `inputIndex` of `tx`. */
export interface CatUtxoConsentContext {
  network: Network;
  action: AssetConsentAction;
  role: AssetConsentRole;
  outpoint: string;
  tx: FlowTx;
  inputIndex: number;
  counterparty: 'recipient' | 'buyer';
  /** Output scripts (hex) of the wallet's own addresses: what goes there does not leave. */
  ownScripts: ReadonlySet<string>;
}

/**
 * The request for what leaves with the coin in the built transaction, or
 * null when nothing leaves (all of it returns to the wallet's own scripts).
 * 'underivable' when runes leave, or may, and the transaction gives them no derived
 * destination (a runestone, or only OP_RETURN outputs): no confirmation
 * covers that.
 */
export function catUtxoConsentRequest(leaving: CatUtxoLeaving, content: CatUtxoContent, ctx: CatUtxoConsentContext): AssetConsentRequest | null | 'underivable' {
  const unchecked = leaving.unchecked ? uncheckedOf(leaving, content, ctx) : null;
  if (unchecked === 'underivable') return 'underivable';
  if (unchecked) {
    const input = { network: ctx.network, action: ctx.action, role: ctx.role, outpoint: ctx.outpoint, reason: leaving.refusal.reason, items: [], unchecked, moreRareSats: null, reinscription: null };
    return needsConsent(input) ? assetConsentRequest(input) : null;
  }
  const items: AssetConsentItem[] = [];
  for (const asset of leaving.assets) {
    const vout = satDestinationVout(ctx.tx, ctx.inputIndex, BigInt(satpointOffset(asset.satpoint)));
    const destination = destinationOf(ctx.tx, vout, ctx.counterparty, ctx.ownScripts);
    if (destination !== 'home') items.push(consentItem(namedAssetOf(asset), destination));
  }
  if (leaving.runes) {
    const vout = runeDestinationVout(ctx.tx);
    if (vout === null) return 'underivable';
    const destination = destinationOf(ctx.tx, vout, ctx.counterparty, ctx.ownScripts);
    if (destination !== 'home') {
      for (const name of content.runeNames) items.push(consentItem(namedRuneOf(name, content.runeBalances), destination));
    }
  }
  // With more on the coin than is listed, one statement speaks for all of them.
  const rareSats = leaving.rareSats ? rareSatGroups(content.rareSats) : [];
  const moreRareSatsTo = leaving.rareSats && content.moreRareSats ? leavingDestinationsOfInput(ctx.tx, ctx.inputIndex, ctx.counterparty, ctx.ownScripts) : [];
  if (!content.moreRareSats) {
    for (const sat of rareSats) {
      const destination = destinationOf(ctx.tx, satDestinationVout(ctx.tx, ctx.inputIndex, BigInt(sat[0].offset)), ctx.counterparty, ctx.ownScripts);
      if (destination !== 'home') items.push(consentItem(namedRareSatOf(sat), destination));
    }
  }
  const input = { network: ctx.network, action: ctx.action, role: ctx.role, outpoint: ctx.outpoint, reason: leaving.refusal.reason, items, unchecked: null,
    moreRareSats: moreRareSatsTo.length > 0 ? { items: rareSats.map(namedRareSatOf), destinations: moreRareSatsTo } : null, reinscription: null };
  return needsConsent(input) ? assetConsentRequest(input) : null;
}

/**
 * A coin that could not be checked to the end: everything read on it, so the
 * sentence names it and the token binds it, and every destination its sats go
 * to. 'underivable' when the coin carries runes, or may as far as ord has
 * said, and the transaction gives them no derived destination.
 */
function uncheckedOf(leaving: CatUtxoLeaving, content: CatUtxoContent, ctx: CatUtxoConsentContext): NonNullable<AssetConsentRequest['unchecked']> | 'underivable' {
  if ((leaving.runes || !content.runesChecked) && runeDestinationVout(ctx.tx) === null) return 'underivable';
  const partStays = satRangesOfInput(ctx.tx, ctx.inputIndex).some((r) => destinationOf(ctx.tx, r.vout, ctx.counterparty, ctx.ownScripts) === 'home');
  return {
    destinations: leavingDestinationsOfInput(ctx.tx, ctx.inputIndex, ctx.counterparty, ctx.ownScripts),
    known: [
      ...(leaving.runes ? content.runeNames.map((name) => namedRuneOf(name, content.runeBalances)) : []),
      ...leaving.assets.map(namedAssetOf),
      ...(leaving.rareSats ? rareSatGroups(content.rareSats).map(namedRareSatOf) : []),
    ],
    moved: leaving.moved.map(namedAssetOf),
    ...(leaving.rareSats && content.moreRareSats ? { moreRareSats: true as const } : {}),
    ...(partStays ? { partStays: true as const } : {}),
    ...(isUnanswered(leaving.refusal) ? { unanswered: true as const } : {}),
  };
}

/**
 * The information line for the rare sats of the coin that stay the wallet's
 * own in the built transaction, as change, with a bid's payment or at an own
 * recipient address. Nothing of value leaves, so nothing is confirmed. A sat
 * whose way is not certain is never told as staying: with more on the coin
 * than is listed, only a transaction that brings back all of it says so.
 */
export function catUtxoStayInfo(content: CatUtxoContent, ctx: CatUtxoConsentContext): ToldSentence[] {
  const groups = rareSatGroups(content.rareSats);
  if (content.moreRareSats) {
    if (leavingDestinationsOfInput(ctx.tx, ctx.inputIndex, ctx.counterparty, ctx.ownScripts).length > 0) return [];
    return [told(tell`${countAssets('rare-sat', groups.map(namedRareSatOf), false)} are not lost: they stay yours.`)];
  }
  const staying = groups.filter((sat) =>
    destinationOf(ctx.tx, satDestinationVout(ctx.tx, ctx.inputIndex, BigInt(sat[0].offset)), ctx.counterparty, ctx.ownScripts) === 'home');
  if (staying.length === 0) return [];
  const names = joinAssetNames(mentionsOf(staying.map(namedRareSatOf)), ', ', ' and ');
  return [told(staying.length === 1 ? tell`${names} is not lost: it stays yours.` : tell`${names} are not lost: they stay yours.`)];
}

/** The line as a page shows it: a capital first letter, every number on one line with its word. */
function told(line: ToldSentence): ToldSentence {
  const { text, counts } = formatTold(line, keepNumbersOnOneLine);
  // A label stays the words of the text, also where it opens the line.
  return { text: capitalised(text), counts: counts.map((c, i) => (i === 0 && text.startsWith(c.label) ? { ...c, label: capitalised(c.label) } : c)) };
}

/**
 * Throws `CatUtxoRefusedError` unless what leaves is confirmed: the request
 * for the built transaction must be among `consents`. Returns the request
 * (null when nothing leaves), for the result to carry.
 */
export function assertCatUtxoConsented(
  read: CatUtxoRead,
  ctx: CatUtxoConsentContext,
  consents: ReadonlyArray<AssetConsent> | undefined,
): AssetConsentRequest | null {
  if (!read.leaving) return null;
  const request = catUtxoConsentRequest(read.leaving, read.content, ctx);
  if (request === 'underivable') throw new CatUtxoRefusedError(ctx.outpoint, read.leaving.refusal);
  if (request && !consentGiven(request, consents)) throw new CatUtxoRefusedError(ctx.outpoint, read.leaving.refusal, request, consentStaleOf([request], consents), catUtxoStayInfo(read.content, ctx));
  return request;
}
