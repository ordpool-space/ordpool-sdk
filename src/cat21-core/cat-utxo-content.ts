/**
 * What sits on the UTXO a transfer or a bid moves, and whether ord would
 * move it.
 *
 * ord refuses to send or sell an output that carries more than the one thing
 * being moved:
 *
 * - `wallet send`: "cannot send ... output contains additional inscriptions"
 *   (`cat21-ord/src/wallet/transaction_builder.rs:214-225`) and refuses an
 *   output carrying runes (`src/wallet.rs:1032-1037`).
 * - `wallet offer accept` follows its own rule, `bidAcceptRefusal` below,
 *   which a bid and its accept apply.
 *
 * For a transfer, everything on the cat's sat (its bonus cats, an ord
 * inscription on the same sat) is one unit: no transaction can separate it,
 * so it moves together and is never refused. Every transfer and bid we
 * build carries `nLockTime=21` and mints a bonus cat onto the sat the moved
 * cat already sits on (output 0, offset 0), so a cat that has been moved once
 * shares its sat with its bonus cat for good.
 *
 * Anything on ANOTHER sat of the same output is the "additional" content ord
 * refuses on a transfer: a cat or an ord inscription on another sat, and any
 * rune. Moving it anyway hands it to the recipient without anyone having said
 * so.
 * A rare sat is no reason for ord to refuse, so it never stops a bid. A
 * transfer and an accept name it and ask for a confirmation when it leaves
 * the wallet (`rare-sats`), also when it is the sat the cat sits on.
 *
 * Accepting a bid follows ord's `wallet offer accept`
 * (`src/subcommand/wallet/offer/accept.rs`, ord 5a0d2d77): the seller names
 * everything the outgoing input carries (ord's repeatable `--inscription`),
 * and the accept is refused when a name repeats, when the input carries
 * nothing, when it carries something that was not named, or when a named
 * item is not on it. The names come as two lists: the cats by cat id (mint
 * txid) and the ord inscriptions by inscription id. A cat and its bonus cat
 * are two cats; a lockTime-21 reveal is a cat AND an inscription and is named
 * in both lists. Together the two lists are ord's `--inscription` list under
 * cat21-ord, where a cat is stored like an inscription. One rule goes beyond
 * ord, which does not look at the position: an item that does not sit at
 * offset 0 of the coin is refused (deliberate deviation OFA-14 in
 * `docs/ord-wallet-parity-mapping.md`).
 *
 * "Same sat" is decided by the satpoint (`<txid>:<vout>:<offset>`), as ord's
 * accept decides it (SatPoint from the wallet's inscription map): it needs no
 * sat index and no sat number. `sat` is carried for display only.
 *
 * Everything that moves is named in `CatUtxoContent.assets`, which the cores
 * hand back with their result, so a page shows it before the click and an
 * agent receives the same list.
 *
 * The answer must come from BOTH indexes having indexed the output, because
 * each answers an unindexed output with empty fields (see
 * `classifyUtxoContent`). Unknown content is refused, never read as "only the
 * cat".
 */

