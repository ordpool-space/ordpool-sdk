import { NAMED_ONE_BY_ONE_MAX } from './asset-names.js';
export { NAMED_ONE_BY_ONE_MAX } from './asset-names.js';
import type { CatId } from './cat-id.js';
import type { RuneBalance } from '../cat21-mint/rune-amount.js';
import { FundingUtxo } from '../cat21-fee/coin-selection.helper.js';

/**
 * The framework-agnostic orchestration core's injected ports. Everything that
 * differs per consumer (where UTXOs come from, how deep the content scan goes,
 * how a PSBT is signed, how a tx is broadcast) is one of these four Promise-
 * based interfaces. The core owns the shared sequencing; the consumer owns the
 * ports. No RxJS — plain `async`.
 */

/**
 * A funding UTXO the account can spend. The core derives the PSBT input shape
 * from the wallet's payment address + pubkey (the input adapter), so the port
 * only carries the outpoint + value here. Cat-bearing / asset coins are
 * excluded by the consumer's `UtxosPort` and the core's content-checked
 * selection — never by a size heuristic.
 */
export interface CoreFundingUtxo extends FundingUtxo {
  /**
   * Previous-tx hex. Required only for a legacy (P2PKH) funding input on a real
   * (non-simulation) build — scure needs `nonWitnessUtxo`. Omit for
   * segwit/taproot funding.
   */
  transactionHex?: string;
}

/**
 * What a scan found on one outpoint, in enough detail to ACT on.
 *
 * A bare verdict is not enough for either audience. A person needs to be told
 * which inscription, which rune, which cat, which rare sat, or they cannot
 * consent to losing it; an agent needs the same facts for the same reason, on
 * an API instead of a screen. Both decisions are the same decision, so both get
 * the same information.
 */
export interface UtxoAssetDetail {
  /** Inscription ids sitting on this outpoint. */
  inscriptionIds: string[];
  /** Rune names present, in ord's spelling (spacers included). */
  runeNames: string[];
  /** The CAT-21 cats, by id (mint txid), from a cat21-ord index. */
  catIds: CatId[];
  /**
   * The same cats with their cat numbers, in `catIds` order, so a notice can
   * say "Cat #1234". `number` is null when the
   * number lookup failed; the cat is an asset all the same, and no gate reads
   * this field. Empty when there are no cats. Required, so a port or a mapping
   * that forgets it fails to compile instead of dropping the numbers.
   */
  cats: CatOnOutpoint[];
  /**
   * The sat every cat here sits on, from each cat's record (`sharedCatSat`):
   * null when there are no cats, a cat's sat is not known, or the cats sit on
   * different sats (`cats[i].sat` says where each one sits).
   */
  catSat: number | null;
  /**
   * The rarest sat on the coin. Kept for consumers that render one line;
   * `rareSats` holds every one.
   */
  rareSat: { sat: string; block: number; rarity: string } | null;
  /**
   * The rare sats on the coin, in coin order: each block start (ord's
   * uncommon to mythic) and, where the scan's setting counts them, each rare
   * palindrome sat (`docs/sat-palindrome-mapping.md`), with its offset in the
   * coin. A notice
   * names each of them. Required, so a mapping that forgets it fails to
   * compile instead of dropping all but one.
   */
  rareSats: RareSatOnCoin[];
  /**
   * True when the coin carries more rare sats than `rareSats` lists. The coin
   * was read to that point and is known to carry them, so this is no
   * unchecked content; it is told as "More than N rare sats" and never spent
   * without an explicit pick (`carriesManyAssets`). Required, so a mapping
   * cannot let the first ones pass as all of them.
   */
  moreRareSats: boolean;
  /**
   * True when the scan found what it names here but could not check the rest
   * of the coin: an index had not caught up with it, or its answer
   * lacked what a check reads. What is listed is on the coin; more may be. Such a coin is
   * never treated as named (`namesAssets` is false): its notice says that
   * other content could not be checked, and its cause is `unknown-content`.
   * Required, so a mapping cannot leave a partial answer looking complete.
   */
  incomplete: boolean;
  /**
   * How much of each rune in `runeNames` sits on this outpoint, read from
   * ord's `/output` `runes` map (`readRuneBalances`), so a line says what
   * would be lost. Null when the scan reported no runes map. A rune in
   * `runeNames` without an entry here has an unreadable balance, and its line
   * says the amount is unknown. Required, so a mapping that forgets it fails
   * to compile instead of dropping the amounts.
   */
  runeBalances: Record<string, RuneBalance> | null;
}

/**
 * What makes a sat rare for the content scan: ord's rarity of a block start,
 * or one of the rare palindrome forms (`docs/sat-palindrome-mapping.md`).
 */
export type RareSatKind =
  | 'uncommon' | 'rare' | 'epic' | 'legendary' | 'mythic'
  | 'palindrome-1d' | 'palindrome-2d' | 'palindrome-3d' | 'perfect-palinception' | 'paliblock';

/** One rare sat on an outpoint, where it sits and why it counts. */
export interface RareSatOnCoin {
  /** Sat number, as a decimal string (sats exceed 2^53). */
  sat: string;
  /** Position of the sat within the coin. */
  offset: number;
  /** Block the sat was mined in. */
  block: number;
  kind: RareSatKind;
}

