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
 * Under cat21-ord a cat is the inscription being moved. A cat on another sat
 * of the same output, any ord inscription, or any rune is the "additional"
 * content: moving it anyway hands it to the recipient or buyer without anyone
 * having said so. A rare sat is not refused: ord does not refuse it either.
 *
 * Cats on the SAME sat are one unit and never refused. Every transfer and
 * offer we build carries `nLockTime=21` and mints a bonus cat onto the sat
 * the moved cat already sits on (output 0, offset 0), so a cat that has been
 * moved once shares its sat with its bonus cat for good. cat21-ord's accept
 * counts them as two inscriptions and refuses; we do not, because no
 * transaction can separate them (deviation OFA-04 in
 * `docs/ord-wallet-parity-mapping.md`). ord inscriptions count on top of
 * cat21-ord, which ignores them: the HQ rule "refuse an output that carries
 * other inscriptions or runes" binds both indexes.
 *
 * The answer must come from BOTH indexes having indexed the output, because
 * each answers an unindexed output with empty fields (see
 * `classifyUtxoContent`). Unknown content is refused, never read as "only the
 * cat".
 */

import { catUtxoRefusedFailure, type TxFailureFieldsSet } from '../cat21-broadcast/tx-failure-message.js';

/** The cat UTXO's content as both indexes report it. */
export interface CatUtxoContent {
  /** True only when ord AND cat21-ord have indexed this output. */
  indexed: boolean;
  /** CAT-21 cats on the output, from cat21-ord. */
  catIds: string[];
  /** The sat each cat in `catIds` sits on, in the same order (cat21-ord `/inscription/<id>` `sat`). */
  catSats: number[];
  /** ord inscriptions on the output. */
  inscriptionIds: string[];
  /** Rune names on the output, in ord's spelling. */
  runeNames: string[];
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
  /** One of the two indexes has not indexed the output, or the read failed. */
  | 'content-unknown'
  /** The output carries no cat at all. */
  | 'no-cat'
  /** Cats on more than one sat of the output (ord: additional inscriptions). */
  | 'multiple-cats'
  /** An ord inscription besides the cat (ord: additional inscriptions). */
  | 'additional-inscriptions'
  /** Runes on the output (ord: output contains runes). */
  | 'runes';

export interface CatUtxoRefusal {
  reason: CatUtxoRefusalReason;
  /** What was read, so a person and an agent both see what is on the coin. */
  content: CatUtxoContent | null;
}

/**
 * ord's rule applied to one cat UTXO. Null means it holds exactly one cat
 * and nothing ord would refuse to move with it.
 */
export function catUtxoRefusal(content: CatUtxoContent): CatUtxoRefusal | null {
  if (!content.indexed) return { reason: 'content-unknown', content };
  if (content.catIds.length === 0) return { reason: 'no-cat', content };
  if (new Set(content.catSats).size > 1) return { reason: 'multiple-cats', content };
  if (content.inscriptionIds.length > 0) return { reason: 'additional-inscriptions', content };
  if (content.runeNames.length > 0) return { reason: 'runes', content };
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

  constructor(outpoint: string, refusal: CatUtxoRefusal) {
    super(catUtxoRefusalMessage(outpoint, refusal));
    this.name = 'CatUtxoRefusedError';
    this.reason = refusal.reason;
    this.content = refusal.content;
    this.outpoint = outpoint;
  }
}

function catUtxoRefusalMessage(outpoint: string, refusal: CatUtxoRefusal): string {
  const c = refusal.content;
  switch (refusal.reason) {
    case 'content-unknown':
      return `The content of ${outpoint} is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.`;
    case 'no-cat':
      return `${outpoint} carries no cat.`;
    case 'multiple-cats':
      return `${outpoint} carries cats on ${new Set(c?.catSats).size} different sats (${c?.catIds.join(', ')}). Moving it would move all of them.`;
    case 'additional-inscriptions':
      return `${outpoint} also carries ${c?.inscriptionIds.length === 1 ? 'an inscription' : 'inscriptions'} (${c?.inscriptionIds.join(', ')}). Moving it would move ${c?.inscriptionIds.length === 1 ? 'it' : 'them'} too.`;
    case 'runes':
      return `${outpoint} also carries runes (${c?.runeNames.join(', ')}). Moving it would move them too.`;
  }
}

/**
 * Reads the cat UTXO through the port and throws `CatUtxoRefusedError` when
 * ord would refuse to move it. A rejected read is unknown content.
 */
export async function assertCatUtxoMovable(port: CatUtxoContentPort, outpoint: string): Promise<void> {
  let content: CatUtxoContent;
  try {
    content = await port.inspectCatUtxo(outpoint);
  } catch {
    throw new CatUtxoRefusedError(outpoint, { reason: 'content-unknown', content: null });
  }
  const refusal = catUtxoRefusal(content);
  if (refusal) throw new CatUtxoRefusedError(outpoint, refusal);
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
