import type { CatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat, catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
} from './utxo-content.types.js';

/**
 * Canonical `/output` answers for tests: real responses, captured unchanged,
 * one coin per content kind. Consumers build their ord mocks from here, so a
 * mock cannot drift from the classifier, and `utxo-content.fixtures.spec.ts`
 * asserts each one still classifies the way its name claims.
 *
 * Source of every capture:
 *   - Stack: the SDK's regtest stack (`e2e/docker-compose.regtest.yml`) at the
 *     `e2e/build-pins.env` shas: cat21-ord `d28bf2b8876d0826996a64bfac6239c45805ead7`
 *     (ord 0.27.0 base), bitcoind 30, ordpool-electrs
 *     `a3e638ed9d88525c5dbf8d4404a57e0a8932eac5`.
 *   - Stock ord: that cat21-ord image run with `--regtest --index-sats
 *     --index-runes --index-addresses` (no `--index-cat21`). cat21-ord: the same
 *     image with `--regtest --index-cat21 --index-sats --index-addresses`.
 *   - Command: `GET /output/<outpoint>` with `Accept: application/json` on each,
 *     from a one-off capture spec in the SDK's E2E (regtest) workflow, runs
 *     48298753766 (clean, cat, rune, rare sat; 2026-12-09 12:39 to 12:41 UTC)
 *     and 48306869257 (inscribed; 2026-12-09 13:22 UTC); the rare sat from a
 *     dispatched run of the same workflow, 48315914029 (2026-12-09 13:48 UTC),
 *     on a fresh stack mined to height 2118.
 *   - `/status` at capture time: stock ord `"inscriptions":154,"runes":3`,
 *     cat21-ord `"cats":155,"cursed_cats":0`, both at height 721.
 *
 * Every captured coin sits on common sats except the two notable-sat ones,
 * so each fixture carries exactly the asset its name says.
 */

/** The pair of answers the scanner fetches for one outpoint. */
export interface OutputFixture {
  /** From the FULL ord: inscriptions, runes, sat ranges. */
  ord: OrdOutputResponse;
  /** From cat21-ord: cats. */
  cat21Ord: Cat21OrdOutputResponse;
}

/**
 * Outpoint `d1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad:1`:
 * a payment of 100 000 sats funded by `fundCommonSats`, carrying nothing.
 */
const CLEAN_ORD = {
  address: 'bcrt1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vd7avc4',
  confirmations: 1,
  indexed: true,
  inscriptions: [],
  outpoint: 'd1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad:1',
  runes: {},
  sat_ranges: [[664999899946, 664999999946]],
  script_pubkey: '00145f176c2474d45b0800a2df96a4852edd965c24ac',
  spent: false,
  transaction: 'd1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad',
  value: 100000,
} as const;
const CLEAN_CAT21_ORD = {
  address: 'bcrt1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vd7avc4',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: 'd1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad:1',
  runes: null,
  sat_ranges: [[664999899946, 664999999946]],
  script_pubkey: '00145f176c2474d45b0800a2df96a4852edd965c24ac',
  spent: false,
  transaction: 'd1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad',
  value: 100000,
} as const;

/**
 * Outpoint `b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71:0`:
 * stock ord's `wallet inscribe --postage 10000sat`, inscription
 * `b484e7b2…bc71i0`. Not a cat: the reveal of ord's own wallet has lockTime 0.
 */
const INSCRIBED_ORD = {
  address: 'bcrt1pghy7qntply24jssppg4a8022qcp00d36tgnnq049jdna5lkpjrsqdm48ar',
  confirmations: 1,
  indexed: true,
  inscriptions: ['b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71i0'],
  outpoint: 'b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71:0',
  runes: {},
  sat_ranges: [[664998999826, 664999009826]],
  script_pubkey: '512045c9e04d61f9155942010a2bd3bd4a0602f7b63a5a27303ea59367da7ec190e0',
  spent: false,
  transaction: 'b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71',
  value: 10000,
} as const;
const INSCRIBED_CAT21_ORD = {
  address: 'bcrt1pghy7qntply24jssppg4a8022qcp00d36tgnnq049jdna5lkpjrsqdm48ar',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: 'b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71:0',
  runes: null,
  sat_ranges: [[664998999826, 664999009826]],
  script_pubkey: '512045c9e04d61f9155942010a2bd3bd4a0602f7b63a5a27303ea59367da7ec190e0',
  spent: false,
  transaction: 'b484e7b21ff8c08a3b0bcbce94d0c11e26d5a2465130626f09acc908208bbc71',
  value: 10000,
} as const;