/** One CAT-21 cat on an outpoint: its id (mint txid) and, when known, its cat number. */
export interface CatOnOutpoint {
  catId: CatId;
  number: number | null;
  /** The sat this cat sits on in the output, from its cat21-ord record (`catSatIn`); null when not known. */
  sat: number | null;
}

/**
 * True when `detail` NAMES at least one asset: a non-empty `inscriptionIds`,
 * `runeNames` or `catIds`, a non-null `rareSat`, a non-empty `rareSats` or `moreRareSats`. Those are what
 * a notice or a picker row renders, so they are the only ones that count.
 *
 * An absent detail names nothing, and so does a detail whose three arrays are
 * empty and whose `rareSat` is null: it has the shape of an answer and the
 * content of none. A coin flagged `has-assets` without a naming detail is
 * treated like a coin of unknown content, because a notice that cannot say
 * what is on the coin informs nobody.
 */
export function namesAssets(detail: UtxoAssetDetail | undefined): boolean {
  if (!detail || detail.incomplete) {
    return false;
  }
  return (
    detail.inscriptionIds.length > 0 ||
    detail.runeNames.length > 0 ||
    detail.catIds.length > 0 ||
    detail.rareSat !== null ||
    detail.rareSats.length > 0 ||
    detail.moreRareSats
  );
}

/** How many different rare sats `detail` lists: a sat that is rare in several ways counts once. */
export function countRareSats(detail: Pick<UtxoAssetDetail, 'rareSat' | 'rareSats'>): number {
  return detail.rareSats.length > 0 ? new Set(detail.rareSats.map((r) => r.sat)).size : detail.rareSat ? 1 : 0;
}

/**
 * True when the coin carries so much of one kind that no list of names is
 * read any more: more than `NAMED_ONE_BY_ONE_MAX` inscriptions, runes, cats or
 * rare sats, or more rare sats than the scan lists. Such a coin is never
 * offered for spending on any wallet; only the person's explicit pick spends
 * it (`expert-required`, cause `many-assets`).
 */
export function carriesManyAssets(detail: UtxoAssetDetail | undefined): boolean {
  if (!detail) return false;
  return detail.moreRareSats
    || [detail.inscriptionIds.length, detail.runeNames.length, detail.catIds.length, countRareSats(detail)].some((n) => n > NAMED_ONE_BY_ONE_MAX);
}

/**
 * Content-safety verdict for one outpoint. The core auto-spends only `clean`.
 *
 * Both forms are valid. The object form with a detail that `namesAssets`
 * carries WHAT was found through to the recommendation, which is what lets a
 * caller name the assets rather than say "this coin carries assets". A bare
 * `'has-assets'`, or `{ verdict: 'has-assets' }` without a naming detail, says
 * only that something is there: such a coin is never spent behind a notice,
 * it blocks (`expert-required`) on every wallet topology.
 */
export type UtxoClassification =
  | 'clean'
  | 'has-assets'
  | { verdict: 'clean' | 'has-assets'; assets?: UtxoAssetDetail };

/** Narrow either form to the verdict alone. */
export function classificationVerdict(c: UtxoClassification): 'clean' | 'has-assets' {
  return typeof c === 'string' ? c : c.verdict;
}

/** The detail a classification carries, when it carries any. */
export function classificationAssets(c: UtxoClassification): UtxoAssetDetail | undefined {
  return typeof c === 'string' ? undefined : c.assets;
}

/** Where the account's spendable funding UTXOs come from. */
export interface UtxosPort {
  spendableUtxos(address: string): Promise<CoreFundingUtxo[]>;
}

/**
 * Classifies one outpoint's on-chain content. Every consumer runs the full
 * scan (cats, inscriptions, runes, rare sats): the web surfaces through
 * `UtxoContentScanner`, cat21-wallet through `classifyOutpoint`. The core avoids whatever the port flags as
 * `has-assets`, and lets a separate-payment-address wallet proceed behind a
 * notice only when the port also NAMES the assets (`namesAssets`). Reject to
 * signal a scan failure; the core treats a failed scan as not-auto
 * (expert-mode), never as clean.
 */
export interface ContentScanPort {
  classify(outpoint: string): Promise<UtxoClassification>;
}

export interface SignedTxBytes {
  hex: string;
  weight: number;
}

/**
 * Signs a PSBT. `inputIndexes` constrains which inputs are signed: `'all'` for
 * wallet-built mint/transfer txs (every input is ours), a list for bid flows
 * (e.g. `[0]` for the seller's cat input on accept).
 */
export interface SignPort {
  sign(psbt: Uint8Array, inputIndexes: 'all' | number[]): Promise<SignedTxBytes>;
}

export interface BroadcastOutcome {
  txid: string;
  channel: 'mempool';
}

/** Broadcasts a signed tx to the public mempool through the consumer's node. */
export interface BroadcastPort {
  broadcast(signedTxHex: string): Promise<BroadcastOutcome>;
}

/**
 * Signs a bid's BUYER inputs (1..N) with SIGHASH_ALL WITHOUT finalizing —
 * input 0 (the seller's cat) stays unsigned for the seller to sign at accept
 * time. Returns the partial PSBT bytes: the bid artifact, never broadcast.
 * Distinct from `SignPort.sign`, which finalizes into a broadcast-ready tx.
 */
export interface BidCreateSignPort {
  signBuyerInputs(psbt: Uint8Array, buyerInputIndexes: number[]): Promise<Uint8Array>;
}