import { isOwnSpend } from './own-spent-coins.js';
import { catUtxoRefusedFailure, outpointSpentFailure, previewFailure, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';
import type { RuneBalance } from '../cat21-mint/rune-amount.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import { hadFoundSomething, isWithoutAnswer, partContents } from './unanswered-read.js';
import { agentMessageOf, countAssets, formatTold, joinAssetNames, landingInfoFields, mentionsOf, tell, toldOf, type AssetMention, type LandingInfoFields, type SentenceCount, type ToldSentence } from './asset-names.js';
import { mentionOf, namedRareSatOf, namedRuneOf, rareSatGroups } from './named-asset.js';
import type { RareSatOnCoin } from './ports.js';
import { canonicalCatIds, parseCatId, type CatId } from './cat-id.js';
import { canonicalInscriptionIds, normalizeInscriptionId, type InscriptionId } from './inscription-id.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { shortenIdentifier } from '../format/short-id.js';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';
import type { AssetConsentRequest, ConsentStale } from './asset-consent.js';

export { catUtxoAssetLabel, runeLine } from './named-asset.js';
export { canonicalCatIds, isCatId, parseCatId, type CatId } from './cat-id.js';
export { canonicalInscriptionIds, compareInscriptionIds, normalizeInscriptionId, type InscriptionId } from './inscription-id.js';

/** One cat or ord inscription on the cat UTXO, with where on the output it sits. */
export type CatUtxoAsset = CatUtxoCat | CatUtxoInscription;

/** A cat on the cat UTXO. */
export interface CatUtxoCat extends CatUtxoAssetPlacement {
  kind: 'cat';
  /** The cat's id, its mint txid. */
  catId: CatId;
  /** The cat number; null when the lookup did not give one. */
  number: number | null;
}

/** An ord inscription on the cat UTXO. */
export interface CatUtxoInscription extends CatUtxoAssetPlacement {
  kind: 'inscription';
  /** The inscription id, in ord's spelling. */
  inscriptionId: InscriptionId;
  /** The ord inscription number; null when the lookup did not give one. */
  number: number | null;
}

/** Where on the output an asset sits. */
export interface CatUtxoAssetPlacement {
  /**
   * Where it sits, from the index's `satpoint` (`<txid>:<vout>:<offset>`).
   * Two assets with the same satpoint sit on the same sat. Null when the index
   * gave no satpoint, or one on another output: the asset cannot be placed, so
   * the UTXO is refused as unknown content, with the asset named.
   */
  satpoint: string | null;
  /** The sat number (the index's `sat`), null when the index runs without `--index-sats`. Display only. */
  sat: number | null;
  /**
   * True when the index has no record of the asset at all (404 on
   * `/inscription/<id>`) although `/output` lists it: the index contradicts
   * itself for now. `satpoint` is null then. Absent otherwise; the asset is
   * refused as unplaced either way, this only picks the sentence.
   */
  notFound?: true;
}

/**
 * Everything the seller names for an accept: ord's repeatable
 * `--inscription`, as two lists. A lockTime-21 reveal is in both.
 */
export interface NamedCoinContent {
  /** Every cat on the coin, bonus cats included, by cat id. */
  catIds: readonly CatId[];
  /** Every ord inscription on the coin, by inscription id. */
  inscriptionIds: readonly InscriptionId[];
}

/**
 * The two name lists as a caller passes them. Both null means "not named
 * yet": a preview reads the coin for a person or agent to name. One list
 * null and the other not is not a set of names either.
 */
export interface BidNamesOrPreview {
  expectedCatIds: readonly CatId[] | null;
  expectedInscriptionIds: readonly InscriptionId[] | null;
}

/** The names as `NamedCoinContent`, or null unless both lists are given. */
export function namedCoinContentOf(params: BidNamesOrPreview): NamedCoinContent | null {
  const { expectedCatIds, expectedInscriptionIds } = params;
  return expectedCatIds && expectedInscriptionIds ? { catIds: expectedCatIds, inscriptionIds: expectedInscriptionIds } : null;
}

/** The cat UTXO's content as both indexes report it. */
export interface CatUtxoContent {
  /** True only when ord AND cat21-ord have indexed this output. */
  indexed: boolean;
  /** Every cat (cat21-ord) and every ord inscription (ord) on the output, with its sat. */
  assets: CatUtxoAsset[];
  /** Rune names on the output, in ord's spelling. */
  runeNames: string[];
  /**
   * How much of each rune in `runeNames` sits on the output, from ord's
   * `/output` `runes` map (`readRuneBalances`). Null when ord reported no
   * runes map; a name without an entry has an unreadable amount.
   */
  runeBalances: Record<string, RuneBalance> | null;
  /**
   * On content that is not `indexed`: whether ord has said all the same which
   * runes are on the output, so that no name in `runeNames` means there are
   * none. Absent: not known, so there may be some.
   */
  runesChecked?: boolean;
  /** The rare sats on the output with their offset, as the funding scan finds them (`UtxoAssetDetail.rareSats`). */
  rareSats: RareSatOnCoin[];
  /** The output carries more rare sats than `rareSats` lists; where the others sit is not known. */
  moreRareSats: boolean;
  /**
   * True when the output is already spent, in a block or in the mempool: ord
   * or electrs' outspend says so. A spent coin is refused before
   * anything else is read into it.
   */
  spent: boolean;
  /**
   * True when the spending transaction is known to be unconfirmed. Absent on
   * a coin spent in a block, and when nothing says which of the two it is.
   */
  spentInMempool?: true;
  /**
   * The output's value in sats, as both ords name it. Null or absent when
   * they do not agree or were not read: accepting a bid is then refused
   * (`assertSellerCoinValue`), since its price is counted from this value.
   */
  valueSats?: number | null;
}

/** Where the cat `catId` sits on the coin. Null when it is not on it, or the index gives no place. */
export function satpointOfCat(content: CatUtxoContent, catId: CatId): string | null {
  return content.assets.find((a) => a.kind === 'cat' && a.catId === catId)?.satpoint ?? null;
}

/**
 * Reads the cat UTXO's content. `UtxoContentScanner.inspectCatUtxo` and
 * `inspectCatUtxoViaOrd` implement it. Reject on a fetch failure; the core
 * refuses on a rejection like on unknown content.
 */
export interface CatUtxoContentPort {
  inspectCatUtxo(outpoint: string): Promise<CatUtxoContent>;
}

export type CatUtxoRefusalReason =
  /** One of the two indexes has not indexed the output, an asset has no satpoint on it, or the read failed (`unknownCause` says which). */
  | 'content-unknown'
  /** The output carries no cat at all. */
  | 'no-cat'
  /** Cats on more than one sat of the output (ord: additional inscriptions). */
  | 'multiple-cats'
  /** An ord inscription on another sat than the cat (ord: additional inscriptions). */
  | 'additional-inscriptions'
  /** Runes on the output (ord: output contains runes). */
  | 'runes'
  /** Transfer and accept: a rare sat on the output (no ord counterpart). Only ever lifted by a confirmation, and never a reason to refuse a bid. */
  | 'rare-sats'
  /** Accept: a cat or an inscription was named more than once (ord: "inscription X passed more than once"). */
  | 'duplicate-name'
  /** Accept: the outgoing input carries no cat and no inscription (ord: "outgoing input contains no inscriptions"). */
  | 'nothing-on-input'
  /** Accept: the outgoing input carries a cat or an inscription that was not named (ord: "unexpected outgoing inscription"). */
  | 'not-named'
  /** Transfer: the cat to move is not on the coin. Accept: a named cat or inscription is not on the outgoing input (ord: "outgoing input ... does not contain inscription"). */
  | 'not-on-input'
  /** Accept: a cat or an inscription on the input does not sit at offset 0 (no ord counterpart: deliberate deviation OFA-14). */
  | 'offset-not-zero'
  /** The output is already spent, in a block or in the mempool: nothing on it can be moved or traded. */
  | 'spent';

/**
 * Why the content is unknown, for `content-unknown` only. Each one is still a
 * refusal; they differ in what the person or agent should do next.
 * `foundSomething`: the read broke off after an index had listed something on
 * the coin.
 */
export type CatUtxoUnknownCause =
  /** The read got no answer: network, abort, an unloaded page. Reading again may work. */
  | { kind: 'read-failed'; detail: string; foundSomething?: true }
  /** An index answered, with a status other than 2xx. */
  | { kind: 'http-status'; status: number; detail: string; foundSomething?: true }
  /** ord or cat21-ord answered but has not indexed the output yet (`indexed: false`). */
  | { kind: 'not-indexed' }
  /** An asset is on the output, but its index names no satpoint on this output. */
  | { kind: 'unplaced' };

export interface CatUtxoRefusal {
  reason: CatUtxoRefusalReason;
  /** What was read, so a person and an agent both see what is on the coin. */
  content: CatUtxoContent | null;
  /** Set exactly when `reason` is `content-unknown`, else null. */
  unknownCause: CatUtxoUnknownCause | null;
  /**
   * The cats the reason is about, ascending: the repeated one on
   * `duplicate-name`, the ones not named on `not-named`, the named ones not on
   * the input on `not-on-input`, the ones away from offset 0 on
   * `offset-not-zero`. Empty on every other reason.
   */
  catIds: CatId[];
  /** The ord inscriptions the reason is about, the same way, in ord's order (`compareInscriptionIds`). */
  inscriptionIds: InscriptionId[];
  /**
   * The sat the action is about, on `multiple-cats` and
   * `additional-inscriptions`: where the cat to move sits, or the first cat
   * when no cat was named. The sentence sets it apart from what sits on
   * another sat. Null on every other reason.
   */
  unitSatpoint: string | null;
}

/**
 * The rule applied to one cat UTXO. Null means everything on it sits on the
 * cat's sat (one unit) and nothing ord would refuse to move with it.
 */
export function catUtxoRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  return unitRefusal(content, content.assets.find((a) => a.kind === 'cat')?.satpoint ?? null);
}

