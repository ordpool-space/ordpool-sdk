/**
 * The check every wallet coin an inscription spends for its own sake must
 * pass before it goes into a commit or a reveal: the coin holding the chosen
 * sat (`sat-source`), a batch entry's satpoint coin (`satpoint`) and a
 * parent's coin (`parent`) and the padding coin in front of a chosen sat
 * (`padding`). The funding coin has its own rule
 * (`recommendFunding`, `pickedFundingStatus`).
 *
 * Such a coin is spent whole. Whatever else sits on it moves with the
 * inscription, goes to the change, or pays the reveal fee, so nothing besides
 * what the action is about may be on it:
 *
 *   - `sat-source` / `satpoint`: no inscription (ord refuses an already
 *     inscribed coin, cat21-ord `src/wallet/batch/plan.rs`, and a sat that
 *     carries one would be a reinscription), no rune, no cat, and no rare sat
 *     other than the chosen one at `offset`.
 *   - `parent`: the parent inscription must be on it. Anything else on it may
 *     stay: the reveal returns parent `i` at output `i` with exactly its value
 *     to the script it was found at (`assertParentsReturnHome`), so every sat
 *     of the coin goes back unchanged, which needs no notice. A scan that
 *     cannot show the parent refuses.
 *   - `padding`: nothing at all. Its sats go to the padding output (or the
 *     payment address), so a padding coin must be clean; its `offset` is -1,
 *     a position no sat has, so every asset on it counts.
 *
 * A scan that failed, a partial answer (`incomplete`) and assets the scan
 * could not name are refused on every role: nothing can be said about what
 * would be lost. Every refusal names what is on the coin.
 */

import { checkCoins } from '../cat21-core/slots.js';
import {
  classificationAssets,
  classificationVerdict,
  ContentScanPort,
  namesAssets,
  UtxoAssetDetail,
  UtxoClassification,
} from '../cat21-core/ports.js';
import { tell, type SentenceCount } from '../cat21-core/asset-names.js';
import { tellCoinAssets } from '../cat21-fee/coin-card.js';
import { OUTPOINT_SPENT_SENTENCES } from '../cat21-core/cat-utxo-content.js';
import { isOwnSpend } from '../cat21-core/own-spent-coins.js';
import { failInscribe, InscribeInputError, isConsentRefusalCode } from './inscribe-errors.js';

export type ActionInputRole = 'sat-source' | 'satpoint' | 'parent' | 'padding';

/** What the action expects of one coin it spends. */
export interface ActionInputExpectation {
  role: ActionInputRole;
  txid: string;
  vout: number;
  /** Offset in the coin of the chosen sat (`sat-source`, `satpoint`). -1 for `padding` and `parent`. */
  offset: number;
  /** Which inscription of a batch the coin is for, counted from 1. Named when a `satpoint` coin is refused. */
  inscriptionNumber?: number;
  /** The parent inscription the coin must carry. Required for `parent`. */
  parentInscriptionId?: string;
}

export type ActionInputVerdict =
  | { ok: true }
  | { ok: false; reason: 'unknown-content' | 'unnamed-assets' | 'parent-missing' }
  | { ok: false; reason: 'carries-assets'; others: UtxoAssetDetail };

const NAMES_NOTHING: UtxoAssetDetail = {
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null,
  rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
};

/**
 * Judge one coin against what the action expects of it. `'failed'` stands
 * for a scan that threw.
 */
export function judgeActionInput(expected: ActionInputExpectation, answer: UtxoClassification | 'failed'): ActionInputVerdict {
  if (answer === 'failed') return { ok: false, reason: 'unknown-content' };
  const detail = classificationAssets(answer);
  if (classificationVerdict(answer) === 'clean') {
    return expected.role === 'parent' ? { ok: false, reason: 'parent-missing' } : { ok: true };
  }
  if (expected.role === 'parent') {
    // The parent coin returns home whole, so only the parent itself matters.
    if (detail?.inscriptionIds.includes(expected.parentInscriptionId ?? '')) return { ok: true };
    if (detail?.incomplete) return { ok: false, reason: 'unknown-content' };
    if (!detail || !namesAssets(detail)) return { ok: false, reason: 'unnamed-assets' };
    return { ok: false, reason: 'parent-missing' };
  }
  if (detail?.incomplete) return { ok: false, reason: 'unknown-content' };
  if (!detail || !namesAssets(detail)) return { ok: false, reason: 'unnamed-assets' };

  const rareSats = detail.rareSats.filter((r) => r.offset !== expected.offset);
  const others: UtxoAssetDetail = {
    ...NAMES_NOTHING,
    inscriptionIds: detail.inscriptionIds,
    runeNames: detail.runeNames,
    runeBalances: detail.runeBalances,
    catIds: detail.catIds,
    cats: detail.cats,
    catSat: detail.catSat,
    rareSats,
    moreRareSats: detail.moreRareSats,
    // A port that names only the headline rare sat gives no position for it,
    // so it cannot be told apart from the chosen sat and counts against it.
    rareSat: detail.rareSats.length > 0
      ? (rareSats[0] ? { sat: rareSats[0].sat, block: rareSats[0].block, rarity: rareSats[0].kind } : null)
      : detail.rareSat,
  };
  return namesAssets(others) ? { ok: false, reason: 'carries-assets', others } : { ok: true };
}

const ROLE_NOUN: Record<ActionInputRole, string> = {
  'sat-source': 'The coin holding the chosen sat',
  'satpoint': 'The coin holding a chosen satpoint',
  'parent': 'The coin holding the parent inscription',
  'padding': 'The padding coin',
};

