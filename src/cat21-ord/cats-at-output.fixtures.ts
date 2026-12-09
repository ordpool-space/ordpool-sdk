/**
 * cat21-ord answers for one minted cat, verbatim.
 *
 * Source: cat21-ord at 486f5338ae45e2329423523c5396d16542eae09d (CAT21_ORD_SHA in
 * e2e/build-pins.env) running `--regtest --index-cat21 --index-sats
 * --index-addresses` in the SDK's e2e/docker-compose.regtest.yml stack, after
 * `seedListedCat` minted three cats (`/status`: `"cats":3`). Captured
 * 2026-10-11 with `curl -H 'Accept: application/json'`. The cat is the third
 * one minted, so its number is 2, not the index in its id (`i0`).
 */

/** `GET /output/1b93…9d37:0`: the mint's output 0, carrying cat #2. */
export const cat21OrdOutputWithCatFixture = {
  address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la',
  confirmations: 1,
  indexed: true,
  cats: ['1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37i0'],
  outpoint: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37:0',
  runes: null,
  sat_ranges: [[9997991540, 9997992086]],
  script_pubkey: '5120ac1b542a9fc6bb49993e89b9c53788bba86878adc2441033a9428ca9e0abed02',
  spent: false,
  transaction: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37',
  value: 546,
} as const;

/** `GET /output/1b93…9d37:1`: the same mint's change output, no cat. */
export const cat21OrdOutputWithoutCatsFixture = {
  address: 'bcrt1qgv7w5fjzz0s9wfguuye2xvt94vk27ne4urmzmu',
  confirmations: 1,
  indexed: true,
  cats: [],
  outpoint: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37:1',
  runes: null,
  sat_ranges: [[9997992086, 9998990540]],
  script_pubkey: '0014433cea264213e057251ce132a33165ab2caf4f35',
  spent: false,
  transaction: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37',
  value: 998454,
} as const;

/** `GET /inscription/1b93…9d37i0`: cat #2. */
export const cat21OrdCatInscriptionFixture = {
  address: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la',
  charms: [],
  child_count: 0,
  children: [],
  content_length: null,
  content_type: null,
  effective_content_type: null,
  fee: 1000,
  height: 107,
  id: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37i0',
  metaprotocol: null,
  next: null,
  number: 2,
  parents: [],
  previous: '641a7befa2f02ff4dfecf38972aee36597b18a24e51724ef9859229855316614i0',
  properties: { gallery: [], attributes: { title: null, traits: {} } },
  rune: null,
  sat: 9997991540,
  satpoint: '1b93c1483cce1bca58d4dee25404865ec54f2a394f63e50f90a6155aac469d37:0:0',
  timestamp: 1791728216,
  value: 546,
  weight: 610,
  size: 235,
  minted_by: 'bcrt1p4sd4g25lc6a5nxf73xuu2dughw5xs79dcfzpqvafg2x2nc9ta5pqq987la',
  block_hash: '1d89b70c3b733978cb2f8fbdfe878d23cfc2ab5481559393aae431de9f9e75a1',
} as const;

/** The plain-text body of cat21-ord's 404 for an output it never saw (`/output/abab…abab:0`). */
export const cat21OrdOutputNotFoundBody = 'output abababababababababababababababababababababababababababababababab:0 not found';

/**
 * `GET /output/97b4…af9a:11` on mainnet cat21-ord (ord.cat21.space), captured
 * 2026-11-18 with `curl -H 'Accept: application/json'`: the funding output the
 * Genesis Cat's mint spent. cat21-ord answers a SPENT output with 200,
 * `spent: true`, `indexed: false` and `sat_ranges: null`, because it drops the
 * sat ranges of an output once it is spent.
 */
export const cat21OrdSpentOutputFixture = {
  address: '3PhEFGZSE4JhMa8JPoX5rf9gUZnsDwCcJt',
  confirmations: 152227,
  indexed: false,
  cats: [],
  outpoint: '97b4ecfe7c015aa35f3a2e0299be09a0dc3d02c6dbcff31a23c80f806a19af9a:11',
  runes: null,
  sat_ranges: null,
  script_pubkey: 'a914f15d0dc87fc1cd6d2395870a7c6a6788854c03ec87',
  spent: true,
  transaction: '97b4ecfe7c015aa35f3a2e0299be09a0dc3d02c6dbcff31a23c80f806a19af9a',
  value: 634426,
} as const;


/**
 * Stock ord `GET /inscription/<id>` for inscription #0, captured from our ord
 * instance (ord.ordpool.space) on 2026-12-08 with `curl -H 'Accept:
 * application/json'`. `sat` is the sat the inscription sits on.
 */
export const ordInscriptionFixture = {
  address: 'bc1pd96xzyue7yvjf24cmu07xasezg3jpm5tyfem4txad5ke2jas4m7qkhe7dy',
  charms: [],
  child_count: 5,
  children: [
    '681b5373c03e3f819231afd9227f54101395299c9e58356bda278e2f32bef2cdi0',
    'b1ef66c2d1a047cbaa6260b74daac43813924378fe08ef8545da4cb79e8fcf00i0',
    '47c7260764af2ee17aa584d9c035f2e5429aefd96b8016cfe0e3f0bcf04869a3i0',
    '1b07f02356aed6ddca37db8226c6292f2953d55ea741d7f58d44427976e7d4eei0',
  ],
  content_length: 793,
  content_type: 'image/png',
  effective_content_type: 'image/png',
  fee: 322,
  height: 767430,
  id: '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0',
  metaprotocol: null,
  next: '26482871f33f1051f450f2da9af275794c0b5f1c61ebf35e4467fb42c2813403i0',
  number: 0,
  parents: [],
  previous: null,
  rune: null,
  sat: 1252201400444387,
  satpoint: '717d25914a1191c30f4c1d709e3ec0e1fab79cc7bf92cd12a93bed68db63416a:0:0',
  timestamp: 1671049920,
  value: 606,
} as const;