/** `catUtxoRefusal` with the sat `satpoint` as the unit that moves. */
function unitRefusal(content: CatUtxoContent, satpoint: string | null): CatUtxoRefusal | null {
  const unknown = contentUnknownRefusal(content);
  if (unknown) return unknown;
  const cats = content.assets.filter((a) => a.kind === 'cat');
  if (cats.length === 0) return refusal('no-cat', content);
  if (cats.some((c) => c.satpoint !== satpoint)) return { ...refusal('multiple-cats', content), unitSatpoint: satpoint };
  if (content.assets.some((a) => a.kind === 'inscription' && a.satpoint !== satpoint)) {
    return { ...refusal('additional-inscriptions', content), unitSatpoint: satpoint };
  }
  if (content.runeNames.length > 0) return refusal('runes', content);
  return null;
}

/**
 * ord's `wallet offer accept` rule applied to the seller's outgoing input, in
 * ord's order (`accept.rs`, ord 5a0d2d77): a repeated name, an unreadable
 * input, runes, an input with nothing on it, anything on it that was not
 * named, a named item that is not on it. Then the check ord does not make: an
 * item that does not sit at offset 0. Null means the accept may go on.
 *
 * `expected` names every cat and every ord inscription on the input, wherever
 * on the output it sits (`NamedCoinContent`). Nothing comes along unnamed,
 * also not a bonus cat on the same sat. Cats are compared with cats and
 * inscriptions with inscriptions: an id in the wrong list names nothing on
 * the coin. The case of the hex does not matter. Throws on a value that is not
 * a cat id or an inscription id in its list.
 */
export function bidAcceptRefusal(content: CatUtxoContent, expected: NamedCoinContent): CatUtxoRefusal | null {
  return duplicateNameRefusal(expected, content)
    ?? bidAcceptContentRefusal(content)
    ?? namedContentRefusal(content, expected);
}

/** ord checks the names before it reads anything: the first cat or inscription named twice. */
function duplicateNameRefusal(expected: NamedCoinContent, content: CatUtxoContent | null): CatUtxoRefusal | null {
  const cats = new Set<CatId>();
  for (const raw of expected.catIds) {
    const id = parseCatId(raw);
    if (cats.has(id)) return refusal('duplicate-name', content, [id], []);
    cats.add(id);
  }
  const inscriptions = new Set<InscriptionId>();
  for (const raw of expected.inscriptionIds) {
    const id = normalizeInscriptionId(raw);
    if (inscriptions.has(id)) return refusal('duplicate-name', content, [], [id]);
    inscriptions.add(id);
  }
  return null;
}

/** The part of ord's accept rule that needs no names: runes, an unreadable input, an input with nothing on it. */
function bidAcceptContentRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  const unknown = contentUnknownRefusal(content);
  if (unknown) return unknown;
  if (content.runeNames.length > 0) return refusal('runes', content);
  if (content.assets.length === 0) return refusal('nothing-on-input', content);
  return null;
}

function namedContentRefusal(content: CatUtxoContent, expected: NamedCoinContent): CatUtxoRefusal | null {
  const onInput = idsOf(content.assets);
  const named = namedIds(expected);
  const notNamed = difference(onInput, named);
  if (notNamed) return refusal('not-named', content, notNamed.catIds, notNamed.inscriptionIds);
  return notOnInputRefusal(content, named) ?? offsetRefusal(content);
}

/** The names, each list canonical. */
function namedIds(expected: NamedCoinContent): { catIds: CatId[]; inscriptionIds: InscriptionId[] } {
  return { catIds: canonicalCatIds(expected.catIds), inscriptionIds: canonicalInscriptionIds(expected.inscriptionIds) };
}

/** A named cat or inscription that is not on the coin. */
function notOnInputRefusal(content: CatUtxoContent, named: { catIds: CatId[]; inscriptionIds: InscriptionId[] }): CatUtxoRefusal | null {
  const notOnInput = difference(named, idsOf(content.assets));
  return notOnInput ? refusal('not-on-input', content, notOnInput.catIds, notOnInput.inscriptionIds) : null;
}

