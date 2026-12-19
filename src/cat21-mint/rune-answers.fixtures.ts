import type { CapturedCoinAnswers } from './coin-answers.fixtures.js';

/**
 * Stock ord's answers for a rune, captured unchanged, so a consumer's ord
 * double answers `/rune/<name>` in the shape ord gives.
 *
 * Provenance: the SDK's regtest stack at ordpool-sdk bcd852d5, stock ord with
 * `--regtest --index-sats --index-runes --index-addresses`; `GET` with
 * `Accept: application/json` from a one-off capture spec in the E2E (regtest)
 * workflow, run 50449968964, 2026-12-19 05:44:49 UTC, coin seeded by
 * `seedRuneCoin`. `/rune/` answered the spaced name (`ORDPOOL•PVGOZXBY`)
 * and the unspaced one with the same body.
 */

/* jscpd:ignore-start -- captured answers, verbatim. */
/** Stock ord `/rune/ORDPOOL•PVGOZXBY`. */
const RUNE_ANSWER: Record<string, unknown> = {
  "entry": {
    "block": 108,
    "burned": 0,
    "divisibility": 2,
    "etching": "0a8c9c31f02746adf3fcf867054d33ab9bc0174d6a395b7968ca013846de2686",
    "mints": 0,
    "number": 0,
    "premine": 100000,
    "spaced_rune": "ORDPOOL•PVGOZXBY",
    "symbol": "@",
    "terms": null,
    "timestamp": 1797659083,
    "turbo": true
  },
  "id": "108:1",
  "mintable": false,
  "parent": "0a8c9c31f02746adf3fcf867054d33ab9bc0174d6a395b7968ca013846de2686i0"
};

/** The rune coin's `/output` answers: stock ord (the rune on it) and cat21-ord. */
const RUNE_COIN: CapturedCoinAnswers = {
  outpoint: '16dffa4b93582ffe5bd147263173e8f33f7d12da057b1842a0e41f9ae0f7ac68:0',
  ord: {
  "address": "bcrt1p7pxa7usq5qpzf7lgky0vlmf4vks4z35wlhsc59rvfj8lpyjy9k2s3t9465",
  "confirmations": 1,
  "indexed": true,
  "inscriptions": [],
  "outpoint": "16dffa4b93582ffe5bd147263173e8f33f7d12da057b1842a0e41f9ae0f7ac68:0",
  "runes": {
    "ORDPOOL•PVGOZXBY": {
      "amount": 100000,
      "divisibility": 2,
      "symbol": "@"
    }
  },
  "sat_ranges": [
    [
      5000010000,
      5000020000
    ]
  ],
  "script_pubkey": "5120f04ddf7200a00224fbe8b11ecfed3565a151468efde18a146c4c8ff092442d95",
  "spent": false,
  "transaction": "16dffa4b93582ffe5bd147263173e8f33f7d12da057b1842a0e41f9ae0f7ac68",
  "value": 10000
},
  cat21Ord: {
  "address": "bcrt1p7pxa7usq5qpzf7lgky0vlmf4vks4z35wlhsc59rvfj8lpyjy9k2s3t9465",
  "confirmations": 1,
  "indexed": true,
  "cats": [],
  "outpoint": "16dffa4b93582ffe5bd147263173e8f33f7d12da057b1842a0e41f9ae0f7ac68:0",
  "runes": null,
  "sat_ranges": [
    [
      5000010000,
      5000020000
    ]
  ],
  "script_pubkey": "5120f04ddf7200a00224fbe8b11ecfed3565a151468efde18a146c4c8ff092442d95",
  "spent": false,
  "transaction": "16dffa4b93582ffe5bd147263173e8f33f7d12da057b1842a0e41f9ae0f7ac68",
  "value": 10000
},
  ordInscriptions: {},
  cat21OrdInscriptions: {},
};
/* jscpd:ignore-end */

/**
 * Stock ord's `GET /rune/<name>` answer for the rune the caller names: the
 * captured answer with only `entry.spaced_rune` set to `spacedName` (spelled
 * with `•`, as ord answers it). Every other field is the captured one.
 */
export function runeAnswerFixture(spacedName: string): Record<string, unknown> {
  const answer = JSON.parse(JSON.stringify(RUNE_ANSWER)) as { entry: Record<string, unknown> };
  return { ...answer, entry: { ...answer.entry, spaced_rune: spacedName } };
}

/** The captured rune coin: both `/output` answers, the rune on stock ord's. Serve it with `routesForCoinAnswers`. */
export function runeCoinAnswers(): CapturedCoinAnswers {
  return JSON.parse(JSON.stringify(RUNE_COIN)) as CapturedCoinAnswers;
}
