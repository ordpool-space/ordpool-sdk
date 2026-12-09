import type { CatUtxoAsset, CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdFetchReader } from './cats-at-output.js';

/**
 * Reads a cat UTXO's content for `assertCatUtxoMovable`: both `/output`
 * answers (ord for inscriptions and runes, cat21-ord for cats), then every
 * cat's and every ord inscription's satpoint, number and sat from `GET
 * /inscription/<id>` on the index that knows it (shapes
 * `cat21OrdCatInscriptionFixture`, `ordInscriptionFixture`). "Same sat" is the
 * same satpoint (`<txid>:<vout>:<offset>`), as ord's accept decides it; the sat
 * number is optional (null without `--index-sats`). Throws when
 * a satpoint is missing or names another output, which the caller treats as
 * unknown content: an asset not placed on this output cannot be placed on or
 * off the cat's sat.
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
    const satpoint = typeof body?.satpoint === 'string' ? body.satpoint : '';
    const cut = satpoint.lastIndexOf(':');
    const offset = Number(satpoint.slice(cut + 1));
    if (cut < 0 || satpoint.slice(0, cut) !== outpoint || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error(`inspectCatUtxoViaOrd: /inscription/${id} has satpoint ${JSON.stringify(body?.satpoint)}, not on ${outpoint}`);
    }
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
  };
}
