import type { CatUtxoAsset, CatUtxoAssetPlacement, CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanSetting } from '../cat21-mint/content-scan-setting.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { readRuneBalances } from '../cat21-mint/rune-amount.js';
import type { UtxoContentClassification } from '../cat21-mint/utxo-content.classify.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';
import { cat21OrdFetchReader } from './cats-at-output.js';

/** How many `/inscription` reads of one coin run at the same time. */
export const INSCRIPTION_READS_AT_ONCE = 8;

/**
 * Reads a cat UTXO's content for `assertCatUtxoMovable`: both `/output`
 * answers (ord for inscriptions and runes, cat21-ord for cats), then every
 * cat's and every ord inscription's satpoint, number and sat from `GET
 * /inscription/...` on the index that knows it, a cat by its cat21-ord key
 * (shapes `cat21OrdCatInscriptionFixture`, `ordInscriptionFixture`). "Same sat" is the
 * same satpoint (`<txid>:<vout>:<offset>`), as ord's accept decides it; the sat
 * number is optional (null without `--index-sats`). An asset whose satpoint
 * is missing or names another output comes back with `satpoint: null`, so the
 * refusal can still name it. Throws when an `/inscription` read itself fails.
 */
export async function inspectCatUtxoViaOrd(
  outpoint: string,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; esploraApiUrl: string; contentScan: ContentScanSetting; signal?: AbortSignal },
): Promise<CatUtxoContent> {
  const [c, mempoolSpent] = await Promise.all([
    classifyOutpoint(outpoint, { ...options, catNumbers: false }),
    readOutspend(options.esploraApiUrl, outpoint, options.signal),
  ]);
  // Spent in a block an index has seen, or in the mempool: nothing on it is read.
  if (c.spent || mempoolSpent) return { indexed: c.indexed, assets: [], runeNames: [], runeBalances: null, spent: true };
  const assets = await placeAssets(outpoint, c, options);
  return {
    indexed: c.indexed,
    assets,
    runeNames: c.runes ? Object.keys(c.runes) : [],
    runeBalances: readRuneBalances(c.runes),
    spent: false,
  };
}

/**
 * Every cat and ord inscription of `c` with its satpoint, number and sat, a
 * cat read from cat21-ord and an inscription from ord.
 */
export async function placeAssets(
  outpoint: string,
  c: Pick<UtxoContentClassification, 'catIds' | 'inscriptionIds'>,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; signal?: AbortSignal },
): Promise<CatUtxoAsset[]> {
  const cat21Ord = cat21OrdFetchReader(options.cat21OrdApiUrl, { signal: options.signal });
  const ord = cat21OrdFetchReader(options.ordApiUrl, { signal: options.signal });
  const read = async (reader: typeof ord, path: string): Promise<CatUtxoAssetPlacement & { number: number | null }> => {
    const body = await reader.getJson(path) as { satpoint?: unknown; sat?: unknown; number?: unknown } | null;
    // A satpoint on this output places the asset; anything else (missing, or
    // another output) leaves it unplaced, which `catUtxoRefusal` refuses as
    // unknown content while still naming the asset.
    const raw = typeof body?.satpoint === 'string' ? body.satpoint : '';
    const cut = raw.lastIndexOf(':');
    const offset = Number(raw.slice(cut + 1));
    const satpoint = cut > 0 && raw.slice(0, cut) === outpoint && Number.isSafeInteger(offset) && offset >= 0 ? raw : null;
    const sat = typeof body?.sat === 'number' && Number.isSafeInteger(body.sat) ? body.sat : null;
    const number = typeof body?.number === 'number' && Number.isSafeInteger(body.number) ? body.number : null;
    // No record at all (404) is told apart from a record without a satpoint here.
    return body === null ? { number, satpoint, sat, notFound: true } : { number, satpoint, sat };
  };
  const reads: Array<() => Promise<CatUtxoAsset>> = [
    ...c.catIds.map((catId) => async () => ({ kind: 'cat' as const, catId, ...await read(cat21Ord, `/inscription/${cat21OrdKeyOfCat(catId)}`) })),
    ...c.inscriptionIds.map(normalizeInscriptionId).map((inscriptionId) => async () => (
      { kind: 'inscription' as const, inscriptionId, ...await read(ord, `/inscription/${inscriptionId}`) }
    )),
  ];
  // Every asset is read, in order, a few at a time: a coin can carry hundreds.
  const assets: CatUtxoAsset[] = [];
  for (let i = 0; i < reads.length; i += INSCRIPTION_READS_AT_ONCE) {
    assets.push(...await Promise.all(reads.slice(i, i + INSCRIPTION_READS_AT_ONCE).map((start) => start())));
  }
  return assets;
}

/** The transaction spending an output, as electrs knows it. */
export interface Outspend {
  txid: string;
  /** False while it waits in the mempool. */
  confirmed: boolean;
}

/** `GET /tx/<txid>/outspend/<vout>`: the answer's `spent` flag with the rest of it. Throws when there is no readable yes or no. */
async function fetchOutspend(esploraApiUrl: string, outpoint: string, signal?: AbortSignal): Promise<{ url: string; spent: boolean; body: { txid?: unknown; status?: { confirmed?: unknown } | null } }> {
  const [txid, vout] = outpoint.split(':');
  const url = `${esploraApiUrl.replace(/\/+$/, '')}/tx/${txid}/outspend/${vout}`;
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal });
  if (!response.ok) throw new Error(`electrs ${url} answered ${response.status}`);
  const body = (await response.json()) as { spent?: unknown; txid?: unknown; status?: { confirmed?: unknown } | null };
  if (typeof body?.spent !== 'boolean') throw new Error(`electrs ${url} gave no spent flag`);
  return { url, spent: body.spent, body };
}

/**
 * Whether electrs knows a transaction spending `outpoint`, in a block or in
 * the mempool. Throws when the answer is not a readable yes or no, so the
 * read fails closed and never reads as "not spent".
 */
export async function readOutspend(esploraApiUrl: string, outpoint: string, signal?: AbortSignal): Promise<boolean> {
  return (await fetchOutspend(esploraApiUrl, outpoint, signal)).spent;
}

/** Which transaction spends `outpoint`, null when none does. Throws like `readOutspend`, also when a spend is not named. */
export async function readSpender(esploraApiUrl: string, outpoint: string, signal?: AbortSignal): Promise<Outspend | null> {
  const { url, spent, body } = await fetchOutspend(esploraApiUrl, outpoint, signal);
  if (!spent) return null;
  if (typeof body.txid !== 'string' || typeof body.status?.confirmed !== 'boolean') throw new Error(`electrs ${url} did not name the spending transaction`);
  return { txid: body.txid, confirmed: body.status.confirmed };
}
