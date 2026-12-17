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
 * A rare sat is not refused: ord does not refuse it either.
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

import { catUtxoRefusedFailure, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';
import { formatRunePile, type RuneBalance } from '../cat21-mint/rune-amount.js';
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import { canonicalCatIds, parseCatId, type CatId } from './cat-id.js';
import { canonicalInscriptionIds, normalizeInscriptionId, type InscriptionId } from './inscription-id.js';
import { errorMessage } from '../wallet/wallet-error.js';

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
}

/** The satpoint of the moved unit: the cats' satpoint. Null when there is no cat. */
export function catUtxoSatpoint(content: CatUtxoContent): string | null {
  return content.assets.find((a) => a.kind === 'cat')?.satpoint ?? null;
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
  /** Accept: a cat or an inscription was named more than once (ord: "inscription X passed more than once"). */
  | 'duplicate-name'
  /** Accept: the outgoing input carries no cat and no inscription (ord: "outgoing input contains no inscriptions"). */
  | 'nothing-on-input'
  /** Accept: the outgoing input carries a cat or an inscription that was not named (ord: "unexpected outgoing inscription"). */
  | 'not-named'
  /** Accept: a named cat or inscription is not on the outgoing input (ord: "outgoing input ... does not contain inscription"). */
  | 'not-on-input'
  /** Accept: a cat or an inscription on the input does not sit at offset 0 (no ord counterpart: deliberate deviation OFA-14). */
  | 'offset-not-zero';

/**
 * Why the content is unknown, for `content-unknown` only. Each one is still a
 * refusal; they differ in what the person or agent should do next.
 */
export type CatUtxoUnknownCause =
  /** The read got no answer: network, abort, an unloaded page. Reading again may work. */
  | { kind: 'read-failed'; detail: string }
  /** An index answered, with a status other than 2xx. */
  | { kind: 'http-status'; status: number; detail: string }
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
}

/**
 * The rule applied to one cat UTXO. Null means everything on it sits on the
 * cat's sat (one unit) and nothing ord would refuse to move with it.
 */