/**
 * Outpoint `4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9:0`:
 * a 546-sat CAT-21 mint (`seedListedCat`), cat #155.
 */
const CAT_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  inscriptions: [],
  outpoint: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9:0',
  runes: {},
  sat_ranges: [[3085311499672, 3085311500218]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9',
  value: 546,
} as const;
const CAT_CAT21_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  cats: ['4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9i0'],
  outpoint: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9:0',
  runes: null,
  sat_ranges: [[3085311499672, 3085311500218]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9',
  value: 546,
} as const;

/** cat21-ord `GET /inscription/4bcd30b7…dea9i0` from the same capture run: cat #155. */
const CAT_INSCRIPTION = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  charms: [],
  child_count: 0,
  children: [],
  content_length: null,
  content_type: null,
  effective_content_type: null,
  fee: 1000,
  height: 726,
  id: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9i0',
  metaprotocol: null,
  next: null,
  number: 155,
  parents: [],
  previous: 'b89767f5ea6f5b24b612dd32811e34cf5a9582e09c4e36c12d0c3c95be71cfa5i0',
  properties: { gallery: [], attributes: { title: null, traits: {} } },
  rune: null,
  sat: 3085311499672,
  satpoint: '4bcd30b75dc6ecf6145085afb359c48852e09542860a8aa886db0cf3c19cdea9:0:0',
  timestamp: 1796820003,
  value: 546,
  weight: 609,
  size: 234,
  minted_by: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  block_hash: '541020fcd3ec5aa8869fc747b52f13d56f5001e8fea1b4915705f956a7cd528d',
} as const;

/**
 * Outpoint `123969bbb1d8b0db0305f49cf8a6319e6db2fcffc66731f750d273dfd1c1aa91:0`:
 * 1000.00 of the rune `ORDPOOL•PSNYYLKJ` sent by stock ord's wallet
 * (`seedRuneCoin`). cat21-ord runs without `--index-runes`, so its `runes` is null.
 */
const RUNE_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  inscriptions: [],
  outpoint: '123969bbb1d8b0db0305f49cf8a6319e6db2fcffc66731f750d273dfd1c1aa91:0',
  runes: { 'ORDPOOL•PSNYYLKJ': { amount: 100000, divisibility: 2, symbol: '@' } },
  sat_ranges: [[685000010000, 685000020000]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: '123969bbb1d8b0db0305f49cf8a6319e6db2fcffc66731f750d273dfd1c1aa91',
  value: 10000,
} as const;
const RUNE_CAT21_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: '123969bbb1d8b0db0305f49cf8a6319e6db2fcffc66731f750d273dfd1c1aa91:0',
  runes: null,
  sat_ranges: [[685000010000, 685000020000]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: '123969bbb1d8b0db0305f49cf8a6319e6db2fcffc66731f750d273dfd1c1aa91',
  value: 10000,
} as const;

/**
 * Outpoint `de481fb6a693678560749fd29447451cb34bb0b83fc78633ef84c2cade256c4f:0`:
 * a coin opening on the first sat of block 147 (147 x 5 000 000 000 =
 * 735 000 000 000), which ord rates `uncommon` (`seedRareSatCoin`).
 */
const UNCOMMON_SAT_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  inscriptions: [],
  outpoint: 'de481fb6a693678560749fd29447451cb34bb0b83fc78633ef84c2cade256c4f:0',
  runes: {},
  sat_ranges: [[735000000000, 735050000000]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: 'de481fb6a693678560749fd29447451cb34bb0b83fc78633ef84c2cade256c4f',
  value: 50000000,
} as const;
const UNCOMMON_SAT_CAT21_ORD = {
  address: 'bcrt1pyngmkhxxnt5xhjgghpaklfyt8g69nd6fkpj4es6kp7nfyx5uxxaspqm854',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: 'de481fb6a693678560749fd29447451cb34bb0b83fc78633ef84c2cade256c4f:0',
  runes: null,
  sat_ranges: [[735000000000, 735050000000]],
  script_pubkey: '512024d1bb5cc69ae86bc908b87b6fa48b3a3459b749b0655cc3560fa6921a9c31bb',
  spent: false,
  transaction: 'de481fb6a693678560749fd29447451cb34bb0b83fc78633ef84c2cade256c4f',
  value: 50000000,
} as const;

