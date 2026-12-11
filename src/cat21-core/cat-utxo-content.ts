/**
 * What sits on the UTXO a transfer or an offer moves, and whether ord would
 * move it.
 *
 * ord refuses to send or sell an output that carries more than the one thing
 * being moved:
 *
 * - `wallet send`: "cannot send ... output contains additional inscriptions"
 *   (`cat21-ord/src/wallet/transaction_builder.rs:214-225`) and refuses an
 *   output carrying runes (`src/wallet.rs:1032-1037`).
 * - `wallet offer accept`: refuses an outgoing output with runes
 *   (`src/subcommand/wallet/offer/accept.rs:59-64`) or with more than one
 *   inscription (`:66-75`).
 *
 * An offer on a cat or an inscription is an offer on its SAT. Everything on
 * the cat's sat (its bonus cats, an ord inscription on the same sat) is one
 * unit: no transaction can separate it, so it moves together and is never
 * refused. Every transfer and offer we build carries `nLockTime=21` and mints
 * a bonus cat onto the sat the moved cat already sits on (output 0, offset
 * 0), so a cat that has been moved once shares its sat with its bonus cat for
 * good. cat21-ord's accept counts them as several inscriptions and refuses;
 * we do not (deliberate deviation OFA-04 in `docs/ord-wallet-parity-mapping.md`).
 *
 * Anything on ANOTHER sat of the same output is the "additional" content ord
 * refuses: a cat or an ord inscription on another sat, and any rune. Moving it
 * anyway hands it to the recipient or buyer without anyone having said so.
 * A rare sat is not refused: ord does not refuse it either.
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
import { OrdHttpStatusError } from '../cat21-ord/ord-http-status-error.js';
import { errorMessage } from '../wallet/wallet-error.js';

/** One cat or ord inscription on the cat UTXO, with where on the output it sits. */
export interface CatUtxoAsset {
  kind: 'cat' | 'inscription';
  /** Inscription id (`<txid>i<n>`); a cat's id is its cat21-ord inscription id. */
  id: string;
  /** The cat number, or the ord inscription number; null when the lookup did not give one. */
  number: number | null;
  /**
   * Where it sits, from `/inscription/<id>` `satpoint` (`<txid>:<vout>:<offset>`).
   * Two assets with the same satpoint sit on the same sat. Null when the index
   * gave no satpoint, or one on another output: the asset cannot be placed, so
   * the UTXO is refused as unknown content, with the asset named.
   */
  satpoint: string | null;
  /** The sat number (`/inscription/<id>` `sat`), null when the index runs without `--index-sats`. Display only. */
  sat: number | null;
}

/** The cat UTXO's content as both indexes report it. */
export interface CatUtxoContent {
  /** True only when ord AND cat21-ord have indexed this output. */
  indexed: boolean;
  /** Every cat (cat21-ord) and every ord inscription (ord) on the output, with its sat. */
  assets: CatUtxoAsset[];
  /** Rune names on the output, in ord's spelling. */
  runeNames: string[];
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
  | 'runes';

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
}

/**
 * The rule applied to one cat UTXO. Null means everything on it sits on the
 * cat's sat (one unit) and nothing ord would refuse to move with it.
 */
export function catUtxoRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  if (!content.indexed) return { reason: 'content-unknown', content, unknownCause: { kind: 'not-indexed' } };
  if (content.assets.some((a) => a.satpoint === null)) return { reason: 'content-unknown', content, unknownCause: { kind: 'unplaced' } };
  const cats = content.assets.filter((a) => a.kind === 'cat');
  if (cats.length === 0) return { reason: 'no-cat', content, unknownCause: null };
  const satpoint = cats[0].satpoint;
  if (cats.some((c) => c.satpoint !== satpoint)) return { reason: 'multiple-cats', content, unknownCause: null };
  if (content.assets.some((a) => a.kind === 'inscription' && a.satpoint !== satpoint)) {
    return { reason: 'additional-inscriptions', content, unknownCause: null };
  }
  if (content.runeNames.length > 0) return { reason: 'runes', content, unknownCause: null };
  return null;
}

/**
 * Thrown when a transfer or offer would move a cat UTXO ord refuses to move.
 * Carries the reason and the content read, for the notice and for an agent.
 */
export class CatUtxoRefusedError extends Error {
  readonly reason: CatUtxoRefusalReason;
  readonly content: CatUtxoContent | null;
  readonly outpoint: string;
  /** Why the content is unknown, on `content-unknown`; null on every other reason. */
  readonly unknownCause: CatUtxoUnknownCause | null;

  constructor(outpoint: string, refusal: CatUtxoRefusal) {
    super(catUtxoRefusalMessage(refusal));
    this.name = 'CatUtxoRefusedError';
    this.reason = refusal.reason;
    this.content = refusal.content;
    this.outpoint = outpoint;
    this.unknownCause = refusal.unknownCause;
  }
}

/** "Cat #12", "inscription <id>": how a line names one asset. */
export function catUtxoAssetLabel(a: CatUtxoAsset): string {
  if (a.kind === 'cat') return a.number !== null ? `Cat #${a.number}` : `cat ${a.id}`;
  return `inscription ${a.id}`;
}

/**
 * The sentence a person reads in a confirmation dialog. It says "this coin"
 * and never the outpoint: the dialog already shows which coin, and a raw
 * outpoint at the start of a sentence reads as noise. The outpoint stays on
 * `CatUtxoRefusedError.outpoint` for code and agents.
 */
function catUtxoRefusalMessage(refusal: CatUtxoRefusal): string {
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
      return `This coin also carries runes (${c?.runeNames.join(', ')}). Moving it would move them too.`;
  }
}

/**
 * Reads the cat UTXO through the port and throws `CatUtxoRefusedError` when
 * it must not move. A rejected read is unknown content, with the cause kept
 * (`read-failed`, or `http-status` for an `OrdHttpStatusError`). Returns what was
 * read: every asset on the cat's sat, which moves with it.
 */
export async function assertCatUtxoMovable(port: CatUtxoContentPort, outpoint: string): Promise<CatUtxoContent> {
  let content: CatUtxoContent;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch (err) {
    const unknownCause: CatUtxoUnknownCause = err instanceof OrdHttpStatusError
      ? { kind: 'http-status', status: err.status, detail: err.message }
      : { kind: 'read-failed', detail: errorMessage(err) };
    throw new CatUtxoRefusedError(outpoint, { reason: 'content-unknown', content: null, unknownCause });
  }
  const refusal = catUtxoRefusal(content);
  if (refusal) throw new CatUtxoRefusedError(outpoint, refusal);
  return content;
}

/**
 * The failure fields an orchestrator writes when a preview or an accept
 * fails. A refused cat UTXO speaks for itself (what is on it, why it does not
 * move); anything else goes to `otherwise`.
 */
export function catUtxoAwareFailure(err: unknown, otherwise: (raw: string) => TxFailureFieldsSet, raw: string): TxFailureFieldsSet {
  if (err instanceof CatUtxoRefusedError) return catUtxoRefusedFailure(err.message);
  return otherwise(raw);
}