export function catUtxoRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  const unknown = contentUnknownRefusal(content);
  if (unknown) return unknown;
  const cats = content.assets.filter((a) => a.kind === 'cat');
  if (cats.length === 0) return refusal('no-cat', content);
  const satpoint = cats[0].satpoint;
  if (cats.some((c) => c.satpoint !== satpoint)) return refusal('multiple-cats', content);
  if (content.assets.some((a) => a.kind === 'inscription' && a.satpoint !== satpoint)) {
    return refusal('additional-inscriptions', content);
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
  const named = { catIds: canonicalCatIds(expected.catIds), inscriptionIds: canonicalInscriptionIds(expected.inscriptionIds) };
  const notNamed = difference(onInput, named);
  if (notNamed) return refusal('not-named', content, notNamed.catIds, notNamed.inscriptionIds);
  const notOnInput = difference(named, onInput);
  if (notOnInput) return refusal('not-on-input', content, notOnInput.catIds, notOnInput.inscriptionIds);
  const awayFromStart = idsOf(content.assets.filter((a) => satpointOffset(a.satpoint) !== 0));
  if (awayFromStart.catIds.length + awayFromStart.inscriptionIds.length > 0) {
    return refusal('offset-not-zero', content, awayFromStart.catIds, awayFromStart.inscriptionIds);
  }
  return null;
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
function satpointOffset(satpoint: string | null): number {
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
  return { reason, content, unknownCause: null, catIds, inscriptionIds };
}

/**
 * Thrown when a transfer or bid would move a cat UTXO ord refuses to move.
 * Carries the reason and the content read, for the notice and for an agent.
 */
export class CatUtxoRefusedError extends Error {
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
   * The sentence a person reads in a confirmation dialog. Equal to `message`,
   * except on the accept refusals, whose `message` keeps ord's wording and
   * whose sentence names the cats by number.
   */
  readonly userMessage: string;

  constructor(outpoint: string, refusal: CatUtxoRefusal) {
    super(catUtxoRefusalMessage(refusal, outpoint));
    this.name = 'CatUtxoRefusedError';
    this.reason = refusal.reason;
    this.content = refusal.content;
    this.outpoint = outpoint;
    this.unknownCause = refusal.unknownCause;
    this.catIds = refusal.catIds;
    this.inscriptionIds = refusal.inscriptionIds;
    this.userMessage = catUtxoRefusalSentence(refusal) ?? this.message;
  }
}

/** "UNCOMMON•GOODS 1 000", or the name with "amount unknown" when ord gave no readable amount. */
function runeLine(name: string, balances: Record<string, RuneBalance> | null): string {
  const balance = balances?.[name];
  return balance ? `${name} ${formatRunePile(balance)}` : `${name}, amount unknown`;
}

/**
 * How a line names one asset: "Cat #12", a cat without a number by the sat it
 * sits on ("a cat on sat 1234"), "inscription <id>". A cat is never named by
 * an inscription id.
 */
export function catUtxoAssetLabel(a: CatUtxoAsset): string {
  if (a.kind === 'inscription') return `inscription ${a.inscriptionId}`;
  if (a.number !== null) return `Cat #${a.number}`;
  return a.sat !== null ? `a cat on sat ${a.sat}` : 'a cat whose number is not known';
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
function catUtxoRefusalMessage(refusal: CatUtxoRefusal, outpoint: string): string {
  const c = refusal.content;
  const satpoint = c ? catUtxoSatpoint(c) : null;
  const onCatSat = (c?.assets ?? []).filter((a) => a.satpoint === satpoint);
  const elsewhere = (c?.assets ?? []).filter((a) => a.satpoint !== satpoint);
  switch (refusal.reason) {
    case 'content-unknown': {
      const cause = refusal.unknownCause;
      // "Try again once the indexes have caught up" is said only when an index
      // reported it is behind; a read that failed is a different next step.
      if (cause?.kind === 'read-failed') return 'This coin could not be read, so it cannot be moved safely. Try again.';
      if (cause?.kind === 'http-status') return `This coin could not be read (the index answered ${cause.status}), so it cannot be moved safely. Try again.`;
      const unplaced = (c?.assets ?? []).filter((a) => a.satpoint === null);
      if (cause?.kind === 'unplaced' && unplaced.length > 0) {
        return `This coin carries ${unplaced.map(catUtxoAssetLabel).join(', ')}, and the index does not say where on the coin ${unplaced.length === 1 ? 'it sits' : 'they sit'}, so it cannot be moved safely.`;
      }
      return 'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.';
    }
    case 'no-cat':
      return 'This coin carries no cat.';
    // Both name everything on the coin: the unit on the cat's sat, then what
    // sits on another sat.
    case 'multiple-cats':
    case 'additional-inscriptions':
      return `This coin carries ${onCatSat.map(catUtxoAssetLabel).join(', ')} and, on another sat, ${elsewhere.map(catUtxoAssetLabel).join(', ')}. Moving it would move all of them.`;
    case 'runes':
      return `This coin also carries runes (${(c?.runeNames ?? []).map((name) => runeLine(name, c?.runeBalances ?? null)).join(', ')}). Moving it would move them too.`;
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
  }
}

/**
 * The dialog sentence for an accept refusal, naming each id as a cat number
 * where the content knows it. Null on the other reasons, whose message
 * already is that sentence.
 */
function catUtxoRefusalSentence(refusal: CatUtxoRefusal): string | null {
  const assets = refusal.content?.assets ?? [];
  const catName = (id: CatId): string => {
    const asset = assets.find((a) => a.kind === 'cat' && a.catId === id);
    return asset ? catUtxoAssetLabel(asset) : `the cat minted in ${id}`;
  };
  const inscriptionName = (id: InscriptionId): string => `inscription ${id}`;
  const names = [...refusal.catIds.map(catName), ...refusal.inscriptionIds.map(inscriptionName)].join(', ');
  const one = refusal.catIds.length + refusal.inscriptionIds.length === 1;
  switch (refusal.reason) {
    case 'duplicate-name':
      return `${names} is named twice. Name each cat and inscription once.`;
    case 'nothing-on-input':
      return 'This coin carries no cat and no inscription.';
    case 'not-named':
      return `This coin also carries ${names}, which ${one ? 'is' : 'are'} not named. Moving it would move ${one ? 'it' : 'them'} too.`;
    case 'not-on-input':
      return `This coin does not carry ${names}.`;
    case 'offset-not-zero':
      return `${names} ${one ? 'does' : 'do'} not sit on the first sat of this coin. A coin like this cannot be traded for now.`;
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
export async function assertCatUtxoMovable(port: CatUtxoContentPort, outpoint: string): Promise<CatUtxoContent> {
  return checkedRead(port, outpoint, catUtxoRefusal);
}

/**
 * Reads the seller's outgoing input for an accept and throws
 * `CatUtxoRefusedError` on what ord's accept refuses without the names: an
 * unreadable input, runes, an input with nothing on it. Returns every cat and
 * ord inscription on it, wherever it sits, so a page lists what the seller
 * would hand over and an agent receives the same list. The names are checked
 * by `assertBidAcceptable`.
 */
export async function readBidAcceptContent(port: CatUtxoContentPort, outpoint: string): Promise<CatUtxoContent> {
  return checkedRead(port, outpoint, bidAcceptContentRefusal);
}

/**
 * Reads the seller's outgoing input and applies ord's whole accept rule
 * (`bidAcceptRefusal`) with the seller's names. Throws
 * `CatUtxoRefusedError` with the reason and the cats and inscriptions it is
 * about; returns what was read.
 */
export async function assertBidAcceptable(
  port: CatUtxoContentPort,
  outpoint: string,
  expected: NamedCoinContent,
): Promise<CatUtxoContent> {
  const duplicate = duplicateNameRefusal(expected, null);
  if (duplicate) throw new CatUtxoRefusedError(outpoint, duplicate);
  return checkedRead(port, outpoint, (content) => bidAcceptRefusal(content, expected));
}

async function checkedRead(
  port: CatUtxoContentPort,
  outpoint: string,
  rule: (content: CatUtxoContent) => CatUtxoRefusal | null,
): Promise<CatUtxoContent> {
  let content: CatUtxoContent;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch (err) {
    const unknownCause: CatUtxoUnknownCause = err instanceof OrdHttpStatusError
      ? { kind: 'http-status', status: err.status, detail: err.message }
      : { kind: 'read-failed', detail: errorMessage(err) };
    throw new CatUtxoRefusedError(outpoint, { ...refusal('content-unknown', null), unknownCause });
  }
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
  if (err instanceof CatUtxoRefusedError) return catUtxoRefusedFailure(err.message, err.userMessage);
  return otherwise(raw);
}
