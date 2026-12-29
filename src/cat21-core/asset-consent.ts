/**
 * Confirming, by name, that assets on a coin leave with an action.
 *
 * Some coins carry more than an action needs: a second inscription next to
 * the cat being sent, runes on the seller's coin, a coin whose content the
 * indexes could not read. The SDK does not refuse those outright. It names
 * every such asset, says where the built transaction sends it (the
 * recipient, the buyer, the miner as fee), and goes on only with a
 * confirmation bound to exactly that: an `AssetConsent` whose `token` is the
 * request's `token`.
 *
 * The token is a sha256 over the network, the action, the coin, the reason,
 * and every named item with its destination output (index and script). It is
 * no secret; it binds a confirmation to what was shown. When the content,
 * the destination output or the coin differ at build time, the token
 * differs, the confirmation no longer matches, and the action is refused as
 * before (fail closed).
 *
 * An asset that goes back to the wallet's own address needs no confirmation
 * and is not listed: nothing leaves. A request exists only when something
 * leaves or the content is unknown and the coin's sats leave.
 *
 * Destinations are read from the built transaction, never assumed:
 * - an asset on a sat follows ord's first-in-first-out sat assignment
 *   (`satRangesOfInput`) to the output that receives its sat, or the fee;
 * - runes follow the runes protocol for a transaction without a runestone:
 *   all of them go to the first output that is not OP_RETURN
 *   (`runeDestinationVout`). A transaction with a runestone has no derived
 *   rune destination here, and such a coin stays refused.
 */
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { countAssets, distinctMentions, formatTold, joinAssetNames, joinTold, mentionsOf, NAMED_ONE_BY_ONE_MAX, tell, type AssetKind, type AssetLink, type AssetMention, type NamedAsset, type ToldSentence } from './asset-names.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import type { Network } from '../network.js';

export type { AssetKind, AssetLink, LandingInfoFields, NamedAsset, SentenceCount, ToldSentence } from './asset-names.js';

/** The action that would move the coin. */
export type AssetConsentAction = 'inscribe' | 'mint' | 'transfer' | 'bid' | 'accept-bid';

/**
 * Which coin of the action: the cat coin of a transfer, the seller's coin of
 * a bid, an inscribe input, or the funding coin whose sat a new inscription
 * or cat goes onto.
 */
export type AssetConsentRole = 'cat-utxo' | 'seller-utxo' | 'sat-source' | 'satpoint' | 'padding' | 'funding';

/**
 * Who receives an output of the action. `counterparty` is the recipient of a
 * transfer or an inscription, the buyer of a bid.
 */
export type AssetDestinationKind = 'recipient' | 'buyer' | 'fee' | 'other';

/** Where an asset goes: an output of the built transaction, or the fee (`vout` and `script` null). */
export interface AssetDestination {
  kind: AssetDestinationKind;
  vout: number | null;
  /** The output's script, hex. */
  script: string | null;
  /** The output's address, named in full in every statement about this destination; null when it has none. */
  address: string | null;
}

/** One named asset that leaves, and where to. */
export interface AssetConsentItem {
  kind: AssetKind;
  /** The asset as a person reads it: "Cat #12", "Inscription <id>", "Rune UNCOMMON•GOODS 1 ⧉". */
  text: string;
  /** As `NamedAsset.id`: what tells this asset from any other, also when `text` cannot (a cat without a number). */
  id: string;
  /** As `NamedAsset.link`. */
  link: AssetLink | null;
  destination: AssetDestination;
  /**
   * Set when the new inscription or cat of the action goes onto this asset's
   * sat and so leaves with it: a cat under a new inscription, an inscription
   * under a new cat. Absent otherwise.
   */
  carrying?: 'inscription' | 'cat';
}

/** The item for one asset that leaves to `destination`; `carrying` when the new inscription or cat goes onto its sat. */
export function consentItem(asset: NamedAsset, destination: AssetDestination, carrying?: 'inscription' | 'cat'): AssetConsentItem {
  return { kind: asset.kind, text: asset.name, id: asset.id, link: asset.link, destination, ...(carrying ? { carrying } : {}) };
}

