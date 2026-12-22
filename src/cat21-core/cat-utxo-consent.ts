/**
 * The confirmation side of a cat coin read (`readCatUtxoForTransfer`,
 * `readCatUtxoForAccept`): the request for what leaves with the coin in a
 * built transaction, and the check against the confirmations given. Kept
 * apart from `cat-utxo-content.ts`, whose subpath loads with no package at
 * all; the token needs a hash.
 */
import type { Network } from '../network.js';
import {
  assetConsentRequest, consentGiven, consentStaleOf, destinationOf, leavingDestinationsOfInput, needsConsent, runeDestinationVout, satDestinationVout,
  type AssetConsent, type AssetConsentAction, type AssetConsentItem, type AssetConsentRequest, type AssetConsentRole, type FlowTx,
} from './asset-consent.js';
import {
  catUtxoAssetLabel, CatUtxoRefusedError, runeLine, satpointOffset,
  type CatUtxoAsset, type CatUtxoContent, type CatUtxoLeaving, type CatUtxoRead,
} from './cat-utxo-content.js';

/** "Cat #12", "Inscription <id>": `catUtxoAssetLabel` with a capital first letter. */
function itemText(a: CatUtxoAsset): string {
  const label = catUtxoAssetLabel(a);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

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
 * 'underivable' when runes leave and the transaction gives them no derived
 * destination (a runestone, or only OP_RETURN outputs): no confirmation
 * covers that.
 */
export function catUtxoConsentRequest(leaving: CatUtxoLeaving, content: CatUtxoContent, ctx: CatUtxoConsentContext): AssetConsentRequest | null | 'underivable' {
  const items: AssetConsentItem[] = [];
  for (const asset of leaving.assets) {
    const vout = satDestinationVout(ctx.tx, ctx.inputIndex, BigInt(satpointOffset(asset.satpoint)));
    const destination = destinationOf(ctx.tx, vout, ctx.counterparty, ctx.ownScripts);
    if (destination !== 'home') items.push({ kind: asset.kind, text: itemText(asset), destination });
  }
  if (leaving.runes) {
    const vout = runeDestinationVout(ctx.tx);
    if (vout === null) return 'underivable';
    const destination = destinationOf(ctx.tx, vout, ctx.counterparty, ctx.ownScripts);
    if (destination !== 'home') {
      for (const name of content.runeNames) items.push({ kind: 'rune', text: runeLine(name, content.runeBalances), destination });
    }
  }
  const unchecked = leaving.unchecked
    ? { destinations: leavingDestinationsOfInput(ctx.tx, ctx.inputIndex, ctx.counterparty, ctx.ownScripts), known: [] }
    : null;
  const input = { network: ctx.network, action: ctx.action, role: ctx.role, outpoint: ctx.outpoint, reason: leaving.refusal.reason, items, unchecked, moreRareSats: null, reinscription: null };
  return needsConsent(input) ? assetConsentRequest(input) : null;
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
  if (request && !consentGiven(request, consents)) throw new CatUtxoRefusedError(ctx.outpoint, read.leaving.refusal, request, consentStaleOf([request], consents));
  return request;
}
