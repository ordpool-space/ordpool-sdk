import type { CatUtxoAsset, CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdFetchReader } from './cats-at-output.js';

/**
 * Reads a cat UTXO's content for `assertCatUtxoMovable`: both `/output`
 * answers (ord for inscriptions and runes, cat21-ord for cats), then every
 * cat's and every ord inscription's sat and number from `GET
 * /inscription/<id>` on the index that knows it (shapes
 * `cat21OrdCatInscriptionFixture`, `ordInscriptionFixture`). Throws when a
 * sat cannot be read, which the caller treats as unknown content: an asset
 * whose sat is unknown cannot be placed on or off the cat's sat.
 */
export async function inspectCatUtxoViaOrd(
  outpoint: string,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; signal?: AbortSignal },
): Promise<CatUtxoContent> {
  const c = await classifyOutpoint(outpoint, { ...options, catNumbers: false });
  const cat21Ord = cat21OrdFetchReader(options.cat21OrdApiUrl, { signal: options.signal });
  const ord = cat21OrdFetchReader(options.ordApiUrl, { signal: options.signal });
  const read = async (reader: typeof ord, kind: CatUtxoAsset['kind'], id: string): Promise<CatUtxoAsset> => {
    const body = await reader.getJson(`/inscription/${id}`) as { sat?: unknown; number?: unknown } | null;
    const sat = body?.sat;
    if (typeof sat !== 'number' || !Number.isSafeInteger(sat)) {
      throw new Error(`inspectCatUtxoViaOrd: /inscription/${id} has sat ${JSON.stringify(sat)}`);
    }
    const number = typeof body?.number === 'number' && Number.isSafeInteger(body.number) ? body.number : null;
    return { kind, id, number, sat };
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
