import { findRareSatInRanges, type SatRarity } from '../cat21-mint/sat-rarity.helper.js';
import type { ContentScanPort, UtxoClassification } from '../cat21-core/ports.js';
import { classificationAssets, classificationVerdict } from '../cat21-core/ports.js';
import { coinAssetLines, INCOMPLETE_LINE, type CoinCardContentLine } from '../cat21-fee/coin-card.js';
import { assertActionInput, judgeActionInput } from './action-input-check.js';
import { failInscribe, InscribeInputError, type InscribeErrorCode } from './inscribe-errors.js';
import type { OrdOutputResponse } from '../cat21-mint/utxo-content.types.js';
import type { Network } from '../network.js';
import type { InscribeSatSource } from './inscription-commit.helper.js';
import { findSatOffset } from './sat-offset.js';
import { resolveOrdFetchParams } from './ord-fetch-params.js';
import { deriveOwnedTaprootInput } from './taproot-owned-input.js';

/**
 * Rare-sat discovery for an inscribe screen: which of a wallet's coins hold a
 * notable sat, and where that sat sits in its coin, so a picker can bid
 * "inscribe onto this one" and hand the result straight to `satTarget`.
 *
 * The work is one `GET /output/<outpoint>` per coin against an ord with a sat
 * index (`--index-sats`; the response carries `sat_ranges`), then the SDK's
 * own rarity walk over those ranges. It lives here so every consumer reads
 * ord's sat ranges the same way instead of re-deriving the rarity ladder.
 */

/** What a picker shows for one of the wallet's coins. */
export interface SatPickerRow<T> {
  /** The caller's own coin, handed back untouched so it can go straight into `satTarget`. */
  utxo: T;
  /** The address ord reports the output at; `null` when the lookup failed. */
  address: string | null;
  /**
   * The rarest sat on this coin and where it sits in it, or `null` when the
   * coin holds only common sats (`status: 'scanned'`) or is not known
   * (`'unknown'`). `offset` is what `satTarget` takes.
   */
  rareSat: { sat: number; offset: number; rarity: SatRarity } | null;
  /**
   * `'scanned'` means ord named the coin's sats and the row is the truth about
   * it; `'unknown'` means the lookup failed or ord named no sats for the coin
   * (not in a block yet, spent, an ord without a sat index). An unknown coin
   * was NOT ruled out: a page never says it holds no rare sat.
   */
  status: 'scanned' | 'unknown';
  /**
   * What the whole coin carries, as the content scan reports it, in the lines
   * the page shows next to "Inscribe here" (`coinAssetLines`, plus "Other
   * content on this coin could not be checked" for a partial answer, or the
   * one line for a coin whose scan failed). Empty for a clean coin.
   */
  contentLines: CoinCardContentLine[];
  /**
   * Why inscribing onto this row's rare sat is refused, in words for the
   * person, or null when it may go on. Everything the picker can see on a
   * coin (other assets, content it could not check) is confirmed on the
   * next step instead (`warning`), so this is null on every row today; it
   * stays for a refusal no confirmation lifts.
   */
  refusal: { code: InscribeErrorCode; userMessage: string } | null;
  /**
   * What would go along with this row's rare sat, for the page to show next
   * to "Inscribe here": the named assets (or that the content could not be
   * checked) and the sentence that the person confirms it on the next step.
   * Null for a coin that carries nothing besides the sat, and for a row
   * without a rare sat.
   */
  warning: SatPickerWarning | null;
}

/** The words for what goes along with a chosen sat, confirmed on the next step (`assetConsentRequests`). */
export interface SatPickerWarning {
  lines: CoinCardContentLine[];
  sentence: 'You confirm this on the next step.';
}

export interface FindRareSatsOptions {
  /** Base URL of an ord server with a sat index, e.g. `https://ord.ordpool.space`. */
  ordBaseUrl: string;
  /**
   * The full content scan (cats, inscriptions, runes, rare sats), so a row
   * says what else is on the coin before anyone inscribes onto it. Required:
   * the sat ranges alone cannot see an inscription or a cat.
   */
  scan: ContentScanPort;
  /** Per-request timeout. Default 10 000 ms. */
  timeoutMs?: number;
  /** Requests in flight at once. Default 4. */
  concurrency?: number;
  /** The fetch to use. Default the global `fetch`. */
  fetchFn?: typeof fetch;
}

/**
 * Look up every coin's sat ranges and report the rarest sat each one holds.
 *
 * Rows come back in the order the coins were given, one per coin. A coin whose
 * lookup fails is `status: 'unknown'` rather than "holds nothing", so a screen
 * never tells someone a rare sat is absent when it simply could not ask. ord
 * also answers 200 without sat ranges, for a coin that is not in a block yet,
 * and for every coin when it has no sat index: `'unknown'` too.
 *
 * Pair a picked row with {@link satPaddingRequirement} (against the row's own
 * `address`) to know whether inscribing on it needs a padding coin.
 */