/** What a person or agent must confirm before the action is built. */
export interface AssetConsentRequest {
  network: Network;
  action: AssetConsentAction;
  role: AssetConsentRole;
  outpoint: string;
  /** The refusal this request lifts once confirmed, in the code the action refuses with. */
  reason: string;
  /** Every named asset that leaves, each with its destination. */
  items: AssetConsentItem[];
  /**
   * Set when the coin's content could not be checked: every destination its
   * sats go to, and what the scan named on the coin (`known`, full names) when
   * it named something but not on which sat. Null otherwise. `unanswered` is
   * there when all that is known is that the read had no usable answer: none
   * at all, a status other than 2xx, or an index that is behind. The same read
   * may answer later. The token does not bind it.
   *
   * On the coin of a transfer or an accepted bid, `known` is everything read
   * beside what the action moves on purpose, and `moved` is what was read of
   * that: empty when the cat itself was not. `moreRareSats`: the coin carries
   * more rare sats than `known` lists (`AssetConsentRequest.moreRareSats` is
   * then null). `partStays`: some of the coin's sats return to the wallet.
   *
   * On any other coin, `onlyPlaceUnknown` says that everything on it was read
   * and only the sat it sits on is not known. Without it the rest of the coin
   * counts as unread, and a statement of its own says so.
   * The token binds all five.
   */
  unchecked: {
    destinations: AssetDestination[]; known: NamedAsset[]; nothingLandsHere?: true; unanswered?: true;
    moved?: NamedAsset[]; moreRareSats?: true; partStays?: true; onlyPlaceUnknown?: true;
  } | null;
  /**
   * Set when the coin carries more rare sats than the scan lists and some of
   * its sats leave: the listed ones (`items`), and every destination the
   * coin's sats go to. They are then not among the request's `items` unless the new
   * inscription or cat goes onto them. Null otherwise.
   */
  moreRareSats: { items: NamedAsset[]; destinations: AssetDestination[] } | null;
  /**
   * Set when a new inscription goes onto a sat that already carries an ord
   * inscription and that sat leaves the wallet: what is already there
   * (`items`) and where all of it goes. A reinscription that stays
   * the wallet's own is no request; it is told as information
   * (`landingInfo`). Null on every other action.
   */
  reinscription: { items: NamedAsset[]; destination: AssetDestination } | null;
  /**
   * The sentences to confirm, shown word for word: one per item, or one per
   * destination and kind when more than `NAMED_ONE_BY_ONE_MAX` of a kind go
   * there (`items` still lists each of them, and the token binds each), then
   * one for rare sats beyond the list and one for unchecked content.
   */
  statements: string[];
  /**
   * The same sentences in the same order, each with the assets behind every
   * count and every shortened inscription id in it. Where `counts` is not
   * empty, a page shows each list before the checkbox: `statements` alone does
   * not say which assets are meant.
   */
  statementDetails: ToldSentence[];
  /** Binds a confirmation to this request; see the module doc. */
  token: string;
}

/** A confirmation of one request. */
export interface AssetConsent {
  token: string;
}

/** The fields a request is computed from. */
export type AssetConsentRequestInput = Omit<AssetConsentRequest, 'statements' | 'statementDetails' | 'token'>;

/**
 * A transaction as far as sats flow through it: each input's value, each
 * output's value and script (hex), the address where it has one.
 */
export interface FlowTx {
  inputValues: readonly bigint[];
  outputs: ReadonlyArray<{ value: bigint; script: string; address: string | null }>;
}

/** A run of one input's sats: offsets `[from, to)` of the input, landing in `vout` (null: the fee). */
export interface SatRange {
  from: bigint;
  to: bigint;
  vout: number | null;
}

/**
 * Where each sat of input `inputIndex` goes, by ord's first-in-first-out
 * assignment: the inputs' sats in order fill the outputs in order, and what
 * is left over is the fee.
 */