/**
 * Outpoint `c28a8c6136bfc3f389fa225885795e50ac4d808dd859bad4d1e1d8b42b197188:0`:
 * 100 000 sats paid from vout 0 of block 2016's coinbase, so it opens on sat
 * 10 080 000 000 000 (2016 x 5 000 000 000). ord numbers sats by the mainnet
 * subsidy schedule on every chain, and its `/sat/10080000000000` answered
 * `"block":2016,"offset":0,"rarity":"rare","charms":["coin","rare"]` in the
 * same run: the first sat of a difficulty-adjustment period.
 */
const RARE_SAT_ORD = {
  address: 'bcrt1pyplc2vwyvwf7gmpajnqymc8lslq9u2ue7hgmelzdkyzfqc65yyjs76z3lg',
  confirmations: 1,
  indexed: true,
  inscriptions: [],
  outpoint: 'c28a8c6136bfc3f389fa225885795e50ac4d808dd859bad4d1e1d8b42b197188:0',
  runes: {},
  sat_ranges: [[10080000000000, 10080000100000]],
  script_pubkey: '5120207f8531c46393e46c3d94c04de0ff87c05e2b99f5d1bcfc4db1049063542125',
  spent: false,
  transaction: 'c28a8c6136bfc3f389fa225885795e50ac4d808dd859bad4d1e1d8b42b197188',
  value: 100000,
} as const;
const RARE_SAT_CAT21_ORD = {
  address: 'bcrt1pyplc2vwyvwf7gmpajnqymc8lslq9u2ue7hgmelzdkyzfqc65yyjs76z3lg',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: 'c28a8c6136bfc3f389fa225885795e50ac4d808dd859bad4d1e1d8b42b197188:0',
  runes: null,
  sat_ranges: [[10080000000000, 10080000100000]],
  script_pubkey: '5120207f8531c46393e46c3d94c04de0ff87c05e2b99f5d1bcfc4db1049063542125',
  spent: false,
  transaction: 'c28a8c6136bfc3f389fa225885795e50ac4d808dd859bad4d1e1d8b42b197188',
  value: 100000,
} as const;

/**
 * The answer of an ord that has not indexed an output yet. Not capturable on
 * demand (it exists only between bitcoind seeing a block and ord indexing it),
 * so it is DERIVED from a captured answer, changing only what ord changes:
 * `indexed` is `contains_output(&outpoint)` (false without a UTXO entry) and
 * `sat_ranges` is `list(outpoint)` (`None`, so `null`, without one), in
 * cat21-ord d28bf2b8 `src/index.rs:2658-2729` (`get_output_info`) and
 * `:1937-1955` (`list`). The inscription and rune lists are read from tables
 * that have no row yet, so they answer empty (`[]`, `{}`), as the captured
 * clean coin does. Same answer shape as the captured spent output
 * (`cat21OrdSpentOutputFixture`: `indexed: false`, `sat_ranges: null`).
 */
function unindexed<T extends { indexed: boolean; sat_ranges: unknown }>(captured: T): Omit<T, 'indexed' | 'sat_ranges'> & { indexed: false; sat_ranges: null } {
  return { ...captured, indexed: false, sat_ranges: null };
}

/** Copy of a captured answer, so a caller mutating its fixture cannot change the next one. */
function copy<T>(answer: T): T {
  return JSON.parse(JSON.stringify(answer)) as T;
}

/** A coin safe to spend as funding: indexed by both, carrying nothing. Captured. */
export function cleanOutputFixture(): OutputFixture {
  return { ord: copy(CLEAN_ORD) as unknown as OrdOutputResponse, cat21Ord: copy(CLEAN_CAT21_ORD) as unknown as Cat21OrdOutputResponse };
}

/**
 * A coin carrying one ord inscription. Captured. Passing `inscriptionId`
 * replaces only the id in ord's `inscriptions` list, so a test can name its
 * own inscription on the captured answer.
 */
export function inscribedOutputFixture(inscriptionId: string = INSCRIBED_ORD.inscriptions[0]): OutputFixture {
  return {
    ord: { ...copy(INSCRIBED_ORD), inscriptions: [inscriptionId] } as unknown as OrdOutputResponse,
    cat21Ord: copy(INSCRIBED_CAT21_ORD) as unknown as Cat21OrdOutputResponse,
  };
}

