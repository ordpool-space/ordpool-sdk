import type { CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdFetchReader } from './cats-at-output.js';

/**
 * Reads a cat UTXO's content for `assertCatUtxoMovable`: both `/output`
 * answers (ord for inscriptions and runes, cat21-ord for cats), then each
 * cat's sat from cat21-ord `GET /inscription/<id>` (`sat`, a number; shape
 * `cat21OrdCatInscriptionFixture`). Throws when a cat's sat cannot be read,
 * which the caller treats as unknown content.
 */
export async function inspectCatUtxoViaOrd(
  outpoint: string,
  options: { ordApiUrl: string; cat21OrdApiUrl: string; signal?: AbortSignal },
): Promise<CatUtxoContent> {
  const c = await classifyOutpoint(outpoint, { ...options, catNumbers: false });
  const reader = cat21OrdFetchReader(options.cat21OrdApiUrl, { signal: options.signal });
  const catSats: number[] = [];
  for (const id of c.catIds) {
    const inscription = await reader.getJson(`/inscription/${id}`);
    const sat = (inscription as { sat?: unknown } | null)?.sat;
    if (typeof sat !== 'number' || !Number.isSafeInteger(sat)) {
      throw new Error(`inspectCatUtxoViaOrd: /inscription/${id} has sat ${JSON.stringify(sat)}`);
    }
    catSats.push(sat);
  }
  return {
    indexed: c.indexed,
    catIds: c.catIds,
    catSats,
    inscriptionIds: c.inscriptionIds,
    runeNames: c.runes ? Object.keys(c.runes) : [],
  };
}
