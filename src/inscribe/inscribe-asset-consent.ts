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
  assetConsentRequest, consentGiven, needsConsent, runeDestinationVout, satEndsOfInput, traceSat,
  type AssetConsent, type AssetConsentItem, type AssetConsentRequest, type AssetDestination, type FlowStep, type FlowTx, type SatEnd,
} from '../cat21-core/asset-consent.js';
import { flowTxOfPsbt, scriptHexOf } from '../cat21-core/asset-consent-psbt.js';
import { catUtxoAssetLabel, runeLine, satpointOffset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { coinAssetLines } from '../cat21-fee/coin-card.js';
import { toScureNetwork, type Network } from '../network.js';
import { assertActionInput, judgeActionInput, scanActionInputs, type ActionInputExpectation, type ActionInputVerdict } from './action-input-check.js';
import { InscribeInputError } from './inscribe-errors.js';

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
  /** Named inscriptions and cats with their offset in the coin; `onChosenSat` for an inscription on the chosen sat. */
  placed: Array<{ text: string; offset: bigint; onChosenSat: boolean }>;
  /** Rare sats other than the chosen one, with their offset. */
  rareSats: Array<{ text: string; offset: bigint }>;
  /** One line per rune on the coin; empty when none. */
  runes: string[];
  /** True when the content could not be checked: the whole coin is named as unchecked. */
  unchecked: boolean;
}

/**
 * What leaves with a refused action input, or the refusal itself when no
 * confirmation lifts it. `verdictDetail` is the scan's detail for a
 * `carries-assets` refusal, null for an unchecked one.
 */
export async function readInscribeLeaving(
  expected: ActionInputExpectation & { role: ConsentableActionInputRole },
  refusal: InscribeInputError,
  verdictDetail: UtxoAssetDetail | null,
  port: CatUtxoContentPort,
): Promise<InscribeLeaving | InscribeInputError> {
  const outpoint = `${expected.txid}:${expected.vout}`;
  const base = { role: expected.role, outpoint, refusal, placed: [], rareSats: [], runes: [] };
  if (!verdictDetail) return { ...base, unchecked: true };
  let content;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch {
    // The positions could not be read: the coin is unchecked, which a
    // confirmation names as such. Nothing is assumed about it.
    return { ...base, unchecked: true };
  }
  if (!content.indexed) return { ...base, unchecked: true };
  if (content.assets.some((a) => a.satpoint === null)) return refusal;
  // Every inscription and cat the scan named must be placed by the read; one
  // the read misses has no position and so no destination.
  const read = new Set<string>(content.assets.map((a) => (a.kind === 'cat' ? a.catId : a.inscriptionId)));
  const missing = [...verdictDetail.inscriptionIds, ...verdictDetail.catIds].some((id) => !read.has(id));
  if (missing) return { ...base, unchecked: true };
  const chosen = BigInt(expected.offset);
  const placed = content.assets.map((a) => {
    const offset = BigInt(satpointOffset(a.satpoint));
    const label = catUtxoAssetLabel(a);
    return { text: label.charAt(0).toUpperCase() + label.slice(1), offset, onChosenSat: a.kind === 'inscription' && expected.role !== 'padding' && offset === chosen };
  });
  const rareSats = verdictDetail.rareSats.map((r) => ({
    text: coinAssetLines({ ...verdictDetail, inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [r], incomplete: false })[0]?.text ?? `Rare sat ${r.sat}`,
    offset: BigInt(r.offset),
  }));
  const runes = verdictDetail.runeNames.map((name) => runeLine(name, verdictDetail.runeBalances));
  return { ...base, placed, rareSats, runes, unchecked: false };
}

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
 * when nothing leaves, 'underivable' when runes leave and the transactions
 * give them no derived destination.
 */
