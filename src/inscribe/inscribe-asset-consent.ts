/**
 * Confirming, by name, what an inscribe moves off the coins it spends for its
 * own sake: the coin holding the chosen sat (`sat-source`), a batch entry's
 * satpoint coin (`satpoint`) and the padding coin (`padding`).
 *
 * `checkActionInputs` refuses such a coin when it carries more than the
 * action needs, or when its content could not be checked. That refusal is
 * lifted only by a confirmation of exactly what leaves (`AssetConsent`, see
 * `cat21-core/asset-consent.ts`): every inscription, cat, rune and rare sat
 * on the coin is named with where the built transactions send it, followed
 * through the commit and then the reveal by ord's first-in-first-out sat
 * assignment. What returns to the wallet's own payment or ordinals address
 * needs no confirmation; the tip output is "an address that is not yours".
 * An inscription on the chosen sat itself makes this a reinscription, which
 * is always stated, also when everything stays with the wallet.
 *
 * What no confirmation lifts stays refused: a parent that is not on its coin
 * (`parent` keeps its own rule), an asset the index cannot place on the coin,
 * runes the transactions give no derived destination (a runestone in the
 * reveal, when the inscription etches a rune).
 *
 * Where an asset sits comes from the cat coin read (`CatUtxoContentPort`,
 * satpoints of every inscription and cat) and the content scan (offsets of
 * rare sats). Both are read fresh for every check.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import {
  assetConsentRequest, consentGiven, consentItem, consentStaleOf, destinationPhrase, needsConsent, runeDestinationVout, satEndsOfInput, traceSat,
  type AssetConsent, type AssetConsentItem, type AssetConsentRequest, type AssetConsentRequestInput, type AssetDestination, type FlowStep, type FlowTx, type SatEnd,
} from '../cat21-core/asset-consent.js';
import { flowTxOfPsbt, scriptHexOf } from '../cat21-core/asset-consent-psbt.js';
import { OUTPOINT_SPENT_SENTENCES, satpointOffset, type CatUtxoAsset, type CatUtxoContent, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { catUtxoAssetLabel, mentionOf, namedAssetOf, runeLine, type UnplacedAsset } from '../cat21-core/named-asset.js';
import {
  formatTold, joinAssetNames, landingInfoFields, tell, type AssetLink, type AssetMention, type LandingInfoFields, type NamedAsset, type ToldSentence,
} from '../cat21-core/asset-names.js';
import { watchingForSilence } from '../cat21-core/silent-index.js';
import { hadFoundSomething, partContents, saysNothing } from '../cat21-core/unanswered-read.js';
import { classificationAssets, type ContentScanPort, type RareSatOnCoin, type UtxoAssetDetail } from '../cat21-core/ports.js';
import { rareSatGroupInSentence } from '../cat21-fee/coin-card.js';
import { toScureNetwork, type Network } from '../network.js';
import { assertNotOwnSpend, assertActionInput, judgeActionInput, parentUncheckedError, scanActionInputs, type ActionInputExpectation, type ActionInputVerdict } from './action-input-check.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import { fundingCarries, shortName } from './funding-carries.js';
import { InscribeInputError } from './inscribe-errors.js';
import { LANDING_CHECK_FAILED, type LandingCovered, type LandingFates, type LandingRefusal } from '../cat21-fee/funding-safety.js';

/** The roles whose refusal a confirmation can lift. */
export type ConsentableActionInputRole = 'sat-source' | 'satpoint' | 'padding';

/** Every coin a request can be about: an action input, or the funding coin whose sat the new inscription or cat goes onto. */
export type InscribeConsentRole = ConsentableActionInputRole | 'funding';

/** What leaves with one action input, read with positions. */
export interface InscribeLeaving {
  role: InscribeConsentRole;
  outpoint: string;
  /** The refusal a matching confirmation lifts, with the words it carries. */
  refusal: InscribeInputError;
  /**
   * Named inscriptions and cats with their offset in the coin; `onChosenSat`
   * for one on the sat the new inscription or cat lands on (the landing sat).
   */
  placed: Array<{
    kind: 'inscription' | 'cat';
    text: string;
    offset: bigint;
    onChosenSat: boolean;
    /** The inscription id or cat id: what the funding notice leaves out (`inscribeLandingCovered`), and the short name in sentences without a checkbox. */
    id: string;
    /** The page that shows it (`NamedAsset.link`). */
    link: AssetLink | null;
  }>;
  /**
   * Rare sats on the coin, with their offset and sat number. `onChosenSat`
   * marks one on the sat the new inscription or cat lands on; the others are
   * elsewhere on the coin.
   */
  rareSats: Array<{ text: string; offset: bigint; sat: string; onChosenSat: boolean }>;
  /** The coin carries more rare sats than `rareSats` lists; where the others sit is not known. */
  moreRareSats: boolean;
  /** Each rune on the coin: its name and the line that names it with its amount; empty when none. */
  runes: Array<{ name: string; text: string }>;
  /** True when the content could not be checked: the whole coin is named as unchecked. */
  unchecked: boolean;
  /**
   * On an unchecked coin: what the scan named on it (inscriptions and cats,
   * full names), when it named something but the read could not say on which
   * sat. Empty otherwise.
   */
  known: NamedAsset[];
  /** On an unchecked coin: true when everything on it was read, so only the place of what is `known` is not (`AssetConsentRequest.unchecked.onlyPlaceUnknown`). */
  onlyPlaceUnknown?: true;
  /** True when the new inscription or cat goes onto another coin: no sat of this one is the landing sat. */
  nothingLandsHere?: true;
  /** On an unchecked coin: true when no scan named anything on it and the read had no usable answer (`AssetConsentRequest.unchecked.unanswered`). */
  unanswered?: true;
}

/**
 * What leaves with a refused action input, or the refusal itself when no
 * confirmation lifts it. `verdictDetail` is the scan's detail for a
 * `carries-assets` refusal, null for an unchecked one. `chosenRareSats` are
 * the scan's rare-sat entries for the chosen sat of a sat source (the reason
 * it was chosen, so not part of `verdictDetail`); empty for any other input.
 * They mark the landing sat for the information line.
 */