/**
 * cat21-ord's `GET /inscription/<key>` answer for a cat, the captured cat
 * #155 with `id` (cat21-ord's key), `number` and `satpoint` set to the
 * caller's cat, so the number lookup the scan makes finds a matching record.
 * `satpoint` defaults to the first sat of the mint output; a cat on another
 * coin passes the satpoint on that coin.
 */
export function catInscriptionFixture(catId: CatId, catNumber: number, satpoint = `${catId}:0:0`): typeof CAT_INSCRIPTION {
  return { ...copy(CAT_INSCRIPTION), id: cat21OrdKeyOfCat(catId), number: catNumber, satpoint } as unknown as typeof CAT_INSCRIPTION;
}

/**
 * A coin carrying one CAT-21 cat. Captured (cat #155). Cats come from
 * cat21-ord, not the full ord. Passing `catId` / `catNumber` replaces only the
 * key in cat21-ord's `cats` list and the key and number of `catInscription`.
 *
 * `catInscription` is cat21-ord's `/inscription/<key>` answer for the same
 * cat: route it beside the two `/output` answers so the scan's number lookup
 * names the cat instead of meeting a 404.
 */
export function catOutputFixture(
  catId: CatId = catIdOfCat21OrdKey(CAT_CAT21_ORD.cats[0]),
  catNumber: number = CAT_INSCRIPTION.number,
): OutputFixture & { catInscription: typeof CAT_INSCRIPTION } {
  return {
    ord: copy(CAT_ORD) as unknown as OrdOutputResponse,
    cat21Ord: { ...copy(CAT_CAT21_ORD), cats: [cat21OrdKeyOfCat(catId)] } as unknown as Cat21OrdOutputResponse,
    catInscription: catInscriptionFixture(catId, catNumber),
  };
}

/**
 * A coin carrying a rune balance. Captured. Passing `runeName` renames only
 * the key of ord's `runes` map; the amount, divisibility and symbol stay the
 * captured ones (1000.00 `@`).
 */
export function runeOutputFixture(runeName: string = 'ORDPOOL•PSNYYLKJ'): OutputFixture {
  return {
    ord: { ...copy(RUNE_ORD), runes: { [runeName]: copy(RUNE_ORD.runes['ORDPOOL•PSNYYLKJ']) } } as unknown as OrdOutputResponse,
    cat21Ord: copy(RUNE_CAT21_ORD) as unknown as Cat21OrdOutputResponse,
  };
}

/** A coin opening on a rare sat (the first sat of block 2016, a difficulty adjustment). Captured. */
export function rareSatOutputFixture(): OutputFixture {
  return { ord: copy(RARE_SAT_ORD) as unknown as OrdOutputResponse, cat21Ord: copy(RARE_SAT_CAT21_ORD) as unknown as Cat21OrdOutputResponse };
}

/** A coin opening on an uncommon sat (the first sat of block 147). Captured. */
export function uncommonSatOutputFixture(): OutputFixture {
  return { ord: copy(UNCOMMON_SAT_ORD) as unknown as OrdOutputResponse, cat21Ord: copy(UNCOMMON_SAT_CAT21_ORD) as unknown as Cat21OrdOutputResponse };
}

/**
 * An output neither ord has indexed: the captured clean coin as both would
 * answer before indexing its block (see `unindexed`). Use it to prove a
 * consumer fails CLOSED: its empty lists are "no answer", not "no assets".
 */
export function notIndexedOutputFixture(): OutputFixture {
  return {
    ord: unindexed(copy(CLEAN_ORD)) as unknown as OrdOutputResponse,
    cat21Ord: unindexed(copy(CLEAN_CAT21_ORD)) as unknown as Cat21OrdOutputResponse,
  };
}

/**
 * The full ord has indexed the output and sees nothing; cat21-ord is behind
 * (a separate process that lags independently). The ord half is the captured
 * clean coin, the cat21-ord half is the same coin as cat21-ord answers before
 * indexing it (see `unindexed`). A classifier that only checked the full ord
 * would call this clean and spend a freshly landed cat for fees.
 */
export function cat21LaggingOutputFixture(): OutputFixture {
  return {
    ord: copy(CLEAN_ORD) as unknown as OrdOutputResponse,
    cat21Ord: unindexed(copy(CLEAN_CAT21_ORD)) as unknown as Cat21OrdOutputResponse,
  };
}