export function inscribeConsentRequest(leaving: InscribeLeaving, flow: InscribeFlow, ctx: InscribeConsentContext): AssetConsentRequest | null | 'underivable' {
  const at = flow.inputAt(leaving.outpoint);
  if (!at) throw new Error(`Internal error: ${leaving.outpoint} is not an input of the built inscribe`);
  const endOf = (offset: bigint) => destinationOfEnd(flow, traceSat(flow.chain, at.step, at.inputIndex, offset), ctx);
  const items: AssetConsentItem[] = [];
  const onChosen = leaving.placed.filter((p) => p.onChosenSat);
  let reinscription: { subject: 'inscription' | 'cat'; text: string; destination: AssetDestination | null } | null = null;
  if (onChosen.length > 0) {
    const destination = endOf(onChosen[0].offset);
    reinscription = {
      subject: ctx.action === 'mint' ? 'cat' : 'inscription',
      text: onChosen.map((p) => p.text).join(' and '),
      destination: destination === 'home' ? null : destination,
    };
  }
  for (const p of leaving.placed) {
    if (p.onChosenSat) continue;
    const destination = endOf(p.offset);
    if (destination !== 'home') items.push({ text: p.text, destination });
  }
  for (const r of leaving.rareSats) {
    const destination = endOf(r.offset);
    if (destination !== 'home') items.push({ text: r.text, destination });
  }
  if (leaving.runes.length > 0) {
    const end = runeEnd(flow, at.step);
    if (end === null) return 'underivable';
    const destination = destinationOfEnd(flow, end, ctx);
    if (destination !== 'home') for (const line of leaving.runes) items.push({ text: line, destination });
  }
  const unchecked = leaving.unchecked
    ? {
      destinations: satEndsOfInput(flow.chain, at.step, at.inputIndex)
        .map((end) => destinationOfEnd(flow, end, ctx))
        .filter((d): d is AssetDestination => d !== 'home'),
    }
    : null;
  const input = {
    network: ctx.network,
    action: ctx.action,
    role: leaving.role,
    outpoint: leaving.outpoint,
    reason: reinscription ? 'reinscription' : leaving.refusal.code,
    items,
    unchecked,
    reinscription,
  };
  return needsConsent(input) ? assetConsentRequest(input) : null;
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
 * per request at once. Returns the requests, for the result to carry.
 */
export function assertInscribeConsented(
  leavings: ReadonlyArray<InscribeLeaving>,
  flow: InscribeFlow,
  ctx: InscribeConsentContext,
  consents: ReadonlyArray<AssetConsent> | undefined,
): AssetConsentRequest[] {
  const requests: AssetConsentRequest[] = [];
  let firstUnconfirmed: InscribeLeaving | null = null;
  for (const leaving of leavings) {
    const request = inscribeConsentRequest(leaving, flow, ctx);
    if (request === 'underivable') throw leaving.refusal;
    if (request === null) continue;
    requests.push(request);
    if (!firstUnconfirmed && !consentGiven(request, consents)) firstUnconfirmed = leaving;
  }
  if (firstUnconfirmed) {
    const r = firstUnconfirmed.refusal;
    throw new InscribeInputError(r.code, r.message, r.userMessage, { ...r.details, consentRequests: requests });
  }
  return requests;
}

/** The requests an inscribe refusal carries (every one of the action), or an empty list. */
export function consentRequestsOf(err: InscribeInputError): AssetConsentRequest[] {
  return (err.details as { consentRequests?: AssetConsentRequest[] }).consentRequests ?? [];
}

/**
 * Scan every action input; refuse what no confirmation lifts, and return
 * what leaves with each consentable one (`sat-source`, `satpoint`,
 * `padding`). A `parent` keeps its own rule and refuses as before.
 */
export async function readActionInputs(
  scan: ContentScanPort,
  catUtxoContent: CatUtxoContentPort,
  expected: ReadonlyArray<ActionInputExpectation>,
): Promise<InscribeLeaving[]> {
  const answers = await scanActionInputs(scan, expected);
  const leavings: InscribeLeaving[] = [];
  for (const [i, e] of expected.entries()) {
    const verdict = judgeActionInput(e, answers[i]);
    if (verdict.ok) continue;
    if (e.role === 'parent' || verdict.reason === 'parent-missing') {
      assertActionInput(e, verdict);
      continue;
    }
    const refusal = refusalOf(e, verdict);
    const read = await readInscribeLeaving({ ...e, role: e.role }, refusal, verdict.reason === 'carries-assets' ? verdict.others : null, catUtxoContent);
    if (read instanceof InscribeInputError) throw read;
    leavings.push(read);
  }
  return leavings;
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
  spentCoinScripts: ReadonlyArray<Uint8Array>;
  tipAddress: string | null;
}): InscribeConsentContext {
  return {
    network: args.network,
    action: args.action,
    ownScripts: new Set([scriptHexOf(args.paymentAddress, args.network), ...args.spentCoinScripts.map((s) => hex.encode(s))]),
    otherScripts: new Set(args.tipAddress ? [scriptHexOf(args.tipAddress, args.network)] : []),
  };
}

/**
 * What the funding coin already carries on the sat a new inscription (or a
 * new cat) goes onto: without a chosen sat that is the funding coin's first
 * sat, with one chosen inside it the sat at that offset. A reinscription
 * that is not stated otherwise, so it needs a confirmation like one on a
 * chosen sat. Null when the coin is clean or nothing sits on that sat; a
 * coin whose content could not be read is unchecked, also confirmed, since
 * nothing says the sat is free.
 */
export async function readFundingReinscription(
  funding: { txid: string; vout: number; bucket?: string },
  satOffset: number,
  action: 'inscribe' | 'mint',
  port: CatUtxoContentPort,
): Promise<InscribeLeaving | null> {
  if (funding.bucket === 'clean') return null;
  const outpoint = `${funding.txid}:${funding.vout}`;
  const subject = action === 'mint' ? 'cat' : 'inscription';
  const paying = action === 'mint' ? 'this mint' : 'this inscription';
  const refusal = (what: string) => new InscribeInputError(
    'funding-reinscription-unconfirmed',
    `funding ${outpoint}: ${what} on the sat the new ${subject} goes onto, unconfirmed`,
    `The coin paying for ${paying} ${what} on the sat the new ${subject} goes onto. Confirm it to go on.`,
    { role: 'funding', outpoint },
  );
  const unchecked = (): InscribeLeaving => ({
    role: 'funding', outpoint, refusal: refusal('could not be checked for what sits'), placed: [], rareSats: [], runes: [], unchecked: true,
  });
  let content;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch {
    // Nothing says the sat is free: confirmed as unchecked, never assumed clean.
    return unchecked();
  }
  if (!content.indexed || content.assets.some((a) => a.satpoint === null)) return unchecked();
  const onSat = content.assets.filter((a) => BigInt(satpointOffset(a.satpoint)) === BigInt(satOffset));
  if (onSat.length === 0) return null;
  const texts = onSat.map((a) => { const l = catUtxoAssetLabel(a); return l.charAt(0).toUpperCase() + l.slice(1); });
  return {
    role: 'funding',
    outpoint,
    refusal: refusal(`carries ${texts.join(' and ')}`),
    placed: texts.map((text) => ({ text, offset: BigInt(satOffset), onChosenSat: true })),
    rareSats: [],
    runes: [],
    unchecked: false,
  };
}
