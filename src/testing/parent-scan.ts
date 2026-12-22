/**
 * A content scan for specs with batch parents: the parent coin carries
 * exactly its parent inscription, as a real scan reports it, and every other
 * coin is clean. `checkActionInputs` requires the parent inscription on the
 * parent coin.
 */
import type { ContentScanPort } from '../cat21-core/ports.js';

export function scanWithParents(parents: ReadonlyArray<{ id: string; utxo: { txid: string; vout: number } }>): ContentScanPort {
  return {
    classify: async (outpoint) => {
      const ids = parents.filter((p) => `${p.utxo.txid}:${p.utxo.vout}` === outpoint).map((p) => p.id);
      if (ids.length === 0) return 'clean';
      return {
        verdict: 'has-assets',
        assets: {
          inscriptionIds: ids, runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null,
          rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
        },
      };
    },
  };
}