/** A cat or inscription that does not sit at offset 0 of the coin (OFA-14). */
function offsetRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  const awayFromStart = idsOf(content.assets.filter((a) => satpointOffset(a.satpoint) !== 0));
  return awayFromStart.catIds.length + awayFromStart.inscriptionIds.length > 0
    ? refusal('offset-not-zero', content, awayFromStart.catIds, awayFromStart.inscriptionIds)
    : null;
}

/** The cats and the inscriptions among `assets`, each list canonical. */
function idsOf(assets: readonly CatUtxoAsset[]): { catIds: CatId[]; inscriptionIds: InscriptionId[] } {
  return {
    catIds: canonicalCatIds(assets.flatMap((a) => (a.kind === 'cat' ? [a.catId] : []))),
    inscriptionIds: canonicalInscriptionIds(assets.flatMap((a) => (a.kind === 'inscription' ? [a.inscriptionId] : []))),
  };
}

/** What `a` has that `b` lacks, cats with cats and inscriptions with inscriptions; null when nothing. */
function difference(
  a: { catIds: CatId[]; inscriptionIds: InscriptionId[] },
  b: { catIds: CatId[]; inscriptionIds: InscriptionId[] },
): { catIds: CatId[]; inscriptionIds: InscriptionId[] } | null {
  const catIds = a.catIds.filter((id) => !b.catIds.includes(id));
  const inscriptionIds = a.inscriptionIds.filter((id) => !b.inscriptionIds.includes(id));
  return catIds.length + inscriptionIds.length > 0 ? { catIds, inscriptionIds } : null;
}

/** The offset of a satpoint (`<txid>:<vout>:<offset>`); NaN when it has none. */
export function satpointOffset(satpoint: string | null): number {
  return satpoint === null ? NaN : Number(satpoint.slice(satpoint.lastIndexOf(':') + 1));
}

function contentUnknownRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  if (!content.indexed) return { ...refusal('content-unknown', content), unknownCause: { kind: 'not-indexed' } };
  if (content.assets.some((a) => a.satpoint === null)) return { ...refusal('content-unknown', content), unknownCause: { kind: 'unplaced' } };
  return null;
}

function refusal(
  reason: CatUtxoRefusalReason,
  content: CatUtxoContent | null,
  catIds: CatId[] = [],
  inscriptionIds: InscriptionId[] = [],
): CatUtxoRefusal {
  return { reason, content, unknownCause: null, catIds, inscriptionIds, unitSatpoint: null };
}

/** A refusal told by its own code and sentence: a stale confirmation, or a coin already spent. */
export type CatUtxoRefusalCode = ConsentStale | { code: 'outpoint-spent'; userMessage: string };

/** The action a spent coin was meant for, and its sentence for it. */
export type OutpointSpentAction = 'transfer' | 'accept' | 'ask' | 'create-bid' | 'funding' | 'parent';

/** What each action tells a person when its coin is already spent. */
export const OUTPOINT_SPENT_SENTENCES: Record<OutpointSpentAction, string> = {
  transfer: 'This coin has already been spent, so it cannot be moved.',
  accept: 'The coin this bid asks for has already been spent, so the bid cannot be accepted.',
  ask: "This cat's coin has already been spent, so it cannot be listed for sale. Load the cat again.",
  'create-bid': "This cat's coin has already been spent, so no bid can be made on it. Load the cat again.",
  funding: 'This coin has already been spent, so it is not used.',
  parent: 'The parent inscription is being moved in a transaction that is not confirmed yet. Try again once it is confirmed.',
};

/** The error for a spent coin: the refusal, its code and the action's sentence. */
function spentError(outpoint: string, refusal: CatUtxoRefusal, action: OutpointSpentAction): CatUtxoRefusedError {
  return new CatUtxoRefusedError(outpoint, refusal, null, { code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES[action] });
}

/** Refuses a cat's coin that a transaction sent from this page spends; the indexes may not have read that transaction yet. */
export function assertCatCoinUnspent(outpoint: string, action: OutpointSpentAction): void {
  if (isOwnSpend(outpoint)) throw spentError(outpoint, refusal('spent', null), action);
}

/**
 * Thrown when a transfer or bid would move a cat UTXO ord refuses to move.
 * Carries the reason and the content read, for the notice and for an agent.
 */
export class CatUtxoRefusedError extends Error implements LandingInfoFields {
  readonly reason: CatUtxoRefusalReason;
  readonly content: CatUtxoContent | null;
  readonly outpoint: string;
  /** Why the content is unknown, on `content-unknown`; null on every other reason. */
  readonly unknownCause: CatUtxoUnknownCause | null;

  /** The cats the reason is about (`CatUtxoRefusal.catIds`); empty unless the reason names cats. */
  readonly catIds: CatId[];
  /** The ord inscriptions the reason is about (`CatUtxoRefusal.inscriptionIds`); empty unless the reason names inscriptions. */
  readonly inscriptionIds: InscriptionId[];
  /**
   * What a confirmation would have to say for the action to go on
   * (`AssetConsentRequest`). Set when the refusal can be lifted by
   * confirming the named contents and no matching `AssetConsent` was given;
   * null on a refusal no confirmation lifts.
   */
  readonly consentRequest: AssetConsentRequest | null;
  /**
   * The sentence a person reads in a confirmation dialog: the words of
   * `message`, with every number kept on one line with its neighbouring word.
   * The accept refusals differ, whose `message` keeps ord's wording and whose
   * sentence names the cats by number, and unknown content that `consentRequest`
   * lets through: only then does the sentence point to a confirmation.
   */
  readonly userMessage: string;
  /** The assets behind every count in `userMessage` (`ToldSentence.counts`); empty when it counts nothing. */
  readonly userMessageCounts: SentenceCount[];
  /** What an agent is told (`agentMessageOf`). */
  readonly agentMessage: string;
  /**
   * 'asset-consent-stale' when a confirmation was given for a request that
   * has since changed, 'outpoint-spent' when the coin is already spent (in a
   * block or in the mempool): `userMessage` then says so, for the action the
   * coin was meant for. Null otherwise.
   */
  readonly code: CatUtxoRefusalCode['code'] | null;
  /** What of the coin stays the wallet's own, told beside `consentRequest` (`catUtxoStayInfo`). */
  readonly landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  readonly landingInfoDetails: ToldSentence[];

