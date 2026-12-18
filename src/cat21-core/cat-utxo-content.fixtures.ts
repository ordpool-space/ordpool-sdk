import { parseCatId, type CatId } from './cat-id.js';
import type { CatUtxoContent, CatUtxoContentPort } from './cat-utxo-content.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

/** The one cat `oneCatUtxoPort` answers with: the id a seller or buyer names for it. */
export const ONE_CAT_ID: CatId = parseCatId('a'.repeat(64));

/**
 * Test port: every cat UTXO holds exactly one cat and nothing else, both
 * indexes caught up. The shape is `inspectCatUtxoViaOrd`'s answer for such a
 * UTXO, so specs about funding, fees and signing are not refused by the cat
 * UTXO check they do not test.
 */
export const oneCatUtxoPort: CatUtxoContentPort = {
  inspectCatUtxo: async (): Promise<CatUtxoContent> => ({
    indexed: true,
    assets: [{ kind: 'cat', catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }],
    runeNames: [], runeBalances: null,
  }),
};

/**
 * Test port for specs that do not test where assets sit on a coin: every
 * read fails, as a network error does. A coin an inscribe spends for its own
 * sake and that carries something is then named as unchecked, the answer an
 * unread coin gets; a clean coin is never read.
 */
export const unreadCatUtxoPort: CatUtxoContentPort = {
  inspectCatUtxo: async (outpoint: string): Promise<CatUtxoContent> => {
    throw new Error(`no cat coin read in this spec (${outpoint})`);
  },
};
