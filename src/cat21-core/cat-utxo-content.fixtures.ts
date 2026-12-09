import type { CatUtxoContent, CatUtxoContentPort } from './cat-utxo-content.js';

/**
 * Test port: every cat UTXO holds exactly one cat and nothing else, both
 * indexes caught up. The shape is `inspectCatUtxoViaOrd`'s answer for such a
 * UTXO, so specs about funding, fees and signing are not refused by the cat
 * UTXO check they do not test.
 */
export const oneCatUtxoPort: CatUtxoContentPort = {
  inspectCatUtxo: async (): Promise<CatUtxoContent> => ({
    indexed: true,
    catIds: ['a'.repeat(64) + 'i0'],
    catSats: [1_000_000],
    inscriptionIds: [],
    runeNames: [],
  }),
};
