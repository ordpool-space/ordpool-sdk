import type { CatUtxoAsset, CatUtxoAssetPlacement, CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanSetting } from '../cat21-mint/content-scan-setting.js';
import { afterSomethingFound, partContents } from '../cat21-core/unanswered-read.js';
import { withinReadLimit } from '../cat21-core/request-limit.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { foundOnCoin } from '../cat21-mint/utxo-content.classify.js';
import { readRuneBalances } from '../cat21-mint/rune-amount.js';
import { classifyOutpoint, partClassifications } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';
import { cat21OrdFetchReader, type ReadOptions } from './cats-at-output.js';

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
 * refusal can still name it. Throws when a read fails, unless another answer
 * already says the coin is spent; what was found on the coin all the same is
 * kept beside the error (`partContents`). The time limit is one per request, so a coin
 * with many assets is read to the end however long that takes.
 */
export async function inspectCatUtxoViaOrd(
  outpoint: string,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; esploraApiUrl: string; contentScan: ContentScanSetting } & ReadOptions,
): Promise<CatUtxoContent> {
  const [output, spending] = await Promise.allSettled([
    classifyOutpoint(outpoint, { ...options, catNumbers: false }),
    readOutspendStatus(options.esploraApiUrl, outpoint, options.signal, options.timeoutMs, options.fetch),
  ]);
  // With one index silent, what the other lists.
  const found = output.status === 'fulfilled' ? output.value : partClassifications.of(output.reason, outpoint);
  const outspend = spending.status === 'fulfilled' ? spending.value : null;
  // One answer that says spent is enough, also when the other read failed:
  // nothing on the coin is read, and no confirmation lifts it. Whether the
  // spender is confirmed only electrs says: ord asks Core with the mempool
  // included (`gettxout`), so its `spent` stands for both.
  if (found?.spent || (outspend !== null && outspend !== 'unspent')) {
    return { indexed: found?.indexed ?? false, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: true, ...(outspend === 'mempool' ? { spentInMempool: true as const } : {}) };
  }
  const failed = output.status === 'rejected' ? output : spending.status === 'rejected' ? spending : null;
  if (found === null || (failed && !foundOnCoin(found))) throw failed?.reason;
  const c = found;
  const cat21Ord = cat21OrdFetchReader(options.cat21OrdApiUrl, { signal: options.signal, timeoutMs: options.timeoutMs, fetch: options.fetch });
  const ord = cat21OrdFetchReader(options.ordApiUrl, { signal: options.signal, timeoutMs: options.timeoutMs, fetch: options.fetch });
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
  const reads = [
    ...c.catIds.map((catId) => {
      const asset = { kind: 'cat' as const, catId };
      return { asset, start: async (): Promise<CatUtxoAsset> => ({ ...asset, ...await read(cat21Ord, `/inscription/${cat21OrdKeyOfCat(catId)}`) }) };
    }),
    ...c.inscriptionIds.map(normalizeInscriptionId).map((inscriptionId) => {
      const asset = { kind: 'inscription' as const, inscriptionId };
      return { asset, start: async (): Promise<CatUtxoAsset> => ({ ...asset, ...await read(ord, `/inscription/${inscriptionId}`) }) };
    }),
  ];
  // Every asset is read, in order, a few at a time: a coin can carry hundreds.
  // After a read that fails, the ones still to come are not asked for: they are named without number and place.
  const assets: CatUtxoAsset[] = [];
  let unread: { reason: unknown } | null = failed;
  let isAsking = true;
  for (let i = 0; i < reads.length; i += INSCRIPTION_READS_AT_ONCE) {
    const some = reads.slice(i, i + INSCRIPTION_READS_AT_ONCE);
    const answers = isAsking ? await Promise.allSettled(some.map((r) => r.start())) : [];
    const failure = answers.find((a) => a.status === 'rejected');
    if (failure) isAsking = false;
    unread ??= failure ?? null;
    assets.push(...some.map((r, at) => {
      const answer = answers[at];
      return answer?.status === 'fulfilled' ? answer.value : { ...r.asset, number: null, satpoint: null, sat: null };
    }));
  }
  const content: CatUtxoContent = {
    indexed: c.indexed,
    assets,
    runeNames: c.runes ? Object.keys(c.runes) : [],
    runeBalances: readRuneBalances(c.runes),
    rareSats: c.rareSats,
    moreRareSats: c.moreRareSats,
    spent: false,
    valueSats: c.valueSats,
  };
  // Where something was not read, whether ord has spoken about runes all the same.
  const runesChecked = c.runesChecked ? { runesChecked: true } : {};
  if (unread) throw partContents.keep(afterSomethingFound(unread.reason), outpoint, { ...content, ...runesChecked, indexed: false });
  return content.indexed ? content : { ...content, ...runesChecked };
}

/** `readOutspendStatus` as a yes or no. */
export async function readOutspend(esploraApiUrl: string, outpoint: string, signal?: AbortSignal): Promise<boolean> {
  return (await readOutspendStatus(esploraApiUrl, outpoint, signal)) !== 'unspent';
}

/**
 * Whether electrs knows a transaction spending `outpoint`, in a block or in
 * the mempool (`GET /tx/<txid>/outspend/<vout>`). Throws when the answer is
 * not a readable yes or no, so the read fails closed and never reads as
 * "not spent". 'spent' stands for a spender whose own state the answer does
 * not say.
 */
export async function readOutspendStatus(esploraApiUrl: string, outpoint: string, signal?: AbortSignal, timeoutMs?: number, ownFetch?: typeof fetch): Promise<'unspent' | 'mempool' | 'block' | 'spent'> {
  const [txid, vout] = outpoint.split(':');
  const url = `${esploraApiUrl.replace(/\/+$/, '')}/tx/${txid}/outspend/${vout}`;
  const body = await withinReadLimit({ signal, timeoutMs }, async (own) => {
    const response = await (ownFetch ?? fetch)(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: own });
    if (!response.ok) throw new Error(`electrs ${url} answered ${response.status}`);
    return (await response.json()) as { spent?: unknown; status?: { confirmed?: unknown } };
  });
  if (typeof body?.spent !== 'boolean') throw new Error(`electrs ${url} gave no spent flag`);
  if (!body.spent) return 'unspent';
  if (typeof body.status?.confirmed !== 'boolean') return 'spent';
  return body.status.confirmed ? 'block' : 'mempool';
}