  constructor(outpoint: string, refusal: CatUtxoRefusal, consentRequest: AssetConsentRequest | null = null, stale: CatUtxoRefusalCode | null = null, stays: ToldSentence[] = []) {
    const message = toldOf(catUtxoRefusalMessage(refusal, outpoint));
    super(stale?.code === 'asset-consent-stale' ? `${message.text}; a confirmation given matches no current request` : message.text);
    this.consentRequest = consentRequest;
    this.name = 'CatUtxoRefusedError';
    this.reason = refusal.reason;
    this.content = refusal.content;
    this.outpoint = outpoint;
    this.unknownCause = refusal.unknownCause;
    this.catIds = refusal.catIds;
    this.inscriptionIds = refusal.inscriptionIds;
    this.code = stale?.code ?? null;
    ({ landingInfo: this.landingInfo, landingInfoDetails: this.landingInfoDetails } = landingInfoFields(stays));
    const sentence = formatTold(toldOf(stale?.userMessage ?? (consentRequest && confirmableUnknownSentence(refusal, consentRequest)) ?? catUtxoRefusalSentence(refusal) ?? message), keepNumbersOnOneLine);
    this.userMessage = sentence.text;
    this.userMessageCounts = sentence.counts;
    this.agentMessage = agentMessageOf({ userMessage: this.userMessage, stale: this.code === 'asset-consent-stale', requests: consentRequest ? [consentRequest] : [] });
  }
}

/** What a person reads above the checkbox for a coin whose content is unknown; null on every other reason. Whatever was read is named below it, the moved cat too. */
function confirmableUnknownSentence({ unknownCause }: CatUtxoRefusal, { unchecked }: AssetConsentRequest): string | null {
  if (unchecked && (unchecked.known.length > 0 || unchecked.moved?.length || unchecked.moreRareSats)) {
    return 'Not everything on this coin could be read, so there may be more on it than is named below. Try again in a moment, or confirm below.';
  }
  switch (unknownCause?.kind) {
    case 'read-failed':
    case 'http-status':
      return 'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.';
    case 'not-indexed':
      return 'The content of this coin is not known yet, so we cannot say what is on it. Try again once the indexes have caught up, or confirm below.';
    default:
      return null;
  }
}

/** The cats and inscriptions a refusal is about, in ord's style: "cat <id>", "inscription <id>". */
function refusalItems(refusal: CatUtxoRefusal): string {
  return [
    ...refusal.catIds.map((id) => `cat ${id}`),
    ...refusal.inscriptionIds.map((id) => `inscription ${id}`),
  ].join(', ');
}

/**
 * The sentence a person reads in a confirmation dialog. It says "this coin"
 * and never the outpoint: the dialog already shows which coin, and a raw
 * outpoint at the start of a sentence reads as noise. The outpoint stays on
 * `CatUtxoRefusedError.outpoint` for code and agents.
 */
function catUtxoRefusalMessage(refusal: CatUtxoRefusal, outpoint: string): string | ToldSentence {
  const c = refusal.content;
  const onCatSat = (c?.assets ?? []).filter((a) => a.satpoint === refusal.unitSatpoint);
  const elsewhere = (c?.assets ?? []).filter((a) => a.satpoint !== refusal.unitSatpoint);
  switch (refusal.reason) {
    case 'content-unknown': {
      const cause = refusal.unknownCause;
      // "Try again once the indexes have caught up" is said only when an index
      // reported it is behind; a read that failed is a different next step.
      if (cause?.kind === 'read-failed') return 'This coin could not be read, so it cannot be moved safely. Try again.';
      if (cause?.kind === 'http-status') return `This coin could not be read (the index answered ${cause.status}), so it cannot be moved safely. Try again.`;
      const unplaced = (c?.assets ?? []).filter((a) => a.satpoint === null);
      if (cause?.kind === 'unplaced' && unplaced.length > 0) {
        return tell`This coin carries ${joinAssetNames(unplaced.map(mentionOf), ', ')}, and the index does not say where on the coin ${unplaced.length === 1 ? 'it sits' : 'they sit'}, so it cannot be moved safely.`;
      }
      return 'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.';
    }
    case 'no-cat':
      return 'This coin carries no cat.';
    // Both name everything on the coin: the unit on the cat's sat, then what
    // sits on another sat.
    case 'multiple-cats':
    case 'additional-inscriptions':
      return tell`This coin carries ${joinAssetNames(onCatSat.map(mentionOf), ', ')} and, on another sat, ${joinAssetNames(elsewhere.map(mentionOf), ', ')}. Moving it would move all of them.`;
    case 'runes': {
      const runes = (c?.runeNames ?? []).map((name) => namedRuneOf(name, c?.runeBalances ?? null));
      return tell`This coin also carries ${joinAssetNames(mentionsOf(runes), ', ', ' and ')}. Moving it would move ${runes.length === 1 ? 'the rune' : 'them'} too.`;
    }
    case 'rare-sats': {
      const sats = rareSatGroups(c?.rareSats ?? []).map(namedRareSatOf);
      const names = c?.moreRareSats ? countAssets('rare-sat', sats, false) : joinAssetNames(mentionsOf(sats), ', ', ' and ');
      return tell`This coin also carries ${names}. Moving it would move ${sats.length === 1 && !c?.moreRareSats ? 'it' : 'them'} too.`;
    }
    // The accept refusals keep ord's wording (accept.rs, ord 5a0d2d77) and
    // name a cat as a cat.
    case 'duplicate-name':
      return `${refusalItems(refusal)} passed more than once`;
    case 'nothing-on-input':
      return 'outgoing input contains no cats and no inscriptions';
    case 'not-named':
      return `unexpected outgoing ${refusalItems(refusal)}`;
    case 'not-on-input':
      return `outgoing input ${outpoint} does not contain ${refusalItems(refusal)}`;
    // No ord counterpart (OFA-14); worded in ord's style.
    case 'offset-not-zero':
      return `outgoing input ${outpoint} carries ${refusalItems(refusal)} away from offset 0`;
    case 'spent':
      return `output ${outpoint} is already spent`;
  }
}