export function satRangesOfInput(tx: FlowTx, inputIndex: number): SatRange[] {
  const start = tx.inputValues.slice(0, inputIndex).reduce((a, b) => a + b, 0n);
  const value = tx.inputValues[inputIndex];
  if (value === undefined) throw new Error(`Internal error: input ${inputIndex} is not in the transaction`);
  const end = start + value;
  const ranges: SatRange[] = [];
  let outStart = 0n;
  for (const [vout, output] of tx.outputs.entries()) {
    const outEnd = outStart + output.value;
    const from = start > outStart ? start : outStart;
    const to = end < outEnd ? end : outEnd;
    if (from < to) ranges.push({ from: from - start, to: to - start, vout });
    outStart = outEnd;
  }
  if (end > outStart) ranges.push({ from: (start > outStart ? start : outStart) - start, to: value, vout: null });
  return ranges;
}

/** The output (or the fee, null) that receives the sat at `offset` of input `inputIndex`. */
export function satDestinationVout(tx: FlowTx, inputIndex: number, offset: bigint): number | null {
  const range = satRangesOfInput(tx, inputIndex).find((r) => offset >= r.from && offset < r.to);
  if (!range) throw new Error(`Internal error: offset ${offset} is outside input ${inputIndex}`);
  return range.vout;
}

/**
 * Where the sat at `offset` of input `inputIndex` lands: its output (null:
 * the fee) and its offset inside that output, so a chain of transactions can
 * be followed (`traceSat`).
 */
export function satLanding(tx: FlowTx, inputIndex: number, offset: bigint): { vout: number | null; offsetInOutput: bigint } {
  const start = tx.inputValues.slice(0, inputIndex).reduce((a, b) => a + b, 0n);
  const value = tx.inputValues[inputIndex];
  if (value === undefined) throw new Error(`Internal error: input ${inputIndex} is not in the transaction`);
  if (offset < 0n || offset >= value) throw new Error(`Internal error: offset ${offset} is outside input ${inputIndex}`);
  const position = start + offset;
  let outStart = 0n;
  for (const [vout, output] of tx.outputs.entries()) {
    if (position < outStart + output.value) return { vout, offsetInOutput: position - outStart };
    outStart += output.value;
  }
  return { vout: null, offsetInOutput: position - outStart };
}

/** One transaction of a chain and, for the next one, which of its outputs that one spends as which input. */
export interface FlowStep {
  tx: FlowTx;
  /** The output the next step spends, and the input it is there; null for the last step. */
  next: { vout: number; inputIndex: number } | null;
}

/** Where a sat ends: a step's output (null vout: that step's fee). */
export interface SatEnd {
  step: number;
  vout: number | null;
}

/**
 * Follows the sat at `offset` of input `inputIndex` of step `from` through
 * the chain: while it lands in the output the next step spends, it continues
 * there at its offset inside that output.
 */
export function traceSat(chain: ReadonlyArray<FlowStep>, from: number, inputIndex: number, offset: bigint): SatEnd {
  let step = from;
  let input = inputIndex;
  let at = offset;
  for (;;) {
    const landing = satLanding(chain[step].tx, input, at);
    const next = chain[step].next;
    if (landing.vout === null || !next || landing.vout !== next.vout) return { step, vout: landing.vout };
    step += 1;
    input = next.inputIndex;
    at = landing.offsetInOutput;
  }
}

/**
 * Every distinct end the sats of input `inputIndex` of step `from` reach,
 * following the chain like `traceSat`, in the order they are met.
 */
export function satEndsOfInput(chain: ReadonlyArray<FlowStep>, from: number, inputIndex: number): SatEnd[] {
  const ends: SatEnd[] = [];
  const seen = new Set<string>();
  const add = (end: SatEnd) => {
    const key = `${end.step}:${end.vout}`;
    if (!seen.has(key)) { seen.add(key); ends.push(end); }
  };
  const walk = (step: number, input: number, lo: bigint, hi: bigint) => {
    const next = chain[step].next;
    for (const range of satRangesOfInput(chain[step].tx, input)) {
      const a = range.from > lo ? range.from : lo;
      const b = range.to < hi ? range.to : hi;
      if (a >= b) continue;
      if (next && range.vout === next.vout) {
        const outStart = satLanding(chain[step].tx, input, range.from).offsetInOutput;
        walk(step + 1, next.inputIndex, outStart + (a - range.from), outStart + (b - range.from));
      } else {
        add({ step, vout: range.vout });
      }
    }
  };
  const value = chain[from].tx.inputValues[inputIndex];
  if (value === undefined) throw new Error(`Internal error: input ${inputIndex} is not in the transaction`);
  walk(from, inputIndex, 0n, value);
  return ends;
}