/** The refusal of a parent whose place or spending could not be read, or that ord has not indexed at its new place yet. */
export function parentUncheckedError(outpoint: string): InscribeInputError {
  return new InscribeInputError('action-input-unchecked', `parent ${outpoint}: where the inscription is could not be checked`,
    'We could not check where the parent inscription is just now, so nothing was signed. Try again in a moment.', { role: 'parent', outpoint });
}

/** Refuses a coin that a transaction sent from this page spends; the indexes may not have read that transaction yet. */
export function assertNotOwnSpend(e: ActionInputExpectation): void {
  const outpoint = `${e.txid}:${e.vout}`;
  if (!isOwnSpend(outpoint)) return;
  failInscribe('outpoint-spent', `${e.role} ${outpoint}: spent by a transaction sent from this page`, ownSpendSentence(e), { role: e.role, outpoint });
}

function ownSpendSentence(e: ActionInputExpectation): string {
  switch (e.role) {
    case 'parent':
      return OUTPOINT_SPENT_SENTENCES.parent;
    case 'sat-source':
      return 'The coin with the sat you chose was already spent by a transaction you sent from this page, so it is not used. Choose another sat.';
    case 'satpoint':
      return `A coin with a sat you chose was already spent by a transaction you sent from this page, so nothing was sent. Choose another sat for ${e.inscriptionNumber === undefined ? 'that inscription' : `inscription ${e.inscriptionNumber}`}.`;
    case 'padding':
      return OUTPOINT_SPENT_SENTENCES.funding;
  }
}

/** Throws an `InscribeInputError` naming the problem unless the verdict is ok. */
export function assertActionInput(expected: ActionInputExpectation, verdict: ActionInputVerdict): void {
  if (verdict.ok) return;
  const outpoint = `${expected.txid}:${expected.vout}`;
  const noun = ROLE_NOUN[expected.role];
  const details = { role: expected.role, outpoint };
  switch (verdict.reason) {
    case 'unknown-content':
      failInscribe('action-input-unchecked', `${expected.role} ${outpoint}: what the coin holds could not be checked`,
        `${noun} could not be checked for other assets, so it is not used. Try again in a moment.`, details);
    case 'unnamed-assets':
      failInscribe('action-input-unchecked', `${expected.role} ${outpoint}: the coin carries assets the scan could not name`,
        `${noun} carries assets that could not be named, so it is not used.`, details);
    case 'parent-missing':
      failInscribe('parent-not-found', `${expected.role} ${outpoint}: the coin does not carry ${expected.parentInscriptionId ?? 'the parent inscription'}`,
        'The parent inscription is no longer on the coin it was found on. Choose the parent again.', details);
    case 'carries-assets': {
      const named = tellCoinAssets(verdict.others, '; ');
      failInscribe('action-input-carries-assets', `${expected.role} ${outpoint}: the coin also carries ${named.text}`,
        tell`${noun} also carries ${named}. Spending it would move or lose them, so it is not used.`,
        { ...details, assets: verdict.others });
    }
  }
}

/** Scan every coin the action spends for its own sake and refuse the first that may not be spent. */
export async function checkActionInputs(scan: ContentScanPort, expected: ReadonlyArray<ActionInputExpectation>): Promise<void> {
  const answers = await scanActionInputs(scan, expected);
  expected.forEach((e, i) => assertActionInput(e, judgeActionInput(e, answers[i])));
}

/** Each action input's scan answer, in order; a rejected scan is `'failed'`, which `judgeActionInput` reads as unchecked. */
export async function scanActionInputs(scan: ContentScanPort, expected: ReadonlyArray<ActionInputExpectation>): Promise<Array<UtxoClassification | 'failed'>> {
  const answers = await checkCoins(expected, (e) => scan.classify(`${e.txid}:${e.vout}`));
  return answers.map((answer) => (answer.status === 'fulfilled' ? answer.value : 'failed'));
}

/**
 * A refused coin as a snapshot carries it, so a page can gate on it and show
 * why: an action input, or the funding coin whose sat the new inscription
 * goes onto and already carries something (`funding-sat-unconfirmed`).
 */
export interface ActionInputRefusal {
  role: ActionInputRole | 'funding';
  outpoint: string;
  code: 'action-input-carries-assets' | 'action-input-unchecked' | 'parent-not-found' | 'funding-sat-unconfirmed' | 'funding-assets-leave' | 'outpoint-spent' | 'funding-sat-position-unknown' | 'funding-inscription-not-found' | 'asset-consent-stale';
  userMessage: string;
  /** The assets behind every count in `userMessage`. */
  userMessageCounts: SentenceCount[];
  /** What else is on the coin, for `action-input-carries-assets`. */
  assets: UtxoAssetDetail | null;
}

/** The refusal an error from `checkActionInputs` stands for, or null for any other error. */
export function actionInputRefusalOf(err: InscribeInputError): ActionInputRefusal | null {
  const { role, outpoint, assets } = err.details as { role?: ActionInputRefusal['role']; outpoint?: string; assets?: UtxoAssetDetail };
  if (role === undefined || outpoint === undefined) return null;
  if (err.code !== 'action-input-carries-assets' && err.code !== 'action-input-unchecked' && err.code !== 'parent-not-found'
    && !isConsentRefusalCode(err.code)) return null;
  return { role, outpoint, code: err.code, userMessage: err.userMessage, userMessageCounts: err.userMessageCounts, assets: assets ?? null };
}