/**
 * The dialog sentence for an accept refusal, naming each id as a cat number
 * where the content knows it. Null on the other reasons, whose message
 * already is that sentence.
 */
function catUtxoRefusalSentence(refusal: CatUtxoRefusal): string | ToldSentence | null {
  const assets = refusal.content?.assets ?? [];
  const cat = (id: CatId): AssetMention => {
    const asset = assets.find((a) => a.kind === 'cat' && a.catId === id);
    return asset ? mentionOf(asset)
      : { name: `the cat minted in ${id}`, asset: { kind: 'cat', id, name: `The cat minted in ${id}`, link: null } };
  };
  const inscription = (id: InscriptionId): AssetMention => ({
    name: `Inscription ${shortenIdentifier(id)}`,
    asset: { kind: 'inscription', id, name: `Inscription ${id}`, link: { kind: 'inscription', ref: id } },
  });
  const names = joinAssetNames([...refusal.catIds.map(cat), ...refusal.inscriptionIds.map(inscription)], ', ');
  // A sentence that opens with a name opens with a capital, also for a cat known only by its kind.
  const Names: ToldSentence = { ...names, text: names.text.charAt(0).toUpperCase() + names.text.slice(1) };
  const one = refusal.catIds.length + refusal.inscriptionIds.length === 1;
  switch (refusal.reason) {
    case 'duplicate-name':
      return tell`${Names} is named twice. Name each cat and inscription once.`;
    case 'nothing-on-input':
      return 'This coin carries no cat and no inscription.';
    case 'not-named':
      return tell`This coin also carries ${names}, which ${one ? 'is' : 'are'} not named. Moving it would move ${one ? 'it' : 'them'} too.`;
    case 'not-on-input':
      return tell`This coin does not carry ${names}.`;
    case 'offset-not-zero':
      return tell`${Names} ${one ? 'does' : 'do'} not sit on the first sat of this coin. A coin like this cannot be traded for now.`;
    default:
      return null;
  }
}

/**
 * Reads the cat UTXO through the port and throws `CatUtxoRefusedError` when
 * it must not move. A rejected read is unknown content, with the cause kept
 * (`read-failed`, or `http-status` for an `OrdHttpStatusError`). Returns what was
 * read: every asset on the cat's sat, which moves with it.
 */
export async function assertCatUtxoMovable(port: CatUtxoContentPort, outpoint: string, action: 'transfer' | 'create-bid'): Promise<CatUtxoContent> {
  return checkedRead(port, outpoint, catUtxoRefusal, action);
}

/**
 * Reads the seller's outgoing input for naming and throws
 * `CatUtxoRefusedError` on what no names fix: an unreadable input, an input
 * with nothing on it. Runes do not stop the read: they are named with the
 * rest, and an accept confirms handing them over (`readCatUtxoForAccept`).
 * Returns every cat and
 * ord inscription on it, wherever it sits, so a page lists what the seller
 * would hand over and an agent receives the same list. The names are checked
 * by `assertBidAcceptable`.
 */
export async function readBidAcceptContent(port: CatUtxoContentPort, outpoint: string, action: 'accept' | 'ask' | 'create-bid'): Promise<CatUtxoContent> {
  return checkedRead(port, outpoint, (content) => contentUnknownRefusal(content)
    ?? (content.assets.length === 0 ? refusal('nothing-on-input', content) : null), action);
}

/**
 * Reads the seller's outgoing input and applies ord's whole accept rule
 * with the names, without confirmations (`acceptCheck`: a refusal no
 * confirmation lifts is reported first). `action` is who asks: the buyer
 * making the bid or the seller accepting it; a coin already spent is
 * refused with that action's sentence. Throws
 * `CatUtxoRefusedError` with the reason and the cats and inscriptions it is
 * about; returns what was read.
 */
export async function assertBidAcceptable(
  port: CatUtxoContentPort,
  outpoint: string,
  expected: NamedCoinContent,
  action: 'accept' | 'ask' | 'create-bid',
): Promise<CatUtxoContent> {
  const duplicate = duplicateNameRefusal(expected, null);
  if (duplicate) throw new CatUtxoRefusedError(outpoint, duplicate);
  return checkedRead(port, outpoint, (content) => {
    const checked = acceptCheck(content, expected);
    if (isCatUtxoRefusal(checked)) return checked;
    // A rare sat goes to the buyer with the cat; the seller confirms it, and ord does not refuse it.
    return checked.leaving && checked.leaving.refusal.reason !== 'rare-sats' ? checked.leaving.refusal : null;
  }, action);
}