export async function findRareSatsInOutputs<T extends { txid: string; vout: number }>(
  outputs: ReadonlyArray<T>,
  options: FindRareSatsOptions,
): Promise<Array<SatPickerRow<T>>> {
  const { fetchFn, timeoutMs, concurrency, base } = resolveOrdFetchParams(options);

  const rows: Array<SatPickerRow<T>> = outputs.map((utxo) => ({
    utxo, address: null, rareSat: null, status: 'unknown', contentLines: [], refusal: null, warning: null,
  }));

  const scan = async (index: number): Promise<void> => {
    const { txid, vout } = outputs[index];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${base}/output/${txid}:${vout}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) return;
      const out = (await res.json()) as OrdOutputResponse;
      const ranges = out.sat_ranges;
      if (out.indexed === false || !Array.isArray(ranges) || ranges.length === 0) return;
      const rareSat = rareSatOf(ranges);
      let answer: UtxoClassification | 'failed';
      try {
        answer = await options.scan.classify(`${txid}:${vout}`);
      } catch {
        answer = 'failed';
      }
      rows[index] = {
        utxo: outputs[index],
        address: out.address ?? null,
        rareSat,
        status: 'scanned',
        contentLines: contentLinesOf(answer),
        refusal: null,
        warning: rareSat === null ? null : warningOf({ role: 'sat-source', txid, vout, offset: rareSat.offset }, answer),
      };
    } catch {
      // Leaves the row 'unknown': a failed lookup is not an answer.
    } finally {
      clearTimeout(timer);
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < outputs.length) await scan(next++);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, outputs.length) }, worker));
  return rows;
}

/** The lines for what the whole coin carries; empty for a clean coin. */
function contentLinesOf(answer: UtxoClassification | 'failed'): CoinCardContentLine[] {
  if (answer === 'failed') return [{ text: 'What it carries could not be checked.', title: null, href: null }];
  if (classificationVerdict(answer) === 'clean') return [];
  const detail = classificationAssets(answer);
  if (!detail) return [{ text: 'It carries assets that could not be named.', title: null, href: null }];
  return detail.incomplete ? [...coinAssetLines(detail), INCOMPLETE_LINE] : coinAssetLines(detail);
}

/** What goes along with the chosen sat, or null when nothing does. */
function warningOf(expected: Parameters<typeof judgeActionInput>[0], answer: UtxoClassification | 'failed'): SatPickerWarning | null {
  const verdict = judgeActionInput(expected, answer);
  if (verdict.ok) return null;
  const lines = verdict.reason === 'carries-assets'
    ? (verdict.others.incomplete ? [...coinAssetLines(verdict.others), INCOMPLETE_LINE] : coinAssetLines(verdict.others))
    : contentLinesOf(answer);
  return { lines, sentence: 'You confirm this on the next step.' };
}

/** The rarest sat across an output's ranges, with its offset within the output. */
function rareSatOf(
  satRanges: NonNullable<OrdOutputResponse['sat_ranges']>,
): SatPickerRow<unknown>['rareSat'] {
  // ord reports sat numbers as JSON numbers; the rarity walk is in bigint
  // because it does epoch arithmetic, the offset walk in number because that
  // is what the envelope's satpoint takes. Both are exact: the last sat ever
  // mined is far below Number.MAX_SAFE_INTEGER.
  const hit = findRareSatInRanges(satRanges.map(([s, e]) => [BigInt(s), BigInt(e)] as const));
  if (hit === null) return null;
  const sat = Number(hit.sat);
  const offset = findSatOffset(satRanges, sat);
  if (offset === undefined) return null;
  return { sat, offset, rarity: hit.rarity };
}

/**
 * Turn a picked row into the {@link InscribeSatSource} that `satTarget` kind
 * `in-utxo` takes, deriving the two byte-level fields from the wallet's
 * ordinals public key rather than leaving each consumer to do it:
 *
 *   - `scriptPubKey` is the coin's P2TR OUTPUT script, built from the TWEAKED
 *     output key.
 *   - `tapInternalKey` is the UNTWEAKED x-only internal key, which is what a
 *     key-path signer signs with.
 *
 * Getting those two the wrong way round builds a commit that looks right and
 * cannot be spent, so the derivation runs through the same
 * `buildInputScript` the rest of the SDK signs with, and the result is checked
 * against the address ord reported for the coin: a key that does not produce
 * that address is the wrong key, and throws rather than building silently.
 *
 * Returns `null` when there is nothing to target, which is a row holding no
 * rare sat and a row whose lookup failed (`status: 'unknown'`), so a picker
 * can map its rows without filtering first. Throws for a row with a
 * `refusal`: that coin carries something besides the sat and is not spent.
 */
export function inscribeSatSourceFromRow<T extends { txid: string; vout: number; value: number }>(
  row: SatPickerRow<T>,
  args: { ordinalsPublicKey: string | Uint8Array; network: Network },
): InscribeSatSource | null {
  if (row.status !== 'scanned' || row.rareSat === null || row.address === null) return null;
  if (row.refusal !== null) {
    failInscribe(row.refusal.code, `sat source ${row.utxo.txid}:${row.utxo.vout} is refused: ${row.refusal.userMessage}`, row.refusal.userMessage,
      { role: 'sat-source', outpoint: `${row.utxo.txid}:${row.utxo.vout}` });
  }
  const address = row.address;

  const { scriptPubKey, tapInternalKey } = deriveOwnedTaprootInput(
    address, args.ordinalsPublicKey, args.network,
    { notTaproot: 'sat-utxo-must-be-taproot', notOwned: 'sat-utxo-key-mismatch' },
    'That coin is not at your wallet\'s ordinals address, so your wallet cannot sign for it.',
  );
  return {
    txid: row.utxo.txid,
    vout: row.utxo.vout,
    value: row.utxo.value,
    scriptPubKey,
    tapInternalKey,
    address,
    offset: row.rareSat.offset,
  };
}