export async function readInscribeLeaving(
  expected: ActionInputExpectation & { role: ConsentableActionInputRole },
  refusal: InscribeInputError,
  verdictDetail: UtxoAssetDetail | null,
  chosenRareSats: ReadonlyArray<RareSatOnCoin>,
  port: CatUtxoContentPort,
): Promise<InscribeLeaving | InscribeInputError> {
  const outpoint = `${expected.txid}:${expected.vout}`;
  const base = { role: expected.role, outpoint, refusal, placed: [], known: [] };
  const landingSat = expected.role === 'padding' ? null : BigInt(expected.offset);
  // Everything the scan and a read that did not come to its end named is part of the unchecked coin.
  const unchecked = (read: CatUtxoContent | null): InscribeLeaving => {
    const { assets, ...found } = foundOn(verdictDetail, read, landingSat, chosenRareSats);
    const known = assets.map(namedAssetOf);
    return { ...base, ...found, known, unchecked: true, ...(expected.role === 'padding' && known.length > 0 ? { nothingLandsHere: true as const } : {}) };
  };
  if (!verdictDetail) return unchecked(null);
  let content;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch (err) {
    // The positions could not be read: the coin is unchecked, which a
    // confirmation names as such. Nothing is assumed about it.
    return unchecked(partContents.of(err, outpoint));
  }
  if (!content.indexed) return unchecked(content);
  if (content.assets.some((a) => a.satpoint === null)) return refusal;
  // Every inscription and cat the scan named must be placed by the read; one
  // the read misses has no position and so no destination.
  const read = new Set<string>(content.assets.map((a) => (a.kind === 'cat' ? a.catId : a.inscriptionId)));
  const missing = [...verdictDetail.inscriptionIds, ...verdictDetail.catIds].some((id) => !read.has(id));
  if (missing) return unchecked(content);
  const chosen = BigInt(expected.offset);
  const placed = content.assets.map((a) => {
    const offset = BigInt(satpointOffset(a.satpoint));
    return { ...placedNames(a), offset, onChosenSat: expected.role !== 'padding' && offset === chosen };
  });
  const rareSats = rareSatsBySat([...verdictDetail.rareSats, ...chosenRareSats], landingSat);
  return { ...base, placed, rareSats, runes: runesNamedBy(verdictDetail), moreRareSats: unlistedRareSats(verdictDetail), unchecked: false };
}

/**
 * What is known of a coin that could not be checked to the end: what the scan
 * and the unfinished read name, each once. A rare sat keeps its position, so
 * its own destination can be told; an inscription or cat is named without one.
 * `onlyPlaceUnknown` when every index answered the scan and the read shows
 * nothing the scan did not name.
 */
function foundOn(
  scanned: UtxoAssetDetail | null, read: CatUtxoContent | null, landingSat: bigint | null, chosenRareSats: ReadonlyArray<RareSatOnCoin> = [],
): Pick<InscribeLeaving, 'rareSats' | 'moreRareSats' | 'runes' | 'onlyPlaceUnknown'> & { assets: UnplacedAsset[] } {
  const assets = new Map<string, UnplacedAsset>();
  for (const inscriptionId of scanned?.inscriptionIds ?? []) assets.set(inscriptionId, { kind: 'inscription', inscriptionId });
  for (const c of scanned?.cats ?? []) assets.set(c.catId, { kind: 'cat', ...c });
  for (const a of read?.assets ?? []) {
    const id = a.kind === 'cat' ? a.catId : a.inscriptionId;
    if (!assets.has(id)) assets.set(id, a);
  }
  const runes = new Map(runesNamedBy(scanned).map((rune) => [rune.name, rune]));
  for (const name of read?.runeNames ?? []) runes.set(name, { name, text: runeLine(name, read?.runeBalances ?? null) });
  const entries = new Map([...scanned?.rareSats ?? [], ...read?.rareSats ?? [], ...chosenRareSats].map((r) => [`${r.sat} ${r.kind}`, r]));
  return {
    assets: [...assets.values()],
    runes: [...runes.values()],
    rareSats: rareSatsBySat([...entries.values()], landingSat),
    moreRareSats: (scanned !== null && unlistedRareSats(scanned)) || (read?.moreRareSats ?? false),
    ...(scanned && namesAllOf(scanned, chosenRareSats, read) ? { onlyPlaceUnknown: true as const } : {}),
  };
}

/** Whether every index answered the scan, and the read shows nothing beside what the scan named (`chosenRareSats` were named by it as well). */
function namesAllOf(scanned: UtxoAssetDetail, chosenRareSats: ReadonlyArray<RareSatOnCoin>, read: CatUtxoContent | null): boolean {
  if (scanned.incomplete) return false;
  const assets = new Set<string>([...scanned.inscriptionIds, ...scanned.catIds]);
  const sats = new Set([...scanned.rareSats, ...chosenRareSats].map((r) => r.sat));
  return read === null || (
    read.assets.every((a) => assets.has(a.kind === 'cat' ? a.catId : a.inscriptionId))
    && read.runeNames.every((name) => scanned.runeNames.includes(name))
    && (unlistedRareSats(scanned) || (!read.moreRareSats && read.rareSats.every((r) => sats.has(r.sat))))
  );
}

/** The runes a scan named, also on a coin whose positions cannot be read: runes have none. */
const runesNamedBy = (assets: UtxoAssetDetail | null): InscribeLeaving['runes'] =>
  (assets?.runeNames ?? []).map((name) => ({ name, text: runeLine(name, assets?.runeBalances ?? null) }));

/** Whether the coin carries rare sats the list gives no position for: more than it holds, or a headline rare sat with an empty list. */
const unlistedRareSats = (assets: UtxoAssetDetail): boolean => assets.moreRareSats || (assets.rareSat !== null && assets.rareSats.length === 0);

/** The built transactions (commit and reveal, or a mint's one), as far as sats flow through them. */
export interface InscribeFlow {
  chain: FlowStep[];
  /** Where each spent coin is spent: its step in the chain and its input index there. */
  inputAt(outpoint: string): { step: number; inputIndex: number } | null;
}

function outpointsOf(tx: btc.Transaction): string[] {
  return Array.from({ length: tx.inputsLength }, (_, i) => {
    const input = tx.getInput(i);
    return `${input.txid ? hex.encode(input.txid) : ''}:${input.index ?? -1}`;
  });
}

/**
 * The flow of a built inscribe: the commit PSBT and the reveal, as a PSBT
 * (a batch with wallet inputs) or as the finished reveal hex. The reveal's
 * commit input is found by the commit txid, the commit output it spends by
 * the commit address.
 */
