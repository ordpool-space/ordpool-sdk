import type { CatUtxoAsset, CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { readRuneBalances } from '../cat21-mint/rune-amount.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdFetchReader } from './cats-at-output.js';

/**
 * Reads a cat UTXO's content for `assertCatUtxoMovable`: both `/output`
 * answers (ord for inscriptions and runes, cat21-ord for cats), then every
 * cat's and every ord inscription's satpoint, number and sat from `GET
 * /inscription/<id>` on the index that knows it (shapes
 * `cat21OrdCatInscriptionFixture`, `ordInscriptionFixture`). "Same sat" is the
 * same satpoint (`<txid>:<vout>:<offset>`), as ord's accept decides it; the sat
 * number is optional (null without `--index-sats`). An asset whose satpoint
 * is missing or names another output comes back with `satpoint: null`, so the
 * refusal can still name it. Throws when an `/inscription` read itself fails.
 */
export async function inspectCatUtxoViaOrd(
  outpoint: string,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; signal?: AbortSignal },
): Promise<CatUtxoContent> {
  const c = await classifyOutpoint(outpoint, { ...options, catNumbers: false });
  const cat21Ord = cat21OrdFetchReader(options.cat21OrdApiUrl, { signal: options.signal });
  const ord = cat21OrdFetchReader(options.ordApiUrl, { signal: options.signal });
  const read = async (reader: typeof ord, kind: CatUtxoAsset['kind'], id: string): Promise<CatUtxoAsset> => {
    const body = await reader.getJson(`/inscription/${id}`) as { satpoint?: unknown; sat?: unknown; number?: unknown } | null;
    // A satpoint on this output places the asset; anything else (missing, or
    // another output) leaves it unplaced, which `catUtxoRefusal` refuses as
    // unknown content while still naming the asset.
    const raw = typeof body?.satpoint === 'string' ? body.satpoint : '';
    const cut = raw.lastIndexOf(':');
    const offset = Number(raw.slice(cut + 1));
    const satpoint = cut > 0 && raw.slice(0, cut) === outpoint && Number.isSafeInteger(offset) && offset >= 0 ? raw : null;
    const sat = typeof body?.sat === 'number' && Number.isSafeInteger(body.sat) ? body.sat : null;
    const number = typeof body?.number === 'number' && Number.isSafeInteger(body.number) ? body.number : null;
    return { kind, id, number, satpoint, sat };
  };
  const assets: CatUtxoAsset[] = [];
  for (const id of c.catIds) assets.push(await read(cat21Ord, 'cat', id));
  for (const id of c.inscriptionIds) assets.push(await read(ord, 'inscription', id));
  return {
    indexed: c.indexed,
    assets,
    runeNames: c.runes ? Object.keys(c.runes) : [],
    runeBalances: readRuneBalances(c.runes),
  };
}