async function checkedRead(
  port: CatUtxoContentPort,
  outpoint: string,
  rule: (content: CatUtxoContent) => CatUtxoRefusal | null,
  action: OutpointSpentAction,
): Promise<CatUtxoContent> {
  const content = await readOrUnknown(port, outpoint);
  if (isRefusal(content) && content.reason === 'spent') throw spentError(outpoint, content, action);
  if (isRefusal(content)) throw new CatUtxoRefusedError(outpoint, content);
  const refused = rule(content);
  if (refused) throw new CatUtxoRefusedError(outpoint, refused);
  return content;
}

/**
 * The failure fields an orchestrator writes when a preview or an accept
 * fails. A refused cat UTXO speaks for itself (what is on it, why it does not
 * move); anything else goes to `otherwise`.
 */
export function catUtxoAwareFailure(err: unknown, otherwise: (raw: string) => TxFailureFieldsSet, raw: string): TxFailureFieldsSet {
  if (err instanceof CatUtxoRefusedError && err.code === 'outpoint-spent') return outpointSpentFailure(err.message, err.userMessage);
  if (err instanceof CatUtxoRefusedError) return catUtxoRefusedFailure(err.message, { text: err.userMessage, counts: err.userMessageCounts });
  return otherwise(raw);
}

/**
 * The failure fields for an error raised right before the signature, where
 * the coin is read once more: a coin already spent is 'outpoint-spent' with
 * its action's sentence (a cat coin, or a funding coin from the landing
 * check); a read that got no usable answer (no answer, a status other than
 * 2xx, an index not caught up) is 'preview-failed', because trying again in
 * a moment is the advice; any other refusal of a cat coin is
 * 'cat-utxo-refused'; everything else is `otherwise`.
 */
export function preSignFailure(err: unknown, otherwise: (raw: string) => TxFailureFieldsSet, raw: string): TxFailureFieldsSet {
  if (err instanceof InscribeInputError && err.code === 'outpoint-spent') return outpointSpentFailure(err.message, err.userMessage);
  if (err instanceof CatUtxoRefusedError && isWithoutAnswer(err.unknownCause)) return previewFailure(raw);
  return catUtxoAwareFailure(err, otherwise, raw);
}

/**
 * What leaves with a coin beyond what the action moves on purpose, when
 * that is the only reason the coin is refused. A confirmation of the
 * request built from it (`catUtxoConsentRequest`) lifts `refusal`.
 */
export interface CatUtxoLeaving {
  /** The refusal a matching confirmation lifts. */
  refusal: CatUtxoRefusal;
  /** The named, placed cats and inscriptions that leave. On an unchecked coin every one read beside `moved`, placed or not. */
  assets: CatUtxoAsset[];
  /** On an unchecked coin: what was read of what the action moves on purpose (the cat, what the seller named). Empty otherwise. */
  moved: CatUtxoAsset[];
  /** True when the coin carries runes, which leave too. */
  runes: boolean;
  /** True when the coin carries rare sats (`CatUtxoContent.rareSats`); the built transaction says which of them leave. */
  rareSats: boolean;
  /** True when the coin's content could not be checked. */
  unchecked: boolean;
}

/** A cat coin read for an action: its content and what leaves with it. */
export interface CatUtxoRead {
  /**
   * The content read. When the read failed (`leaving.unchecked`), what was
   * read before that, with `indexed: false`.
   */
  content: CatUtxoContent;
  /** Null when nothing beyond the action's own asset is on the coin. */
  leaving: CatUtxoLeaving | null;
}

const UNREAD: CatUtxoContent = { indexed: false, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };

/** Reads the coin; a rejected read is unknown content with its cause, and with what was read before it failed (`partContents`). */
async function readOrUnknown(port: CatUtxoContentPort, outpoint: string): Promise<CatUtxoContent | CatUtxoRefusal> {
  try {
    const content = await port.inspectCatUtxo(outpoint);
    // A spent coin is refused before any rule reads into what it carried.
    return content.spent ? refusal('spent', content) : content;
  } catch (err) {
    const found = hadFoundSomething(err) ? { foundSomething: true as const } : {};
    const unknownCause: CatUtxoUnknownCause = err instanceof OrdHttpStatusError
      ? { kind: 'http-status', status: err.status, detail: err.message, ...found }
      : { kind: 'read-failed', detail: errorMessage(err), ...found };
    return { ...refusal('content-unknown', partContents.of(err, outpoint)), unknownCause };
  }
}

function isRefusal(x: CatUtxoContent | CatUtxoRefusal): x is CatUtxoRefusal {
  return 'reason' in x;
}

const carriesRareSats = (content: CatUtxoContent): boolean => content.rareSats.length > 0 || content.moreRareSats;

/** A coin nothing else is said about: what may leave with it is a rare sat, or nothing. */
function withRareSats(content: CatUtxoContent): CatUtxoRead {
  return {
    content,
    leaving: carriesRareSats(content)
      ? { refusal: refusal('rare-sats', content), assets: [], moved: [], runes: false, rareSats: true, unchecked: false }
      : null,
  };
}

/**
 * Unknown content that a confirmation may lift: anything but an asset the
 * index cannot place. What was read all the same is part of it, set apart by
 * `isMoved`: what the action moves on purpose.
 */
function uncheckedLeaving(r: CatUtxoRefusal, isMoved: (asset: CatUtxoAsset) => boolean): CatUtxoLeaving | null {
  if (r.reason !== 'content-unknown' || r.unknownCause?.kind === 'unplaced') return null;
  const read = r.content ?? UNREAD;
  return {
    refusal: r,
    assets: read.assets.filter((a) => !isMoved(a)),
    moved: read.assets.filter(isMoved),
    runes: read.runeNames.length > 0,
    rareSats: carriesRareSats(read),
    unchecked: true,
  };
}