/** OP_RETURN, and OP_RETURN OP_13: a runestone. */
const OP_RETURN = '6a';
const RUNESTONE_PREFIX = '6a5d';

/**
 * Where the runes on the inputs go in a transaction without a runestone: the
 * first output that is not OP_RETURN. Null when the transaction carries a
 * runestone (its edicts and pointer decide, which this does not read) or
 * when every output is OP_RETURN (the runes are burned).
 */
export function runeDestinationVout(tx: FlowTx): number | null {
  if (tx.outputs.some((o) => o.script.startsWith(RUNESTONE_PREFIX))) return null;
  const vout = tx.outputs.findIndex((o) => !o.script.startsWith(OP_RETURN));
  return vout === -1 ? null : vout;
}

/**
 * The destination of output `vout` (null: the fee). An output paying one of
 * `ownScripts` returns home and gives null too, via `leaves`: callers drop
 * such an asset. Every other output is the action's counterparty.
 */
export function destinationOf(
  tx: FlowTx,
  vout: number | null,
  counterparty: 'recipient' | 'buyer',
  ownScripts: ReadonlySet<string>,
): AssetDestination | 'home' {
  if (vout === null) return { kind: 'fee', vout: null, script: null, address: null };
  const output = tx.outputs[vout];
  if (!output) throw new Error(`Internal error: output ${vout} is not in the transaction`);
  if (ownScripts.has(output.script)) return 'home';
  return { kind: counterparty, vout, script: output.script, address: output.address };
}