export function inscribeFlowOf(
  built: { commitPsbt: Uint8Array; commitTxid: string; commitAddress: string; revealPsbt?: Uint8Array; revealHex?: string },
  network: Network,
): InscribeFlow {
  const commitTx = btc.Transaction.fromPSBT(built.commitPsbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  const commit = flowTxOfPsbt(built.commitPsbt, network);
  const commitScript = scriptHexOf(built.commitAddress, network);
  const commitVout = commit.outputs.findIndex((o) => o.script === commitScript);
  if (commitVout === -1) throw new Error('Internal error: the commit has no output to the commit address');
  let revealTx: btc.Transaction;
  let reveal: FlowTx;
  if (built.revealPsbt) {
    revealTx = btc.Transaction.fromPSBT(built.revealPsbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
    reveal = flowTxOfPsbt(built.revealPsbt, network);
  } else if (built.revealHex) {
    revealTx = btc.Transaction.fromRaw(hex.decode(built.revealHex), { allowUnknownInputs: true, allowUnknownOutputs: true });
    if (revealTx.inputsLength !== 1) throw new Error('Internal error: a reveal given as hex spends only the commit output');
    const scure = toScureNetwork(network);
    reveal = {
      inputValues: [commit.outputs[commitVout].value],
      outputs: Array.from({ length: revealTx.outputsLength }, (_, i) => {
        const o = revealTx.getOutput(i);
        if (!o.script || o.amount === undefined) throw new Error(`Internal error: reveal output ${i} is incomplete`);
        const decoded = btc.OutScript.decode(o.script);
        const address = ['pkh', 'sh', 'wpkh', 'wsh', 'tr'].includes(decoded.type) ? btc.Address(scure).encode(decoded) : null;
        return { value: o.amount, script: hex.encode(o.script), address };
      }),
    };
  } else {
    throw new Error('Internal error: no reveal to follow');
  }
  const revealInputs = outpointsOf(revealTx);
  const commitInput = revealInputs.indexOf(`${built.commitTxid}:${commitVout}`);
  if (commitInput === -1) throw new Error('Internal error: the reveal does not spend the commit output');
  const commitInputs = outpointsOf(commitTx);
  return {
    chain: [{ tx: commit, next: { vout: commitVout, inputIndex: commitInput } }, { tx: reveal, next: null }],
    inputAt(outpoint) {
      const inCommit = commitInputs.indexOf(outpoint);
      if (inCommit !== -1) return { step: 0, inputIndex: inCommit };
      const inReveal = revealInputs.indexOf(outpoint);
      return inReveal !== -1 ? { step: 1, inputIndex: inReveal } : null;
    },
  };
}

/** The flow of a single built transaction (a mint): one step, its inputs found by outpoint. */
export function singleTxFlowOf(psbt: Uint8Array, network: Network): InscribeFlow {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  const inputs = outpointsOf(tx);
  return {
    chain: [{ tx: flowTxOfPsbt(psbt, network), next: null }],
    inputAt(outpoint) {
      const i = inputs.indexOf(outpoint);
      return i === -1 ? null : { step: 0, inputIndex: i };
    },
  };
}

/** Who receives what: the wallet's own scripts (home) and the scripts that are neither the wallet's nor the recipient's (the tip). */
export interface InscribeConsentContext {
  network: Network;
  /** The action the request is for: an inscribe puts a new inscription on a sat, a mint a new cat. */
  action: 'inscribe' | 'mint';
  /** Output scripts (hex) of the wallet's payment and ordinals addresses, from the wallet connection. */
  ownScripts: ReadonlySet<string>;
  /** Output scripts (hex) of outputs that go to someone other than the recipient: the tip. */
  otherScripts: ReadonlySet<string>;
}

function destinationOfEnd(flow: InscribeFlow, end: SatEnd, ctx: InscribeConsentContext): AssetDestination | 'home' {
  if (end.vout === null) return { kind: 'fee', vout: null, script: null, address: null };
  const output = flow.chain[end.step].tx.outputs[end.vout];
  if (ctx.ownScripts.has(output.script)) return 'home';
  // The vout alone does not say which transaction: each step's outputs are
  // numbered after those of the steps before it.
  const vout = flow.chain.slice(0, end.step).reduce((n, step) => n + step.tx.outputs.length, 0) + end.vout;
  return { kind: ctx.otherScripts.has(output.script) ? 'other' : 'recipient', vout, script: output.script, address: output.address };
}

/**
 * The request for what leaves with one action input in the built flow, null
 * when nothing leaves, 'underivable' when the coin carries runes, or may as
 * its content could not be read, and the transactions give them no derived
 * destination.
 */
export function inscribeConsentRequest(leaving: InscribeLeaving, flow: InscribeFlow, ctx: InscribeConsentContext): AssetConsentRequest | null | 'underivable' {
  const at = flow.inputAt(leaving.outpoint);
  if (!at) throw new Error(`Internal error: ${leaving.outpoint} is not an input of the built inscribe`);
  const endOf = (offset: bigint) => destinationOfEnd(flow, traceSat(flow.chain, at.step, at.inputIndex, offset), ctx);
  const items: AssetConsentItem[] = [];
  const onChosen = leaving.placed.filter((p) => p.onChosenSat);
  const carrying = ctx.action === 'mint' ? 'cat' : 'inscription';
  let reinscription: AssetConsentRequestInput['reinscription'] = null;
  const landing = landingDestination(leaving, flow, ctx);
  // What stays the wallet's own is no request: `inscribeLandingInfo` tells it.
  if (landing !== null && landing !== 'home') {
    if (ctx.action === 'inscribe' && onChosen.some((p) => p.kind === 'inscription')) {
      reinscription = { items: onChosen.map(placedAsset), destination: landing };
    } else {
      // A cat under a new inscription, an inscription under a new cat: it
      // leaves with the new one on its sat, and is not a reinscription.
      for (const p of onChosen) items.push(consentItem(placedAsset(p), landing, carrying));
    }
    // A rare sat on the landing sat leaves with the new one on it. A sat
    // source's chosen sat is the one the person picked to inscribe on; it
    // is told as information when it stays, never asked about.
    for (const r of leaving.rareSats) {
      if (r.onChosenSat && leaving.role !== 'sat-source') items.push(consentItem(rareSatAsset(r), landing, carrying));
    }
  }
  for (const p of leaving.placed) {
    if (p.onChosenSat) continue;
    const destination = endOf(p.offset);
    if (destination !== 'home') items.push(consentItem(placedAsset(p), destination));
  }
  for (const r of leaving.rareSats) {
    // With more on the coin than is listed, one statement speaks for all of them.
    if (r.onChosenSat || leaving.moreRareSats) continue;
    const destination = endOf(r.offset);
    if (destination !== 'home') items.push(consentItem(rareSatAsset(r), destination));
  }
  // Runes follow no sat. A coin that could not be read may carry some.
  const runesTo: Array<AssetDestination | 'home'> = [];
  if (leaving.runes.length > 0 || leaving.unchecked) {
    const end = runeEnd(flow, at.step);
    if (end === null) return 'underivable';
    const destination = destinationOfEnd(flow, end, ctx);
    runesTo.push(destination);
    if (destination !== 'home') for (const rune of leaving.runes) items.push(consentItem(runeAsset(rune), destination));
  }
  const satsTo = () => satEndsOfInput(flow.chain, at.step, at.inputIndex).map((end) => destinationOfEnd(flow, end, ctx));
  const unchecked = leaving.unchecked ? { destinations: distinctDestinations([...satsTo(), ...runesTo]), known: leaving.known, ...(leaving.onlyPlaceUnknown && leaving.known.length > 0 ? { onlyPlaceUnknown: true as const } : {}), ...(leaving.nothingLandsHere ? { nothingLandsHere: true as const } : {}), ...(leaving.unanswered ? { unanswered: true as const } : {}) } : null;
  const rareSatsLeaveTo = leaving.moreRareSats ? distinctDestinations(satsTo()) : [];
  const input = {
    network: ctx.network,
    action: ctx.action,
    role: leaving.role,
    outpoint: leaving.outpoint,
    reason: reinscription ? 'reinscription' : leaving.refusal.code,
    items,
    unchecked,
    moreRareSats: rareSatsLeaveTo.length > 0 ? { items: leaving.rareSats.map(rareSatAsset), destinations: rareSatsLeaveTo } : null,
    reinscription,
  };
  return needsConsent(input) ? assetConsentRequest(input) : null;
}

/**
 * Each destination once, in the order first reached, without home: the fee
 * of every transaction of the flow is one destination (the miner), any
 * other output one destination per output.
 */
function distinctDestinations(ends: ReadonlyArray<AssetDestination | 'home'>): AssetDestination[] {
  const seen = new Set<string>();
  const out: AssetDestination[] = [];
  for (const d of ends) {
    if (d === 'home') continue;
    const key = d.kind === 'fee' ? 'fee' : `${d.kind}:${d.vout}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/**
 * Where the landing sat of a leaving goes (the sat the new inscription or
 * cat lands on, with what already sits there): 'home', a destination, or
 * null when nothing sits on it. The landing sat always leaves with the new
 * inscription or cat; a trace into the fee is a defect of the build and
 * throws.
 */
function landingDestination(leaving: InscribeLeaving, flow: InscribeFlow, ctx: InscribeConsentContext): AssetDestination | 'home' | null {
  // The landing sat: where an asset on it sits, or the rare sat it is.
  const offset = leaving.placed.find((p) => p.onChosenSat)?.offset ?? leaving.rareSats.find((r) => r.onChosenSat)?.offset;
  if (offset === undefined) return null;
  const at = flow.inputAt(leaving.outpoint);
  if (!at) throw new Error(`Internal error: ${leaving.outpoint} is not an input of the built inscribe`);
  const destination = destinationOfEnd(flow, traceSat(flow.chain, at.step, at.inputIndex, offset), ctx);
  if (destination !== 'home' && destination.kind === 'fee') {
    throw new Error(`Internal error: the sat the new ${ctx.action === 'mint' ? 'cat' : 'inscription'} lands on in ${leaving.outpoint} ends in the fee`);
  }
  return destination;
}

/**
 * The rare sats on a coin, one entry per sat: the scan lists a sat once per
 * kind it has, and a sentence names that sat once, with every kind
 * (`rareSatGroupInSentence`). `landing` is the offset of the sat the new
 * inscription or cat goes onto, or null when nothing lands on this coin.
 */
function rareSatsBySat(
  entries: ReadonlyArray<{ sat: string; block: number; kind: string; offset: number }>,
  landing: bigint | null,
): InscribeLeaving['rareSats'] {
  const bySat = new Map<string, Array<{ sat: string; block: number; kind: string; offset: number }>>();
  for (const r of entries) bySat.set(r.sat, [...(bySat.get(r.sat) ?? []), r]);
  return [...bySat.values()].map((group) => ({
    text: rareSatGroupInSentence(group),
    offset: BigInt(group[0].offset),
    sat: group[0].sat,
    onChosenSat: landing !== null && BigInt(group[0].offset) === landing,
  }));
}

type PlacedAsset = InscribeLeaving['placed'][number];

/** `namedAssetOf` in the field names of `InscribeLeaving.placed`. */
function placedNames(a: CatUtxoAsset): Pick<PlacedAsset, 'kind' | 'id' | 'text' | 'link'> {
  const { kind, id, name, link } = namedAssetOf(a);
  return { kind, id, text: name, link };
}

const placedAsset = (p: Pick<PlacedAsset, 'kind' | 'id' | 'text' | 'link'>): NamedAsset => ({ kind: p.kind, id: p.id, name: p.text, link: p.link });
const rareSatAsset = (r: { text: string; sat: string }): NamedAsset => ({ kind: 'rare-sat', id: r.sat, name: r.text, link: { kind: 'sat', ref: r.sat } });
const runeAsset = (r: { name: string; text: string }): NamedAsset => ({ kind: 'rune', id: r.name, name: r.text, link: { kind: 'rune', ref: r.name } });

/** `shortName` with its asset, for `joinAssetNames`. */
function shortNamed(p: PlacedAsset): AssetMention {
  return { name: shortName(p), asset: placedAsset(p) };
}

const rareSatMention = (r: { text: string; sat: string }): AssetMention => ({ name: r.text, asset: rareSatAsset(r) });

/**
 * The information lines for what the new inscription or cat lands on where
 * that sat stays the wallet's own: a reinscription, an inscription on the
 * sat of a cat, a cat on the sat of an inscription. Nothing leaves, so
 * nothing is confirmed; the lines are never a gate. One per leaving that
 * has something on its landing sat, each with the assets behind its counts.
 */
export function inscribeLandingInfo(
  leavings: ReadonlyArray<InscribeLeaving>,
  flow: InscribeFlow,
  ctx: InscribeConsentContext,
  chosenRareSat: ChosenRareSat | null,
): ToldSentence[] {
  const lines: ToldSentence[] = [];
  for (const leaving of leavings) {
    const landing = landingDestination(leaving, flow, ctx);
    if (landing === null) continue;
    const rare = leaving.rareSats.filter((r) => r.onChosenSat).map((r) => r.text).join(' and ');
    if (landing !== 'home') {
      // A sat source's chosen rare sat goes with the new inscription; it was
      // picked for that, so it is told, and what else sits on it is asked.
      if (leaving.role === 'sat-source' && rare) lines.push(chosenSatLeaves(rare, landing));
      continue;
    }
    const onChosen = leaving.placed.filter((p) => p.onChosenSat);
    const names = joinAssetNames(onChosen.map(shortNamed));
    // The second time a sentence says the names, their list is already beside the first.
    const again = names.text;
    const many = onChosen.length > 1;
    // The rare sat the landing sat is, said once beside what else sits there.
    const alsoRare = rare ? `, which is also ${rare}` : '';
    if (ctx.action === 'inscribe' && onChosen.some((p) => p.kind === 'inscription')) {
      lines.push(tell`The new inscription is inscribed on a sat that already carries ${names}${alsoRare}. ${many ? 'All' : 'Both'} stay yours.`);
      continue;
    }
    const made = ctx.action === 'mint' ? 'The new cat is minted' : 'The new inscription is inscribed';
    const what = ctx.action === 'mint' ? 'the new cat' : 'the new inscription';
    if (onChosen.length === 0) {
      lines.push(tell`${made} on ${rare}. The rare sat is not lost: it stays yours and now carries ${what}.`);
      continue;
    }
    if (rare && onChosen.every((p) => p.kind === 'cat')) {
      lines.push(tell`${made} on the sat of ${names}${alsoRare}. ${again} and the rare sat are not lost: they stay yours and the sat now also carries ${what}.`);
      continue;
    }
    if (rare) {
      lines.push(tell`${made} on the sat of ${names}${alsoRare}. Neither is lost: both stay yours, and the sat now also carries ${what}.`);
      continue;
    }
    // An inscription is named once; a cat keeps its number in both sentences.
    const subject = onChosen.every((p) => p.kind === 'cat') ? `${again} ${many ? 'are' : 'is'} not lost:` : `${many ? 'They are' : 'It is'} not lost:`;
    lines.push(tell`${made} on the sat of ${names}. ${subject} ${many ? 'they stay yours and now also carry' : 'it stays yours and now also carries'} ${what}.`);
  }
  // A chosen rare sat on a coin that carries nothing else has no leaving.
  if (chosenRareSat && !leavings.some((l) => l.outpoint === chosenRareSat.outpoint)) {
    const at = flow.inputAt(chosenRareSat.outpoint);
    if (!at) throw new Error(`Internal error: ${chosenRareSat.outpoint} is not an input of the built inscribe`);
    const destination = destinationOfEnd(flow, traceSat(flow.chain, at.step, at.inputIndex, chosenRareSat.offset), ctx);
    lines.push(destination === 'home'
      ? tell`The new inscription is inscribed on ${chosenRareSat.text}. The rare sat is not lost: it stays yours and now carries the new inscription.`
      : chosenSatLeaves(chosenRareSat.text, destination));
  }
  return lines.map((line) => formatTold(line, keepNumbersOnOneLine));
}

/** The chosen rare sat going to someone else with the new inscription: said, with the full address. */
function chosenSatLeaves(rare: string, destination: AssetDestination): ToldSentence {
  return tell`The new inscription is inscribed on ${rare} you picked, which goes to ${destinationPhrase(destination)} with it.`;
}

/** "The coin paying for this mint carries …, some of which can leave your wallet with this transaction."; null when the request names nothing that leaves. */
function carriesSentence(request: AssetConsentRequest): ToldSentence | null {
  const { lead } = fundingCarries(request);
  return lead && formatTold(tell`${lead}.`, keepNumbersOnOneLine);
}

/**
 * The landing check's answer for one coin, from the refusal it threw: a
 * checkbox lifts it when it carries requests (`confirm`), nothing does
 * otherwise (`hard`). Any other failure of the check is `hard` too: the coin
 * is never taken on an answer nobody got. `fates` when the build was followed.
 */
export function landingRefusalOf(err: unknown): LandingRefusal & { fates?: LandingFates } {
  if (err instanceof InscribeInputError) {
    const fates = (err.details as { landingFates?: LandingFates }).landingFates;
    const requests = consentRequestsOf(err);
    const open = requests.find((r) => r.role === 'funding' && r.statementDetails.some((s) => s.counts.some((c) => !c.complete)));
    return {
      code: err.code, userMessage: err.userMessage, userMessageCounts: err.userMessageCounts, kind: requests.length > 0 ? 'confirm' : 'hard',
      ...(open ? { openCount: { sentence: carriesSentence(open) } } : {}), ...(fates ? { fates } : {}),
    };
  }
  return { code: LANDING_CHECK_FAILED, userMessage: err instanceof Error ? err.message : String(err), userMessageCounts: [], kind: 'hard' };
}

/**
 * What `inscribeLandingInfo` tells about the funding coin, as ids: the
 * inscriptions and cats on its landing sat when that sat stays the
 * wallet's own. Empty lists otherwise (nothing on it, or it leaves).
 */
export function inscribeLandingCovered(leavings: ReadonlyArray<InscribeLeaving>, flow: InscribeFlow, ctx: InscribeConsentContext): LandingCovered {
  const covered: LandingCovered = { inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] };
  for (const leaving of leavings) {
    if (leaving.role !== 'funding' || leaving.unchecked) continue;
    const at = flow.inputAt(leaving.outpoint);
    if (!at) continue;
    const endOf = (offset: bigint) => destinationOfEnd(flow, traceSat(flow.chain, at.step, at.inputIndex, offset), ctx);
    const landing = landingDestination(leaving, flow, ctx);
    // Named by an information line (the landing sat at home) or a statement
    // (the landing sat leaving, anything else leaving the wallet): out of the
    // notice. What returns home as change stays in it.
    const named = (onLanding: boolean, offset: bigint) => onLanding || endOf(offset) !== 'home';
    for (const p of leaving.placed) {
      if (named(p.onChosenSat && landing !== null, p.offset)) (p.kind === 'cat' ? covered.catIds : covered.inscriptionIds).push(p.id);
    }
    for (const r of leaving.rareSats) if (named(r.onChosenSat && landing !== null, r.offset)) covered.rareSats.push(r.sat);
    if (leaving.runes.length > 0) {
      const end = runeEnd(flow, at.step);
      if (end !== null && destinationOfEnd(flow, end, ctx) !== 'home') {
        for (const rune of leaving.runes) covered.runeNames.push(rune.name);
      }
    }
  }
  return covered;
}

const noAssets = () => ({ inscriptionIds: [], catIds: [], rareSats: [], runeNames: [] });
const noFates = (): LandingFates => ({ stays: noAssets(), leaves: noAssets() });

/** The answer for a build nothing lands on and nothing leaves with: the funding coin was read and carries nothing. */
export const nothingLands = (): ConsentedLanding => ({ requests: [], ...landingInfoFields([]), landingCovered: noAssets(), landingFates: noFates() });

/**
 * Where every asset on the funding coin goes in this build, by id. A coin
 * whose content could not be read names nothing: nothing on it was followed.
 */
export function inscribeLandingFates(leavings: ReadonlyArray<InscribeLeaving>, flow: InscribeFlow, ctx: InscribeConsentContext): LandingFates {
  const fates = noFates();
  for (const leaving of leavings) {
    if (leaving.role !== 'funding' || leaving.unchecked) continue;
    const at = flow.inputAt(leaving.outpoint);
    if (!at) continue;
    const of = (end: SatEnd) => (destinationOfEnd(flow, end, ctx) === 'home' ? fates.stays : fates.leaves);
    const ofSat = (offset: bigint) => of(traceSat(flow.chain, at.step, at.inputIndex, offset));
    for (const p of leaving.placed) (p.kind === 'cat' ? ofSat(p.offset).catIds : ofSat(p.offset).inscriptionIds).push(p.id);
    for (const r of leaving.rareSats) ofSat(r.offset).rareSats.push(r.sat);
    const end = runeEnd(flow, at.step);
    if (end !== null) for (const rune of leaving.runes) of(end).runeNames.push(rune.name);
  }
  return fates;
}

/** Runes on an input of `step` go to its first non-OP_RETURN output, and on through the commit output into the reveal. */
function runeEnd(flow: InscribeFlow, step: number): SatEnd | null {
  const vout = runeDestinationVout(flow.chain[step].tx);
  if (vout === null) return null;
  const next = flow.chain[step].next;
  if (next && vout === next.vout) return runeEnd(flow, step + 1);
  return { step, vout };
}

/**
 * Throws unless what leaves with every action input is confirmed in
 * `consents`. The error is the refusal of the first unconfirmed coin and
 * carries every request (`consentRequestsOf`), so a page shows one checkbox
 * per request at once, and the information lines (`landingInfoOf`), so what
 * stays the wallet's own is told before the person decides. Returns the
 * requests, for the result to carry.
 */
export function assertInscribeConsented(
  leavings: ReadonlyArray<InscribeLeaving>,
  flow: InscribeFlow,
  ctx: InscribeConsentContext,
  chosenRareSat: ChosenRareSat | null,
  consents: ReadonlyArray<AssetConsent> | undefined,
): AssetConsentRequest[] {
  const requests: AssetConsentRequest[] = [];
  let firstUnconfirmed: InscribeLeaving | null = null;
  let unconfirmedRequest: AssetConsentRequest | null = null;
  for (const leaving of leavings) {
    const request = inscribeConsentRequest(leaving, flow, ctx);
    if (request === 'underivable') throw leaving.refusal;
    if (request === null) continue;
    requests.push(request);
    if (!firstUnconfirmed && !consentGiven(request, consents)) {
      firstUnconfirmed = leaving;
      unconfirmedRequest = request;
    }
  }
  if (firstUnconfirmed) {
    const r = firstUnconfirmed.refusal;
    const carried = { consentRequests: requests, landingInfo: inscribeLandingInfo(leavings, flow, ctx, chosenRareSat), landingFates: inscribeLandingFates(leavings, flow, ctx) };
    // A confirmation that matches none of the requests was given for one that
    // has since changed: said as such, with no cause guessed.
    const stale = consentStaleOf(requests, consents);
    const fundingRequest = firstUnconfirmed.role === 'funding' && !firstUnconfirmed.unchecked ? unconfirmedRequest : null;
    const told = fundingRequest ? fundingRefusalTexts(firstUnconfirmed, fundingRequest, ctx) : { message: r.message, sentence: sentenceOf(r) };
    // Nothing on the landing sat is asked about: what leaves sits elsewhere on the coin.
    const code = fundingRequest && !landingAsked(fundingRequest) ? 'funding-assets-leave' : r.code;
    if (stale) {
      throw new InscribeInputError(
        stale.code,
        `${told.message}; a confirmation given matches no current request`,
        stale.userMessage,
        { ...r.details, ...carried, refusedCode: code },
      );
    }
    throw new InscribeInputError(code, told.message, told.sentence, { ...r.details, ...carried });
  }
  return requests;
}

/** The sentence of a refusal with the assets behind its counts, to be said again. */
const sentenceOf = (r: InscribeInputError): ToldSentence => ({ text: r.userMessage, counts: r.userMessageCounts });

/** Whether a request asks about the landing sat: a reinscription, or something leaving with the new inscription or cat on its sat. */
function landingAsked(request: AssetConsentRequest): boolean {
  return request.reinscription !== null || request.items.some((i) => i.carrying !== undefined);
}

/**
 * The sentence above the boxes for the funding coin, from what its request
 * names: what sits on the landing sat and leaves with the new inscription or
 * cat, and what leaves the wallet from elsewhere on the coin. Where each goes
 * is said by the statements below it. `message` says the same with full names
 * and without the way to confirm, for a log and for an agent.
 */
function fundingRefusalTexts(leaving: InscribeLeaving, request: AssetConsentRequest, ctx: InscribeConsentContext): { message: string; sentence: ToldSentence } {
  const subject = ctx.action === 'mint' ? 'cat' : 'inscription';
  const { landing, away, moreRare, lead } = fundingCarries(request);
  const fullNames = (mentions: AssetMention[]) => joinAssetNames(mentions.map((m) => ({ ...m, name: m.asset.name }))).text;
  const facts = [
    ...(landing.length > 0 ? [`${fullNames(landing)} on the sat the new ${subject} goes onto`] : []),
    ...(away.length > 0 ? [`${fullNames(away)}, leaving the wallet with this transaction`] : []),
    ...(moreRare ? [`${moreRare.text}, some of which can leave the wallet with this transaction`] : []),
  ];
  const message = facts.length > 0 ? `funding ${leaving.outpoint}: carries ${facts.join(', and ')}, unconfirmed` : leaving.refusal.message;
  const several = landing.length + away.length > 1 || moreRare !== null;
  if (lead) return { message, sentence: tell`${lead}. Confirm ${several ? 'them' : 'it'} below to use this coin.` };
  return { message, sentence: sentenceOf(leaving.refusal) };
}

/** The requests an inscribe refusal carries (every one of the action), or an empty list. */
export function consentRequestsOf(err: InscribeInputError): AssetConsentRequest[] {
  return (err.details as { consentRequests?: AssetConsentRequest[] }).consentRequests ?? [];
}

/** The information lines an inscribe or mint refusal carries beside its requests; empty when it asks for nothing. */
export function landingInfoOf(err: InscribeInputError): LandingInfoFields {
  return landingInfoFields((err.details as { landingInfo?: ToldSentence[] }).landingInfo ?? []);
}

/** A build whose leavings are all confirmed: its requests, its information lines and what those name. */
export interface ConsentedLanding extends LandingInfoFields {
  requests: AssetConsentRequest[];
  /** Absent when the funding coin could not be read: nothing on it was followed, so nothing may be said to stay. */
  landingCovered?: LandingCovered;
  landingFates: LandingFates;
}

/** `assertInscribeConsented` on the built flow, with what stays the wallet's own told as information. */
export function consentedLanding(
  leavings: ReadonlyArray<InscribeLeaving>,
  flow: InscribeFlow,
  ctx: InscribeConsentContext,
  chosenRareSat: ChosenRareSat | null,
  consents: ReadonlyArray<AssetConsent> | undefined,
): ConsentedLanding {
  return {
    requests: assertInscribeConsented(leavings, flow, ctx, chosenRareSat, consents),
    ...landingInfoFields(inscribeLandingInfo(leavings, flow, ctx, chosenRareSat)),
    ...(leavings.some((l) => l.role === 'funding' && l.unchecked) ? {} : { landingCovered: inscribeLandingCovered(leavings, flow, ctx) }),
    landingFates: inscribeLandingFates(leavings, flow, ctx),
  };
}

/** The rare sat a sat source was chosen for: its coin, its offset, and how a sentence names it. */
export interface ChosenRareSat {
  outpoint: string;
  offset: bigint;
  text: string;
}

/** What the action inputs carry: what leaves with each, and the rare sat a sat source was chosen for. */
export interface ActionInputsRead {
  leavings: InscribeLeaving[];
  /** Null when there is no sat source or its chosen sat is not rare. Never a refusal: it is told, not asked. */
  chosenRareSat: ChosenRareSat | null;
}

/**
 * Scan every action input; refuse what no confirmation lifts, and return
 * what leaves with each consentable one (`sat-source`, `satpoint`,
 * `padding`). A `parent` keeps its own rule, and its coin is also read for
 * whether a transaction already spends it: the reveal spends that coin, and
 * ord names it until the spending transaction is in a block. The coins are
 * read one after the other, and an index that falls silent is waited for once
 * (`watchingForSilence`): the coins left over are then unchecked.
 */
export async function readActionInputs(
  scan: ContentScanPort,
  catUtxoContent: CatUtxoContentPort,
  expected: ReadonlyArray<ActionInputExpectation>,
): Promise<ActionInputsRead> {
  expected.forEach(assertNotOwnSpend);
  const brokeOffLater = new Set<string>();
  const answers = await scanActionInputs({
    classify: (outpoint) => scan.classify(outpoint).catch((err: unknown) => {
      if (hadFoundSomething(err)) brokeOffLater.add(outpoint);
      throw err;
    }),
  }, expected);
  const { port } = watchingForSilence(catUtxoContent);
  const leavings: InscribeLeaving[] = [];
  let chosenRareSat: ChosenRareSat | null = null;
  for (const [i, e] of expected.entries()) {
    const scanned = answers[i];
    const chosenEntries = e.role === 'sat-source' && scanned !== 'failed'
      ? (classificationAssets(scanned)?.rareSats ?? []).filter((r) => r.offset === e.offset)
      : [];
    if (chosenEntries.length > 0) {
      chosenRareSat = { outpoint: `${e.txid}:${e.vout}`, offset: BigInt(e.offset), text: rareSatGroupInSentence(chosenEntries) };
    }
    const verdict = judgeActionInput(e, scanned);
    if (e.role === 'parent') {
      await assertParentSpendable(e, verdict, port);
      continue;
    }
    if (verdict.ok) continue;
    if (verdict.reason === 'parent-missing') {
      assertActionInput(e, verdict);
      continue;
    }
    const refusal = refusalOf(e, verdict);
    const read = await readInscribeLeaving({ ...e, role: e.role }, refusal, verdict.reason === 'carries-assets' ? verdict.others : null, chosenEntries, port);
    if (read instanceof InscribeInputError) throw read;
    leavings.push(scanned === 'failed' && !brokeOffLater.has(`${e.txid}:${e.vout}`) ? { ...read, unanswered: true } : read);
  }
  return { leavings, chosenRareSat };
}

/**
 * Refuses a parent that cannot be spent: its coin is already spent, what the
 * coin holds is unknown, or its spending could not be read. Only a spender
 * still in the mempool is told as a move under way; after a block the parent
 * is somewhere else, and this coin is the wrong one.
 */
async function assertParentSpendable(e: ActionInputExpectation, verdict: ActionInputVerdict, port: CatUtxoContentPort): Promise<void> {
  const outpoint = `${e.txid}:${e.vout}`;
  const content = await port.inspectCatUtxo(outpoint).catch(() => null);
  if (content?.spent && content.spentInMempool) {
    throw new InscribeInputError('outpoint-spent', `parent ${outpoint}: already spent`, OUTPOINT_SPENT_SENTENCES.parent, { role: 'parent', outpoint });
  }
  assertActionInput(e, content?.spent ? { ok: false, reason: 'parent-missing' } : verdict);
  if (content === null) throw parentUncheckedError(outpoint);
}

/** The error `assertActionInput` throws for this verdict, as a value. */
function refusalOf(e: ActionInputExpectation, verdict: ActionInputVerdict): InscribeInputError {
  try {
    assertActionInput(e, verdict);
  } catch (err) {
    if (err instanceof InscribeInputError) return err;
    throw err;
  }
  throw new Error('Internal error: a refused action input did not refuse');
}

/**
 * Who counts as the wallet and who as someone else in a built inscribe:
 * home is the payment address and the address of every coin the action
 * spends for its own sake (the wallet signs for it, so it is the wallet's);
 * the tip goes to someone else; every other output is the recipient.
 */
export function inscribeConsentContext(args: {
  network: Network;
  /** What the action puts on a sat: an inscribe a new inscription, a mint a new cat. */
  action: 'inscribe' | 'mint';
  paymentAddress: string;
  /**
   * The wallet's other addresses (its ordinals address): what goes there
   * stays the wallet's own, like what goes to the payment address. Empty
   * when unknown; a sat sent there is then named as going to the recipient.
   * Only from the wallet connection, never from a request or user input:
   * every address here suppresses a confirmation.
   */
  ownAddresses: ReadonlyArray<string>;
  spentCoinScripts: ReadonlyArray<Uint8Array>;
  tipAddress: string | null;
}): InscribeConsentContext {
  return {
    network: args.network,
    action: args.action,
    ownScripts: new Set([
      scriptHexOf(args.paymentAddress, args.network),
      ...args.ownAddresses.map((a) => scriptHexOf(a, args.network)),
      ...args.spentCoinScripts.map((s) => hex.encode(s)),
    ]),
    otherScripts: new Set(args.tipAddress ? [scriptHexOf(args.tipAddress, args.network)] : []),
  };
}

/**
 * What the funding coin already carries on the sat a new inscription (or a
 * new cat) lands on: without a chosen sat that is the funding coin's first
 * sat, with one chosen inside it the sat at that offset, and null when the
 * new inscription goes onto another coin. Where that sat
 * goes decides the answer (`inscribeConsentRequest`, `inscribeLandingInfo`):
 * the wallet's own address is information, anywhere else a confirmation.
 * Everything elsewhere on the coin is followed the same way. Null when the
 * coin is clean or carries nothing; a coin whose content could not be read, or
 * whose read misses something the scan named, is unchecked, confirmed, since
 * nothing says where its content goes. Refused outright: an asset without a position, and a cat
 * under a new cat (how cat21-ord counts a second cat on one sat is not
 * settled).
 */
export async function readFundingLanding(
  funding: { txid: string; vout: number; bucket?: string; assets?: UtxoAssetDetail },
  satOffset: number | null,
  action: 'inscribe' | 'mint',
  port: CatUtxoContentPort,
): Promise<InscribeLeaving | null> {
  if (funding.bucket === 'clean') return null;
  const outpoint = `${funding.txid}:${funding.vout}`;
  const subject = action === 'mint' ? 'cat' : 'inscription';
  const paying = action === 'mint' ? 'this mint' : 'this inscription';
  // The log line names full ids; the sentence names them as the notice does.
  const refusal = (what: string, userWhat: string | ToldSentence = what) => new InscribeInputError(
    'funding-sat-unconfirmed',
    `funding ${outpoint}: ${what} on the sat the new ${subject} goes onto, unconfirmed`,
    tell`The coin paying for ${paying} ${userWhat} on the sat the new ${subject} goes onto. Confirm it below to use this coin.`,
    { role: 'funding', outpoint },
  );
  const elsewhere = satOffset === null ? { nothingLandsHere: true as const } : {};
  const uncheckedElsewhere = () => new InscribeInputError(
    'funding-sat-unconfirmed',
    `funding ${outpoint}: contents could not be checked, unconfirmed`,
    `The contents of the coin paying for ${paying} could not be checked. Confirm it below to use this coin.`,
    { role: 'funding', outpoint },
  );
  // What the scan named on the coin, when it did: then only the sat it sits on is unknown.
  const scanned = funding.bucket === 'assets' && funding.assets ? funding.assets : null;
  const landing = satOffset === null ? null : BigInt(satOffset);
  const unchecked = (read: CatUtxoContent | null): InscribeLeaving => {
    const { assets, ...found } = foundOn(funding.assets ?? null, read, landing);
    const knownFull = assets.map((a) => namedAssetOf(a));
    return knownFull.length > 0 ? {
      role: 'funding', outpoint, placed: [], ...found, unchecked: true, known: knownFull, ...elsewhere,
      refusal: new InscribeInputError(
        'funding-sat-position-unknown',
        `funding ${outpoint}: carries ${knownFull.map((k) => k.name).join(' and ')}, the sat it sits on could not be read, unconfirmed`,
        tell`The coin paying for ${paying} carries ${joinAssetNames(assets.map(mentionOf))}, but on which of its sats could not be checked. Confirm it below to use this coin.`,
        { role: 'funding', outpoint },
      ),
    }
    : { role: 'funding', outpoint, refusal: satOffset === null ? uncheckedElsewhere() : refusal('could not be checked for what sits'), placed: [], ...found, unchecked: true, known: [], ...elsewhere };
  };
  // A scan that found something, named or not, already said more than that the coin could not be read.
  const unanswered = funding.bucket !== 'assets' && !funding.assets ? { unanswered: true as const } : {};
  let content;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch (err) {
    // Nothing says the sat is free: confirmed as unchecked, never assumed clean.
    return { ...unchecked(partContents.of(err, outpoint)), ...(hadFoundSomething(err) ? {} : unanswered) };
  }
  if (!content.indexed) return { ...unchecked(content), ...(saysNothing(content) ? unanswered : {}) };
  // A coin already spent is never used: nothing on it is read further.
  if (content.spent) {
    throw new InscribeInputError('outpoint-spent', `funding ${outpoint}: already spent`, OUTPOINT_SPENT_SENTENCES.funding, { role: 'funding', outpoint });
  }
  const unplaced = content.assets.filter((a) => a.satpoint === null);
  // Inscriptions /output lists that the index cannot find by id: the index
  // contradicts itself for now, which is said as such.
  if (unplaced.length > 0 && unplaced.every((a) => a.kind === 'inscription' && a.notFound)) {
    const ids = unplaced.map((a) => (a.kind === 'inscription' ? a.inscriptionId : '')).join(', ');
    const names = joinAssetNames(unplaced.map(mentionOf));
    throw new InscribeInputError(
      'funding-inscription-not-found',
      `funding ${outpoint}: inscription ${ids} listed on the output, not found by id, refused`,
      tell`The coin paying for ${paying} carries ${names}, but the index cannot find ${unplaced.length > 1 ? 'them' : 'it'} right now, so the coin is not used. Try again in a moment.`,
      { role: 'funding', outpoint },
    );
  }
  if (unplaced.length > 0) {
    // An asset without a position may sit on the very sat the new one goes
    // onto, and nothing could say where it goes: no confirmation lifts that.
    const names = joinAssetNames(unplaced.map(mentionOf));
    // A cat known by nothing but its kind reads as its own clause; a named asset takes a relative one.
    const unnamed = unplaced.length === 1 && unplaced[0].kind === 'cat' && unplaced[0].number === null && unplaced[0].sat === null;
    const noPosition = unplaced.length > 1 ? 'which have no position on the coin' : unnamed ? 'and it has no position on the coin' : 'which has no position on the coin';
    throw new InscribeInputError(
      'funding-sat-unconfirmed',
      `funding ${outpoint}: ${unplaced.map(catUtxoAssetLabel).join(' and ')} has no position on it, refused`,
      tell`The coin paying for ${paying} carries ${names}, ${noPosition}, so it is not used.`,
      { role: 'funding', outpoint },
    );
  }
  // Every asset on the coin, each where it sits: the build decides where each
  // one goes (`inscribeConsentRequest`), the landing sat is marked.
  const placed = content.assets.map((a) => {
    const offset = BigInt(satpointOffset(a.satpoint));
    return { ...placedNames(a), offset, onChosenSat: landing !== null && offset === landing };
  });
  // Every rare sat the scan names, the one at the landing offset being that sat itself.
  const rareSats = rareSatsBySat(funding.assets?.rareSats ?? [], landing);
  const runes = content.runeNames.map((name) => ({ name, text: runeLine(name, content.runeBalances) }));
  const moreRareSats = funding.assets ? unlistedRareSats(funding.assets) : false;
  const onLanding = placed.filter((p) => p.onChosenSat);
  const texts = [...onLanding.map((p) => p.text), ...rareSats.filter((r) => r.onChosenSat).map((r) => r.text)];
  const cats = onLanding.filter((p) => p.kind === 'cat');
  if (action === 'mint' && cats.length > 0) {
    throw new InscribeInputError(
      'funding-sat-unconfirmed',
      `funding ${outpoint}: ${cats.map((c) => c.text).join(' and ')} on the sat the new cat goes onto, refused`,
      tell`The coin paying for this mint carries ${joinAssetNames(cats.map(shortNamed))} on the sat the new cat goes onto, so it is not used.`,
      { role: 'funding', outpoint },
    );
  }
  // Something the scan named and the read misses has no position and so no destination. Asked after
  // the refusals above, which no confirmation lifts.
  const read = new Set<string>(content.assets.map((a) => (a.kind === 'cat' ? a.catId : a.inscriptionId)));
  const missing = scanned !== null && (
    [...scanned.inscriptionIds, ...scanned.catIds].some((id) => !read.has(id)) || scanned.runeNames.some((name) => !content.runeNames.includes(name))
  );
  if (missing) return unchecked(content);
  if (placed.length === 0 && rareSats.length === 0 && !moreRareSats && runes.length === 0) return null;
  return {
    role: 'funding',
    outpoint,
    // The sentence for the person is told from the request once the build is
    // known (`fundingRefusalTexts`); this one names the landing sat.
    refusal: refusal(
      `carries ${texts.join(' and ') || 'assets'}`,
      tell`carries ${joinAssetNames([...onLanding.map(shortNamed), ...rareSats.filter((r) => r.onChosenSat).map(rareSatMention)])}`,
    ),
    placed,
    rareSats,
    moreRareSats,
    runes,
    unchecked: false,
    known: [],
  };
}