/** `catUtxoRefusal`, and the cat to move has to be on the coin: that is said before what else is on it. */
function transferRefusal(content: CatUtxoContent, catId: CatId): CatUtxoRefusal | null {
  const refused = unitRefusal(content, satpointOfCat(content, catId));
  if (refused?.reason === 'content-unknown' || refused?.reason === 'no-cat') return refused;
  return notOnInputRefusal(content, { catIds: [catId], inscriptionIds: [] }) ?? refused;
}

/**
 * Reads the cat coin of a transfer. Throws `CatUtxoRefusedError` on what no
 * confirmation lifts: no cat on the coin, `expectedCatId` not among its cats,
 * an asset the index cannot place. Other cats on the same sat move along.
 * What sits on another sat than `expectedCatId`, runes, and content that could not
 * be checked come back as `leaving`, for `catUtxoConsentRequest`.
 */
export async function readCatUtxoForTransfer(port: CatUtxoContentPort, outpoint: string, expectedCatId: string): Promise<CatUtxoRead> {
  const catId = parseCatId(expectedCatId);
  assertCatCoinUnspent(outpoint, 'transfer');
  const read = await readOrUnknown(port, outpoint);
  if (isRefusal(read) && read.reason === 'spent') throw spentError(outpoint, read, 'transfer');
  const content = isRefusal(read) ? null : read;
  const refused = isRefusal(read) ? read : transferRefusal(read, catId);
  if (!refused) return content ? withRareSats(content) : { content: UNREAD, leaving: null };
  if (refused.reason === 'content-unknown') {
    const leaving = uncheckedLeaving(refused, (a) => a.kind === 'cat' && a.catId === catId);
    if (!leaving) throw new CatUtxoRefusedError(outpoint, refused);
    return { content: refused.content ?? UNREAD, leaving };
  }
  if (refused.reason === 'no-cat' || refused.reason === 'not-on-input' || !content) throw new CatUtxoRefusedError(outpoint, refused);
  const satpoint = satpointOfCat(content, catId);
  return {
    content,
    leaving: {
      refusal: refused,
      assets: content.assets.filter((a) => a.satpoint !== satpoint),
      moved: [],
      runes: content.runeNames.length > 0,
      rareSats: carriesRareSats(content),
      unchecked: false,
    },
  };
}

/**
 * Reads the seller's coin of an accept and applies ord's accept rule with
 * the seller's names. Throws `CatUtxoRefusedError` on what no confirmation
 * lifts: a name given twice, an asset the index cannot place, nothing on
 * the coin, a named item not on it, an item away from offset 0. Runes,
 * items not named, and content that could not be checked come back as
 * `leaving`.
 */
export async function readCatUtxoForAccept(port: CatUtxoContentPort, outpoint: string, expected: NamedCoinContent): Promise<CatUtxoRead> {
  const duplicate = duplicateNameRefusal(expected, null);
  if (duplicate) throw new CatUtxoRefusedError(outpoint, duplicate);
  const read = await readOrUnknown(port, outpoint);
  if (isRefusal(read) && read.reason === 'spent') throw spentError(outpoint, read, 'accept');
  const checked = isRefusal(read) ? uncheckedRead(read, namedIds(expected)) : acceptCheck(read, expected);
  if (isCatUtxoRefusal(checked)) throw new CatUtxoRefusedError(outpoint, checked);
  return checked;
}

function uncheckedRead(r: CatUtxoRefusal, named: { catIds: CatId[]; inscriptionIds: InscriptionId[] }): CatUtxoRead | CatUtxoRefusal {
  const leaving = uncheckedLeaving(r, (a) => (a.kind === 'cat' ? named.catIds.includes(a.catId) : named.inscriptionIds.includes(a.inscriptionId)));
  return leaving ? { content: r.content ?? UNREAD, leaving } : r;
}

/**
 * ord's accept rule on read content, split the way a confirmation needs it.
 * A refusal no confirmation lifts comes first and is the one reported, so a
 * page never shows a reason it then offers no checkbox for: a name given
 * twice, an asset the index cannot place, nothing on the coin, a named item
 * not on it, an item away from offset 0. Only when none of them applies does
 * what leaves beyond the names (content that could not be checked, runes,
 * items not named, in ord's order) come back as `leaving`.
 */
export function acceptCheck(content: CatUtxoContent, expected: NamedCoinContent): CatUtxoRead | CatUtxoRefusal {
  const duplicate = duplicateNameRefusal(expected, content);
  if (duplicate) return duplicate;
  const unknown = contentUnknownRefusal(content);
  const named = namedIds(expected);
  if (unknown) return uncheckedRead(unknown, named);
  if (content.assets.length === 0) return refusal('nothing-on-input', content);
  const hard = notOnInputRefusal(content, named) ?? offsetRefusal(content);
  if (hard) return hard;
  const first = bidAcceptRefusal(content, expected);
  if (!first) return withRareSats(content);
  const notNamed = difference(idsOf(content.assets), named);
  const unnamed = notNamed
    ? content.assets.filter((a) => (a.kind === 'cat' ? notNamed.catIds.includes(a.catId) : notNamed.inscriptionIds.includes(a.inscriptionId)))
    : [];
  return { content, leaving: { refusal: first, assets: unnamed, moved: [], runes: content.runeNames.length > 0, rareSats: carriesRareSats(content), unchecked: false } };
}

/** True for a `CatUtxoRefusal`, false for a `CatUtxoRead`. */
export function isCatUtxoRefusal(x: CatUtxoRead | CatUtxoRefusal): x is CatUtxoRefusal {
  return 'reason' in x;
}
