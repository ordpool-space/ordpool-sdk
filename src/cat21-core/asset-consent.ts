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

import type { Network } from '../network.js';

/** The action that would move the coin. */
export type AssetConsentAction = 'inscribe' | 'transfer' | 'bid' | 'accept-bid';

/** Which coin of the action: the cat coin of a transfer, the seller's coin of a bid, an inscribe input. */
export type AssetConsentRole = 'cat-utxo' | 'seller-utxo' | 'sat-source' | 'satpoint' | 'padding';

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
  /** The output's address, for an `other` destination's statement; null when it has none. */
  address: string | null;
}

/** One named asset that leaves, and where to. */
export interface AssetConsentItem {
  /** The asset as a person reads it: "Cat #12", "Inscription <id>", "UNCOMMON•GOODS 1 000". */
  text: string;
  destination: AssetDestination;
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
  /** Set when the coin's content could not be checked: every destination its sats go to. Null otherwise. */
  unchecked: { destinations: AssetDestination[] } | null;
  /** The sentences to confirm, one per item, then one for unchecked content. Shown word for word. */
  statements: string[];
  /** Binds a confirmation to this request; see the module doc. */
  token: string;
}

/** A confirmation of one request. */
export interface AssetConsent {
  token: string;
}

/** The fields a request is computed from. */
export type AssetConsentRequestInput = Omit<AssetConsentRequest, 'statements' | 'token'>;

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

function destinationPhrase(d: AssetDestination): string {
  switch (d.kind) {
    case 'recipient': return 'the recipient';
    case 'buyer': return 'the buyer';
    case 'fee': return 'the miner as fee, where it is lost';
    case 'other': return d.address ? `an address that is not yours (${d.address})` : `an output that is not yours (output ${d.vout})`;
  }
}

function itemStatement(item: AssetConsentItem): string {
  if (item.destination.kind === 'fee') return `I know that ${item.text} goes to the miner as fee and is lost.`;
  return `I know that ${item.text} goes to ${destinationPhrase(item.destination)}.`;
}

function uncheckedStatement(destinations: readonly AssetDestination[]): string {
  const phrases = destinations.map(destinationPhrase);
  const list = phrases.length <= 1 ? (phrases[0] ?? '') : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`;
  return `I know that the contents of this coin could not be checked, and whatever is on it goes to ${list}.`;
}

/** The request with its statements and token. */
export function assetConsentRequest(input: AssetConsentRequestInput): AssetConsentRequest {
  const statements = [
    ...input.items.map(itemStatement),
    ...(input.unchecked ? [uncheckedStatement(input.unchecked.destinations)] : []),
  ];
  return { ...input, statements, token: assetConsentToken(input) };
}

/** True when the request needs a confirmation at all: something leaves, or unknown content leaves. */
export function needsConsent(input: Pick<AssetConsentRequestInput, 'items' | 'unchecked'>): boolean {
  return input.items.length > 0 || (input.unchecked !== null && input.unchecked.destinations.length > 0);
}

function destinationKey(d: AssetDestination): [string, number | null, string | null] {
  return [d.kind, d.vout, d.script];
}

/** sha256 (hex) over the canonical JSON of what the request binds. */
export function assetConsentToken(input: AssetConsentRequestInput): string {
  const canonical = JSON.stringify([
    'ordpool-sdk/asset-consent/1',
    input.network,
    input.action,
    input.role,
    input.outpoint,
    input.reason,
    input.items.map((i) => [i.text, destinationKey(i.destination)]),
    input.unchecked ? input.unchecked.destinations.map(destinationKey) : null,
  ]);
  return bytesToHex(sha256(utf8ToBytes(canonical)));
}

/** True when `consents` holds this request's token. */
export function consentGiven(request: Pick<AssetConsentRequest, 'token'>, consents: ReadonlyArray<AssetConsent> | undefined): boolean {
  return (consents ?? []).some((c) => c.token === request.token);
}