/** Every distinct destination the sats of input `inputIndex` leave to, in output order (the fee last). */
export function leavingDestinationsOfInput(
  tx: FlowTx,
  inputIndex: number,
  counterparty: 'recipient' | 'buyer',
  ownScripts: ReadonlySet<string>,
): AssetDestination[] {
  const seen = new Set<string>();
  const out: AssetDestination[] = [];
  for (const range of satRangesOfInput(tx, inputIndex)) {
    const d = destinationOf(tx, range.vout, counterparty, ownScripts);
    if (d === 'home') continue;
    const key = `${d.vout}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/**
 * Where a statement says an asset goes. An output is named by its full
 * address, never shortened: two similar addresses must not be mistaken for
 * each other. An output without an address is named by its number.
 */
export function destinationPhrase(d: AssetDestination): string {
  const where = d.address ? d.address : `output ${d.vout}`;
  switch (d.kind) {
    case 'recipient': return `the recipient (${where})`;
    case 'buyer': return `the buyer (${where})`;
    case 'fee': return 'the miner as fee, where it is lost';
    case 'other': return d.address ? `an address that is not yours (${d.address})` : `an output that is not yours (output ${d.vout})`;
  }
}

function itemStatement(item: AssetConsentItem, mention: AssetMention): ToldSentence {
  const name = joinAssetNames([mention]);
  if (item.destination.kind === 'fee') return tell`I know that ${name} goes to the miner as fee and is lost.`;
  const along = item.carrying ? `, together with the new ${item.carrying} on its sat` : '';
  return tell`I know that ${name} goes to ${destinationPhrase(item.destination)}${along}.`;
}

const assetOfItem = ({ kind, id, text, link }: AssetConsentItem): NamedAsset => ({ kind, id, name: text, link });

/** How the statements of one request name its assets. */
type Mentions = (assets: ReadonlyArray<NamedAsset>) => AssetMention[];

/**
 * The names for one request, compared across every asset in it: its statements
 * stand under one checkbox, so two inscriptions that read the same when
 * shortened are written in full wherever they stand.
 */
function mentionsFor({ reinscription, items, unchecked }: AssetConsentRequestInput): Mentions {
  const all = [...(reinscription?.items ?? []), ...items.map(assetOfItem), ...(unchecked?.known ?? [])];
  const inFull = new Set(distinctMentions(mentionsOf(all)).filter((m) => m.name === m.asset.name).map((m) => m.asset.id));
  return (assets) => mentionsOf(assets).map((m) => (m.asset.kind === 'inscription' && inFull.has(m.asset.id) ? { ...m, name: m.asset.name } : m));
}

/** One statement per item; items of one kind with one destination are counted in one once they are too many to read. */
function itemStatements(items: ReadonlyArray<AssetConsentItem>, mentions: Mentions): ToldSentence[] {
  const groups = new Map<string, Array<{ item: AssetConsentItem; mention: AssetMention }>>();
  for (const [i, mention] of mentions(items.map(assetOfItem)).entries()) {
    const item = items[i];
    const key = JSON.stringify([item.kind, destinationKey(item.destination), item.carrying ?? null]);
    groups.set(key, [...(groups.get(key) ?? []), { item, mention }]);
  }
  return [...groups.values()].flatMap((group) => {
    if (group.length <= NAMED_ONE_BY_ONE_MAX) return group.map(({ item, mention }) => itemStatement(item, mention));
    const [{ item: { kind, destination, carrying } }] = group;
    const what = countAssets(kind, group.map(({ mention }) => mention.asset));
    if (destination.kind === 'fee') return [tell`I know that ${what} on this coin go to the miner as fee and are lost.`];
    return [tell`I know that ${what} on this coin go to ${destinationPhrase(destination)}${carrying ? `, together with the new ${carrying} on their sat` : ''}.`];
  });
}

function moreRareSatsStatement(more: NonNullable<AssetConsentRequestInput['moreRareSats']>): ToldSentence {
  return tell`I know that this coin carries ${countAssets('rare-sat', more.items, false)}, and whatever of them leaves goes to ${destinationList(more.destinations)}.`;
}

/** "the recipient (…) and the miner as fee, where it is lost". */
function destinationList(destinations: ReadonlyArray<AssetDestination>): string {
  return joinPhrases(destinations.map(destinationPhrase));
}

function joinPhrases(phrases: ReadonlyArray<string>): string {
  return phrases.length <= 1 ? (phrases[0] ?? '') : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`;
}

function reinscriptionStatement(r: NonNullable<AssetConsentRequestInput['reinscription']>, mentions: Mentions): ToldSentence {
  return tell`I know that this is a reinscription: the new inscription goes onto a sat that already carries ${joinAssetNames(mentions(r.items))}, and ${r.items.length > 1 ? 'all' : 'both'} go to ${destinationPhrase(r.destination)}.`;
}

/** A coin of a transfer or an accepted bid of which only a part could be read: that part by name, and that there may be more. */
function partReadStatement(unchecked: NonNullable<AssetConsentRequestInput['unchecked']>, moved: ReadonlyArray<NamedAsset>, action: AssetConsentAction, list: string, mentions: Mentions): ToldSentence {
  const rareSats = unchecked.known.filter((a) => a.kind === 'rare-sat');
  const others = joinAssetNames(mentions(unchecked.moreRareSats ? unchecked.known.filter((a) => a.kind !== 'rare-sat') : unchecked.known), ', ', unchecked.moreRareSats ? ', ' : ' and ');
  const read = unchecked.moreRareSats
    ? joinTold([...(others.text ? [others] : []), countAssets('rare-sat', rareSats, false)], ' and ')
    : others;
  const catUnread = action === 'transfer' && moved.length === 0 ? ', so the cat may not be on it,' : ',';
  return tell`I know that this coin carries ${read}, that the rest of its contents could not be checked${catUnread} and that ${unchecked.partStays ? 'whatever of it leaves' : 'all of it'} goes to ${list}.`;
}

/**
 * The statements about unread content: the one about what is known, and
 * unless everything on the coin was read, one about the rest. A transfer or an
 * accepted bid says both in one sentence (`partReadStatement`).
 */
function uncheckedStatements(unchecked: NonNullable<AssetConsentRequestInput['unchecked']>, action: AssetConsentAction, mentions: Mentions): ToldSentence[] {
  const told = uncheckedStatement(unchecked, action, mentions);
  if (unchecked.known.length === 0 || unchecked.moved || unchecked.onlyPlaceUnknown) return [told];
  return [told, uncheckedStatement({ ...unchecked, known: [] }, action, mentions)];
}

function uncheckedStatement(unchecked: NonNullable<AssetConsentRequestInput['unchecked']>, action: AssetConsentAction, mentions: Mentions): ToldSentence {
  const list = destinationList(unchecked.destinations);
  // Some sats of the coin may stay with the person, so this names what can happen, not what will.
  const possible = (it: string) => joinPhrases(unchecked.destinations.map((d) => (d.kind === 'fee' ? `the miner as fee, where ${it} would be lost` : destinationPhrase(d))));
  if (unchecked.known.length === 0 && unchecked.nothingLandsHere) {
    return tell`I know that the contents of this coin could not be checked, and that whatever is on it can go to ${possible('it')}.`;
  }
  if (unchecked.moved && (unchecked.known.length > 0 || unchecked.moreRareSats)) return partReadStatement(unchecked, unchecked.moved, action, list, mentions);
  if (unchecked.known.length === 0 && action === 'transfer' && !unchecked.moved?.length) {
    return tell`I know that the contents of this coin could not be checked, so the cat may not be on it, and whatever is on it goes to ${list}.`;
  }
  if (unchecked.known.length === 0) return tell`I know that the contents of this coin could not be checked, and whatever is on it goes to ${list}.`;
  // What was read on the coin, by name; the sat each sits on is unknown.
  const many = unchecked.known.length > 1;
  const made = action === 'mint' ? 'cat' : 'inscription';
  if (unchecked.nothingLandsHere) {
    const it = many ? 'they' : 'it';
    return tell`I know that this coin carries ${joinAssetNames(mentions(unchecked.known))}, but not on which of its sats, and that ${it} can go to ${possible(it)}.`;
  }
  return tell`I know that this coin carries ${joinAssetNames(mentions(unchecked.known))}, but not on which of its sats, so the new ${made} may go onto ${many ? 'one of them' : 'it'}, and ${many ? 'they go' : 'it goes'} to ${list}.`;
}

/**
 * The request with its statements and token. A statement keeps its numbers
 * on one line with their words, as every sentence the SDK writes does
 * (`keepNumbersOnOneLine`); the token binds the request, not the wording.
 */
export function assetConsentRequest(input: AssetConsentRequestInput): AssetConsentRequest {
  const mentions = mentionsFor(input);
  const statementDetails = [
    ...(input.reinscription ? [reinscriptionStatement(input.reinscription, mentions)] : []),
    ...itemStatements(input.items, mentions),
    ...(input.moreRareSats ? [moreRareSatsStatement(input.moreRareSats)] : []),
    ...(input.unchecked ? uncheckedStatements(input.unchecked, input.action, mentions) : []),
  ].map((told) => formatTold(told, keepNumbersOnOneLine));
  return { ...input, statements: statementDetails.map((s) => s.text), statementDetails, token: assetConsentToken(input) };
}

/** True when the request needs a confirmation at all: something leaves, or unknown content leaves. */
export function needsConsent(input: Pick<AssetConsentRequestInput, 'items' | 'unchecked' | 'reinscription' | 'moreRareSats'>): boolean {
  return input.items.length > 0 || input.reinscription !== null
    || (input.moreRareSats !== null && input.moreRareSats.destinations.length > 0) || (input.unchecked !== null && input.unchecked.destinations.length > 0);
}

function destinationKey(d: AssetDestination): [string, number | null, string | null] {
  return [d.kind, d.vout, d.script];
}

/**
 * sha256 (hex) over the canonical JSON of what the request binds: every asset
 * by its id and its name, also where a statement only counts it, and every
 * destination. One asset exchanged for another at the same count is another
 * request.
 */
export function assetConsentToken(input: AssetConsentRequestInput): string {
  const bound = (assets: ReadonlyArray<NamedAsset>) => assets.map((a) => [a.kind, a.id, a.name]);
  const canonical = JSON.stringify([
    'ordpool-sdk/asset-consent/4',
    input.network,
    input.action,
    input.role,
    input.outpoint,
    input.reason,
    input.items.map((i) => [i.kind, i.id, i.text, destinationKey(i.destination), i.carrying ?? null]),
    input.unchecked ? [
      input.unchecked.destinations.map(destinationKey), bound(input.unchecked.known), bound(input.unchecked.moved ?? []),
      input.unchecked.moreRareSats ?? false, input.unchecked.partStays ?? false, input.unchecked.onlyPlaceUnknown ?? false,
    ] : null,
    input.reinscription ? [bound(input.reinscription.items), destinationKey(input.reinscription.destination)] : null,
    input.moreRareSats ? [bound(input.moreRareSats.items), input.moreRareSats.destinations.map(destinationKey)] : null,
  ]);
  return bytesToHex(sha256(utf8ToBytes(canonical)));
}

/**
 * A confirmation given for a request that has since changed: what goes along
 * is not what was confirmed. Said as such, with no cause named.
 */
export interface ConsentStale {
  code: 'asset-consent-stale';
  userMessage: string;
}

/** The one sentence for a stale confirmation, on every action. */
export const CONSENT_STALE: ConsentStale = {
  code: 'asset-consent-stale',
  userMessage: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.',
};

/**
 * `CONSENT_STALE` when a confirmation was given that matches none of the
 * action's current requests and one of them is not confirmed; null
 * otherwise (nothing given, or every request confirmed).
 */
export function consentStaleOf(
  requests: ReadonlyArray<Pick<AssetConsentRequest, 'token'>>,
  consents: ReadonlyArray<AssetConsent> | undefined,
): ConsentStale | null {
  const given = consents ?? [];
  if (requests.every((r) => consentGiven(r, given))) return null;
  return given.some((c) => !requests.some((r) => r.token === c.token)) ? CONSENT_STALE : null;
}

/**
 * A snapshot write with `consentStale` derived: whenever it writes
 * `assetConsentGiven` (always together with `assetConsentRequest`), the
 * stale answer follows from the request and the confirmations given.
 */
export function withConsentStale<T extends { assetConsentGiven?: boolean; assetConsentRequest?: AssetConsentRequest | null; consentStale?: ConsentStale | null }>(
  next: T,
  consents: ReadonlyArray<AssetConsent>,
): T {
  if (!('assetConsentGiven' in next)) return next;
  return { ...next, consentStale: next.assetConsentGiven || !next.assetConsentRequest ? null : consentStaleOf([next.assetConsentRequest], consents) };
}

/** Stands for confirmations whose request is gone: it matches no request, so `consentStaleOf` still tells of them. */
export const LAPSED: AssetConsent = { token: '' };

/**
 * The confirmations that outlive `requests`, the ones on screen now: a
 * confirmation belongs to the request it was given for and ends with it, so
 * the same request coming back is asked again. While another request is still
 * open, `LAPSED` keeps the answer that what goes along has changed.
 */
export function consentsStillAsked(consents: ReadonlyArray<AssetConsent>, requests: ReadonlyArray<Pick<AssetConsentRequest, 'token'>>): AssetConsent[] {
  const held = consents.filter((c) => requests.some((r) => r.token === c.token));
  const open = requests.some((r) => !consentGiven(r, held));
  return open && held.length < consents.length ? [...held, LAPSED] : held;
}

/** True when `consents` holds this request's token. */
export function consentGiven(request: Pick<AssetConsentRequest, 'token'>, consents: ReadonlyArray<AssetConsent> | undefined): boolean {
  return (consents ?? []).some((c) => c.token === request.token);
}
