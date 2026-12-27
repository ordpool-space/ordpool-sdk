import { parseCatId, type CatId } from './cat-id.js';
import { normalizeInscriptionId } from './inscription-id.js';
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
 * UTXO of 546 sats, so specs about funding, fees and signing are not refused by the cat
 * UTXO check they do not test.
 */
export const oneCatUtxoPort: CatUtxoContentPort = {
  inspectCatUtxo: async (): Promise<CatUtxoContent> => ({
    indexed: true,
    assets: [{ kind: 'cat', catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }],
    runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: 546,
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

/**
 * Test port for specs about which funding coin is picked, not about where
 * its assets sit: every coin is indexed and carries one inscription at
 * offset 10 000, past a mint's 546-sat output and an inscribe's commit
 * output, so on a funding coin of 13 689 sats or more it returns home as
 * change and nothing is stated about it. The shape is
 * `inspectCatUtxoViaOrd`'s answer for such a coin.
 */
export const inscriptionOffFirstSat = (idOn: (outpoint: string) => string): CatUtxoContentPort => ({
  inspectCatUtxo: async (outpoint: string): Promise<CatUtxoContent> => ({
    indexed: true,
    assets: [{ kind: 'inscription', inscriptionId: normalizeInscriptionId(idOn(outpoint)), number: 7, satpoint: `${outpoint}:10000`, sat: null }],
    runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
  }),
});

/** The inscription `inscriptionOffFirstSatPort` places, for the scan of the same spec to name. */
export const OFF_FIRST_SAT_ID = `${'e'.repeat(64)}i0`;
export const inscriptionOffFirstSatPort: CatUtxoContentPort = inscriptionOffFirstSat(() => OFF_FIRST_SAT_ID);

/**
 * Test port: every coin is indexed by both indexes and carries nothing, the
 * answer `inspectCatUtxoViaOrd` gives for a plain bitcoin coin.
 */
export const nothingOnCoinPort: CatUtxoContentPort = {
  inspectCatUtxo: async (): Promise<CatUtxoContent> => ({ indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}),
};
