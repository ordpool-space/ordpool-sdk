/**
 * Captured `/output` and `/inscription` answers of stock ord and cat21-ord
 * for whole coins, so a spec that stubs the network serves every request the
 * SDK's coin read makes (`inspectCatUtxoViaOrd` reads `/output` on both, then
 * `/inscription/<id>` for each ord inscription on stock ord and each cat on
 * cat21-ord, for the satpoint, sat and number). One table per coin, URL to
 * answer, from `routesForCoinAnswers`, so every consumer stubs the same routes.
 *
 * Source of every capture, verbatim, nothing edited:
 *   - Stack: the SDK's regtest stack (`e2e/docker-compose.regtest.yml`) at the
 *     `e2e/build-pins.env` shas of ordpool-sdk 6002322: cat21-ord
 *     `d28bf2b8876d0826996a64bfac6239c45805ead7`, ordpool-electrs
 *     `a3e638ed9d88525c5dbf8d4404a57e0a8932eac5`. Stock ord: that image with
 *     `--regtest --index-sats --index-runes --index-addresses`; cat21-ord: with
 *     `--regtest --index-cat21 --index-sats --index-addresses`.
 *   - Command: `GET` with `Accept: application/json` from a one-off capture
 *     spec in the E2E (regtest) workflow, run 50396667599, 2026-12-18 between
 *     21:58:40 and 21:59:16 UTC, coins seeded by `seedInscribedCoin` and
 *     `seedCatCoin` (`extras.inscriptionAt: 1000`, `extras.inscriptionOnCatSat`).
 *   - `/status` at capture: stock ord `"inscriptions"` 1, 2, 3 at heights 103,
 *     108, 112, one per coin in that order.
 *   - `catAtOffset700CoinAnswers`: the same stack at ordpool-sdk bcd852d5,
 *     E2E (regtest) run 50449968964, 2026-12-19 05:44:59 UTC, coin seeded by
 *     `seedCatCoin` with `extras.catOffset: 700`.
 */

/** The answers for one coin: both `/output`s and every asset's `/inscription`. */
export interface CapturedCoinAnswers {
  /** `<txid>:<vout>`. */
  outpoint: string;
  /** Stock ord `/output/<outpoint>`. */
  ord: Record<string, unknown>;
  /** cat21-ord `/output/<outpoint>`. */
  cat21Ord: Record<string, unknown>;
  /** Stock ord `/inscription/<id>` for every ord inscription on the coin, by id. */
  ordInscriptions: Record<string, Record<string, unknown>>;
  /** cat21-ord `/inscription/<key>` for every cat on the coin, by cat21-ord key. */
  cat21OrdInscriptions: Record<string, Record<string, unknown>>;
  /** electrs `GET /tx/<txid>/outspend/<vout>`; without it the captured unspent answer (`OUTSPEND_ANSWERS.unspent`). */
  outspend?: Record<string, unknown>;
}

/**
 * electrs' `GET /tx/<txid>/outspend/<vout>` for one output, unspent, spent
 * in the mempool and spent in a block, and stock ord's and cat21-ord's
 * `/output` for it once spent in a block. Captured on the regtest stack,
 * run 50457582245 (probe/capture-outspend), 2026-12-19T07:06Z, output
 * ee19d357…c49e:1, spent by 837fc7d4…c3d4.
 */
export const OUTSPEND_ANSWERS = {
  unspent: {
    "spent": false
  } as Record<string, unknown>,
  mempool: {
    "spent": true,
    "txid": "837fc7d41a55eb09108900624e43b11dbbad498d71bba230d19cde7f9a80c3d4",
    "vin": 0,
    "status": {
      "confirmed": false
    }
  } as Record<string, unknown>,
  block: {
    "spent": true,
    "txid": "837fc7d41a55eb09108900624e43b11dbbad498d71bba230d19cde7f9a80c3d4",
    "vin": 0,
    "status": {
      "confirmed": true,
      "block_height": 103,
      "block_hash": "19a967556d1b947bafdf5e85f674682de4593aac360e5d4c76b1d00690f2527a",
      "block_time": 1797663979
    }
  } as Record<string, unknown>,
  ordOutputSpent: {
    "address": "bcrt1pxjkuha5gd3dwmmpgy3gdamtg6uxwcqx5pulh7alqhjzh5yzqjxjq2yx8mv",
    "confirmations": 2,
    "indexed": false,
    "inscriptions": [],
    "outpoint": "ee19d357e0e208e146f155e29d598c5317cb43b5ecd3d86290f1843d6472c49e:1",
    "runes": {},
    "sat_ranges": null,
    "script_pubkey": "512034adcbf6886c5aedec282450deed68d70cec00d40f3f7f77e0bc857a104091a4",
    "spent": true,
    "transaction": "ee19d357e0e208e146f155e29d598c5317cb43b5ecd3d86290f1843d6472c49e",
    "value": 100000
  } as Record<string, unknown>,
  cat21OrdOutputSpent: {
    "address": "bcrt1pxjkuha5gd3dwmmpgy3gdamtg6uxwcqx5pulh7alqhjzh5yzqjxjq2yx8mv",
    "confirmations": 2,
    "indexed": false,
    "cats": [],
    "outpoint": "ee19d357e0e208e146f155e29d598c5317cb43b5ecd3d86290f1843d6472c49e:1",
    "runes": null,
    "sat_ranges": null,
    "script_pubkey": "512034adcbf6886c5aedec282450deed68d70cec00d40f3f7f77e0bc857a104091a4",
    "spent": true,
    "transaction": "ee19d357e0e208e146f155e29d598c5317cb43b5ecd3d86290f1843d6472c49e",
    "value": 100000
  } as Record<string, unknown>,
};

/* jscpd:ignore-start -- captured answers, verbatim: two of cat21-ord's /inscription answers share
   most fields by nature, and editing them to differ would falsify the capture. */
/** `inscribed-at-0`, captured 2026-12-18T21:58:40.766Z. */
const INSCRIBED_AT_0: CapturedCoinAnswers = {
  outpoint: '192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7:0',
  ord: {
  "address": "bcrt1pm72ne5pk02amws7xlyfcfga8hhv3wepv7sagncf5dy3khj0fwpdsgp0eqc",
  "confirmations": 1,
  "indexed": true,
  "inscriptions": [
    "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7i0"
  ],
  "outpoint": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7:0",
  "runes": {},
  "sat_ranges": [
    [
      5000000000,
      5000010000
    ]
  ],
  "script_pubkey": "5120df953cd0367abbb743c6f91384a3a7bdd917642cf43a89e13469236bc9e9705b",
  "spent": false,
  "transaction": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7",
  "value": 10000
},
  cat21Ord: {
  "address": "bcrt1pm72ne5pk02amws7xlyfcfga8hhv3wepv7sagncf5dy3khj0fwpdsgp0eqc",
  "confirmations": 1,
  "indexed": true,
  "cats": [],
  "outpoint": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7:0",
  "runes": null,
  "sat_ranges": [
    [
      5000000000,
      5000010000
    ]
  ],
  "script_pubkey": "5120df953cd0367abbb743c6f91384a3a7bdd917642cf43a89e13469236bc9e9705b",
  "spent": false,
  "transaction": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7",
  "value": 10000
},
  ordInscriptions: {
  "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7i0": {
    "address": "bcrt1pm72ne5pk02amws7xlyfcfga8hhv3wepv7sagncf5dy3khj0fwpdsgp0eqc",
    "charms": [
      "coin",
      "uncommon"
    ],
    "child_count": 0,
    "children": [],
    "content_length": 61,
    "content_type": "text/plain;charset=utf-8",
    "effective_content_type": "text/plain;charset=utf-8",
    "fee": 306,
    "height": 103,
    "id": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7i0",
    "metaprotocol": null,
    "next": null,
    "number": 0,
    "parents": [],
    "previous": null,
    "properties": {
      "gallery": [],
      "attributes": {
        "title": null,
        "traits": {}
      }
    },
    "rune": null,
    "sat": 5000000000,
    "satpoint": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7:0:0",
    "timestamp": 1797631124,
    "value": 10000,
    "weight": 610,
    "size": 328,
    "minted_by": "bcrt1pm72ne5pk02amws7xlyfcfga8hhv3wepv7sagncf5dy3khj0fwpdsgp0eqc",
    "block_hash": "170821b58fbb9808846dc3cf6336e8396b5a5a232f9b7a2aa135737a26d07e5f"
  }
},
  cat21OrdInscriptions: {},
};
/** `cat-with-inscription-at-1000`, captured 2026-12-18T21:59:00.937Z. */
const CAT_WITH_INSCRIPTION_AT_1000: CapturedCoinAnswers = {
  outpoint: '53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd:0',
  ord: {
  "address": "bcrt1peakgev2fl3w09qe65q39akdqmcfmn47ypgl6mgr9fq3ylwn907vq888erm",
  "confirmations": 1,
  "indexed": true,
  "inscriptions": [
    "7539e40d654f557031c3b70e0680b764c8a72c8d8c8c3b0d3f83fa855b9b1756i0"
  ],
  "outpoint": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd:0",
  "runes": {},
  "sat_ranges": [
    [
      14999996180,
      14999997180
    ],
    [
      20000000000,
      20000000546
    ],
    [
      19998997180,
      19998998634
    ]
  ],
  "script_pubkey": "5120cf6c8cb149fc5cf2833aa0225ed9a0de13b9d7c40a3fada06548224fba657f98",
  "spent": false,
  "transaction": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd",
  "value": 3000
},
  cat21Ord: {
  "address": "bcrt1peakgev2fl3w09qe65q39akdqmcfmn47ypgl6mgr9fq3ylwn907vq888erm",
  "confirmations": 1,
  "indexed": true,
  "cats": [
    "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90ddi0"
  ],
  "outpoint": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd:0",
  "runes": null,
  "sat_ranges": [
    [
      14999996180,
      14999997180
    ],
    [
      20000000000,
      20000000546
    ],
    [
      19998997180,
      19998998634
    ]
  ],
  "script_pubkey": "5120cf6c8cb149fc5cf2833aa0225ed9a0de13b9d7c40a3fada06548224fba657f98",
  "spent": false,
  "transaction": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd",
  "value": 3000
},
  ordInscriptions: {
  "7539e40d654f557031c3b70e0680b764c8a72c8d8c8c3b0d3f83fa855b9b1756i0": {
    "address": "bcrt1peakgev2fl3w09qe65q39akdqmcfmn47ypgl6mgr9fq3ylwn907vq888erm",
    "charms": [
      "coin",
      "uncommon"
    ],
    "child_count": 0,
    "children": [],
    "content_length": 61,
    "content_type": "text/plain;charset=utf-8",
    "effective_content_type": "text/plain;charset=utf-8",
    "fee": 282,
    "height": 106,
    "id": "7539e40d654f557031c3b70e0680b764c8a72c8d8c8c3b0d3f83fa855b9b1756i0",
    "metaprotocol": null,
    "next": null,
    "number": 1,
    "parents": [],
    "previous": "192146ab3e589c5aeb788836a8566e1527b02a8adc726c8226368d71fc0c6da7i0",
    "properties": {
      "gallery": [],
      "attributes": {
        "title": null,
        "traits": {}
      }
    },
    "rune": null,
    "sat": 20000000000,
    "satpoint": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd:0:1000",
    "timestamp": 1797631130,
    "value": 3000,
    "weight": 562,
    "size": 316,
    "minted_by": "bcrt1qr6edezqtphz0xtae53xe3m5ue2gw73m2lzu780",
    "block_hash": "53299dd3707eec404e04be62f4ca4cfcaf8567076bedf942b3f61a90cc8701d6"
  }
},
  cat21OrdInscriptions: {
  "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90ddi0": {
    "address": "bcrt1peakgev2fl3w09qe65q39akdqmcfmn47ypgl6mgr9fq3ylwn907vq888erm",
    "charms": [],
    "child_count": 0,
    "children": [],
    "content_length": null,
    "content_type": null,
    "effective_content_type": null,
    "fee": 3000,
    "height": 108,
    "id": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90ddi0",
    "metaprotocol": null,
    "next": null,
    "number": 0,
    "parents": [],
    "previous": null,
    "properties": {
      "gallery": [],
      "attributes": {
        "title": null,
        "traits": {}
      }
    },
    "rune": null,
    "sat": 14999996180,
    "satpoint": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90dd:0:0",
    "timestamp": 1797631136,
    "value": 3000,
    "weight": 1153,
    "size": 532,
    "minted_by": "bcrt1peakgev2fl3w09qe65q39akdqmcfmn47ypgl6mgr9fq3ylwn907vq888erm",
    "block_hash": "40708e7a0e500c551504598699d3c99fb1bd614f74e6b96ea5677ff40d89f537"
  }
},
};
/** `cat-with-inscription-on-cat-sat`, captured 2026-12-18T21:59:15.779Z. */
const CAT_WITH_INSCRIPTION_ON_CAT_SAT: CapturedCoinAnswers = {
  outpoint: '3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb:0',
  ord: {
  "address": "bcrt1pe0c80cfxj2lglvlnjtkjnyq9t0s08rt95zaafn7cvky3mdee4rmqvr7hup",
  "confirmations": 1,
  "indexed": true,
  "inscriptions": [
    "230ffa17317a6cc8fe21f565f36b6c0fd528164e8f5bee2d112c2b3f5a4cb6dai0"
  ],
  "outpoint": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb:0",
  "runes": {},
  "sat_ranges": [
    [
      25000000000,
      25000000600
    ]
  ],
  "script_pubkey": "5120cbf077e12692be8fb3f392ed2990055be0f38d65a0bbd4cfd865891db739a8f6",
  "spent": false,
  "transaction": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb",
  "value": 600
},
  cat21Ord: {
  "address": "bcrt1pe0c80cfxj2lglvlnjtkjnyq9t0s08rt95zaafn7cvky3mdee4rmqvr7hup",
  "confirmations": 1,
  "indexed": true,
  "cats": [
    "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fbi0"
  ],
  "outpoint": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb:0",
  "runes": null,
  "sat_ranges": [
    [
      25000000000,
      25000000600
    ]
  ],
  "script_pubkey": "5120cbf077e12692be8fb3f392ed2990055be0f38d65a0bbd4cfd865891db739a8f6",
  "spent": false,
  "transaction": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb",
  "value": 600
},
  ordInscriptions: {
  "230ffa17317a6cc8fe21f565f36b6c0fd528164e8f5bee2d112c2b3f5a4cb6dai0": {
    "address": "bcrt1pe0c80cfxj2lglvlnjtkjnyq9t0s08rt95zaafn7cvky3mdee4rmqvr7hup",
    "charms": [
      "coin",
      "uncommon"
    ],
    "child_count": 0,
    "children": [],
    "content_length": 61,
    "content_type": "text/plain;charset=utf-8",
    "effective_content_type": "text/plain;charset=utf-8",
    "fee": 282,
    "height": 110,
    "id": "230ffa17317a6cc8fe21f565f36b6c0fd528164e8f5bee2d112c2b3f5a4cb6dai0",
    "metaprotocol": null,
    "next": null,
    "number": 2,
    "parents": [],
    "previous": "7539e40d654f557031c3b70e0680b764c8a72c8d8c8c3b0d3f83fa855b9b1756i0",
    "properties": {
      "gallery": [],
      "attributes": {
        "title": null,
        "traits": {}
      }
    },
    "rune": null,
    "sat": 25000000000,
    "satpoint": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb:0:0",
    "timestamp": 1797631146,
    "value": 600,
    "weight": 562,
    "size": 316,
    "minted_by": "bcrt1qe29uxqk8j6tma0zhy2fcm4572ccryd69jfwyrl",
    "block_hash": "1bcb5a41bb2bd16cb5b2db07730c875205c9c39ae48a06e9bc892d41af6739ac"
  }
},
  cat21OrdInscriptions: {
  "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fbi0": {
    "address": "bcrt1pe0c80cfxj2lglvlnjtkjnyq9t0s08rt95zaafn7cvky3mdee4rmqvr7hup",
    "charms": [
      "coin",
      "uncommon"
    ],
    "child_count": 0,
    "children": [],
    "content_length": null,
    "content_type": null,
    "effective_content_type": null,
    "fee": 3000,
    "height": 112,
    "id": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fbi0",
    "metaprotocol": null,
    "next": null,
    "number": 1,
    "parents": [],
    "previous": "53da2bf16a982ea6f0d31bfa383fdfe0e4cb0f8cd04625fda839a036af7f90ddi0",
    "properties": {
      "gallery": [],
      "attributes": {
        "title": null,
        "traits": {}
      }
    },
    "rune": null,
    "sat": 25000000000,
    "satpoint": "3d45ff6ac07d2b0baaeea38dc9698be842a836eab9e984760d116ef1820195fb:0:0",
    "timestamp": 1797631151,
    "value": 600,
    "weight": 880,
    "size": 382,
    "minted_by": "bcrt1pe0c80cfxj2lglvlnjtkjnyq9t0s08rt95zaafn7cvky3mdee4rmqvr7hup",
    "block_hash": "39c94a64843578bbbf7878009679d0f3442c52ee2a96c6c2dff49a515fe315ad"
  }
},
};
/** `cat-at-offset-700`, captured 2026-12-19T05:44:59.897Z (run 50449968964): a cat moved behind 700 plain sats, nothing else on the coin. */
const CAT_AT_OFFSET_700: CapturedCoinAnswers = {
  outpoint: '482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c:0',
  ord: {
  "address": "bcrt1pfkzw0y39vnr274mskl80gqhn9dhkapr4fnr6rpn8z9m87y76mk7qzv7lkc",
  "confirmations": 1,
  "indexed": true,
  "inscriptions": [],
  "outpoint": "482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c:0",
  "runes": {},
  "sat_ranges": [
    [
      54999996480,
      54999997180
    ],
    [
      19999994880,
      19999997180
    ]
  ],
  "script_pubkey": "51204d84e7922564c6af5770b7cef402f32b6f6e84754cc7a1866711767f13daddbc",
  "spent": false,
  "transaction": "482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c",
  "value": 3000
},
  cat21Ord: {
  "address": "bcrt1pfkzw0y39vnr274mskl80gqhn9dhkapr4fnr6rpn8z9m87y76mk7qzv7lkc",
  "confirmations": 1,
  "indexed": true,
  "cats": [
    "ff788dc387edd81b118ff6381db9249940419361766257dbf3422a56d9086606i0"
  ],
  "outpoint": "482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c:0",
  "runes": null,
  "sat_ranges": [
    [
      54999996480,
      54999997180
    ],
    [
      19999994880,
      19999997180
    ]
  ],
  "script_pubkey": "51204d84e7922564c6af5770b7cef402f32b6f6e84754cc7a1866711767f13daddbc",
  "spent": false,
  "transaction": "482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c",
  "value": 3000
},
  ordInscriptions: {},
  cat21OrdInscriptions: {
    'ff788dc387edd81b118ff6381db9249940419361766257dbf3422a56d9086606i0': {
  "address": "bcrt1pfkzw0y39vnr274mskl80gqhn9dhkapr4fnr6rpn8z9m87y76mk7qzv7lkc",
  "charms": [],
  "child_count": 0,
  "children": [],
  "content_length": null,
  "content_type": null,
  "effective_content_type": null,
  "fee": 3000,
  "height": 113,
  "id": "ff788dc387edd81b118ff6381db9249940419361766257dbf3422a56d9086606i0",
  "metaprotocol": null,
  "next": null,
  "number": 0,
  "parents": [],
  "previous": null,
  "properties": {
    "gallery": [],
    "attributes": {
      "title": null,
      "traits": {}
    }
  },
  "rune": null,
  "sat": 19999994880,
  "satpoint": "482182497ea8ff36fb6003003b72afb9bada6db3cc044acc1dd85ebafba3ac9c:0:700",
  "timestamp": 1797659091,
  "value": 3000,
  "weight": 832,
  "size": 370,
  "minted_by": "bcrt1q7gz8vfsqc9t299sqey0dlxkcd34qnn39nh2adv",
  "block_hash": "65fb7cd07b250083d59212f76f96bb3168daff7c88da31d64cd6a1dce6a1d395"
},
  },
};
/* jscpd:ignore-end */

/** Copy of a captured answer, so a caller mutating it cannot change the next one. */
function copyOf(answers: CapturedCoinAnswers): CapturedCoinAnswers {
  return JSON.parse(JSON.stringify(answers)) as CapturedCoinAnswers;
}

/** A coin with one ord inscription on its first sat (10 000 sats); that sat is regtest block 1's first, uncommon. Captured. */
export function inscribedAt0CoinAnswers(): CapturedCoinAnswers {
  return copyOf(INSCRIBED_AT_0);
}

/** A cat coin (3 000 sats): the cat on the first sat, an ord inscription at offset 1000 on an uncommon sat (a block's first). Captured. */
export function catWithInscriptionAt1000CoinAnswers(): CapturedCoinAnswers {
  return copyOf(CAT_WITH_INSCRIPTION_AT_1000);
}

/** A cat coin (600 sats) whose first sat carries the cat and an ord inscription; that sat is uncommon (a block's first). Captured. */
export function catWithInscriptionOnCatSatCoinAnswers(): CapturedCoinAnswers {
  return copyOf(CAT_WITH_INSCRIPTION_ON_CAT_SAT);
}

/** A cat coin whose cat sits at offset 700, not on the first sat; nothing else on it (`seedCatCoin` with `catOffset: 700`). */
export function catAtOffset700CoinAnswers(): CapturedCoinAnswers {
  return JSON.parse(JSON.stringify(CAT_AT_OFFSET_700)) as CapturedCoinAnswers;
}

/**
 * The URL to answer table for one coin, for a spec's fetch stub: both
 * `/output`s, every `/inscription` and electrs' outspend, under the base
 * URLs the SDK is configured with (`ordApiUrl` stock ord, `cat21OrdApiUrl`
 * cat21-ord, `esploraApiUrl` electrs).
 * A URL not in the table is not one the SDK's read of this coin makes.
 */
export function routesForCoinAnswers(
  answers: CapturedCoinAnswers,
  urls: { ordApiUrl: string; cat21OrdApiUrl: string; esploraApiUrl: string },
): Record<string, unknown> {
  const ord = urls.ordApiUrl.replace(/\/+$/, '');
  const cat21Ord = urls.cat21OrdApiUrl.replace(/\/+$/, '');
  const esplora = urls.esploraApiUrl.replace(/\/+$/, '');
  const [txid, vout] = answers.outpoint.split(':');
  const routes: Record<string, unknown> = {
    [`${ord}/output/${answers.outpoint}`]: answers.ord,
    [`${cat21Ord}/output/${answers.outpoint}`]: answers.cat21Ord,
    [`${esplora}/tx/${txid}/outspend/${vout}`]: answers.outspend ?? OUTSPEND_ANSWERS.unspent,
  };
  for (const [id, body] of Object.entries(answers.ordInscriptions)) routes[`${ord}/inscription/${id}`] = body;
  for (const [key, body] of Object.entries(answers.cat21OrdInscriptions)) routes[`${cat21Ord}/inscription/${key}`] = body;
  return routes;
}

/** The captured answers the builders below take their fields from, one per server and kind. */
const STOCK_OUTPUT = INSCRIBED_AT_0.ord;
const STOCK_INSCRIPTION = Object.values(INSCRIBED_AT_0.ordInscriptions)[0];
const CAT21_OUTPUT = CAT_WITH_INSCRIPTION_AT_1000.cat21Ord;
const CAT21_CAT = Object.values(CAT_WITH_INSCRIPTION_AT_1000.cat21OrdInscriptions)[0];

/**
 * The default first sat of a built coin: the sat after regtest block 1's
 * first, so a common sat. A block's first sat is uncommon, and the captured
 * coins start on one (their `charms` say `coin` and `uncommon`); a built coin
 * carries a rare sat only when its caller places one there.
 */
export const BUILT_COIN_FIRST_SAT = 5_000_000_001;

function satpointParts(satpoint: string): { outpoint: string; offset: number } {
  const m = /^([0-9a-f]{64}:\d+):(\d+)$/.exec(satpoint);
  if (!m) throw new Error(`not a satpoint (<txid>:<vout>:<offset>): ${satpoint}`);
  return { outpoint: m[1], offset: Number(m[2]) };
}

/**
 * Stock ord's `GET /inscription/<id>` answer for an inscription the caller
 * places: the captured answer with only `id`, `satpoint`, `sat` and `charms`
 * set (`charms` empty: a common sat). Every field is the captured one.
 */
export function inscriptionAnswerFixture(inscriptionId: string, satpoint: string, sat: number | null = null): Record<string, unknown> {
  satpointParts(satpoint);
  return { ...JSON.parse(JSON.stringify(STOCK_INSCRIPTION)), id: inscriptionId, satpoint, sat, charms: [] };
}

/** cat21-ord's `GET /inscription/<key>` answer for a cat the caller places: the captured cat with `id`, `number`, `satpoint`, `sat` and `charms` set. */
export function cat21OrdCatAnswerFixture(catKey: string, catNumber: number, satpoint: string, sat: number | null = null): Record<string, unknown> {
  satpointParts(satpoint);
  return { ...JSON.parse(JSON.stringify(CAT21_CAT)), id: catKey, number: catNumber, satpoint, sat, charms: [] };
}

/**
 * Whole-coin answers for a coin the caller describes: its outpoint and
 * value, the ord inscriptions and the cats on it with their offsets. Both
 * `/output` answers are the captured ones with the outpoint, value, sat
 * range and listed assets set; each asset gets its `/inscription` answer. All
 * of them name the same value and address.
 * Refuses an offset outside the coin, so a satpoint never names another
 * output than the one `/output` describes. Serve it with `routesForCoinAnswers`.
 */
export function builtCoinAnswers(coin: {
  outpoint: string;
  value: number;
  inscriptions?: ReadonlyArray<{ id: string; offset: number }>;
  cats?: ReadonlyArray<{ key: string; number: number; offset: number }>;
  firstSat?: number;
}): CapturedCoinAnswers {
  const [txid] = coin.outpoint.split(':');
  satpointParts(`${coin.outpoint}:0`);
  const firstSat = coin.firstSat ?? BUILT_COIN_FIRST_SAT;
  const place = (offset: number) => {
    if (!Number.isInteger(offset) || offset < 0 || offset >= coin.value) throw new Error(`offset ${offset} is outside the ${coin.value}-sat coin ${coin.outpoint}`);
    return { satpoint: `${coin.outpoint}:${offset}`, sat: firstSat + offset };
  };
  const inscriptions = coin.inscriptions ?? [];
  const cats = coin.cats ?? [];
  // The two captures are of different coins, so what both servers say about this one comes from one of them.
  const { address, script_pubkey } = STOCK_OUTPUT as { address: string; script_pubkey: string };
  const common = { outpoint: coin.outpoint, transaction: txid, value: coin.value, address, script_pubkey, sat_ranges: [[firstSat, firstSat + coin.value]] };
  const onCoin = { value: coin.value, address };
  return {
    outpoint: coin.outpoint,
    ord: { ...JSON.parse(JSON.stringify(STOCK_OUTPUT)), ...common, inscriptions: inscriptions.map((i) => i.id) },
    cat21Ord: { ...JSON.parse(JSON.stringify(CAT21_OUTPUT)), ...common, cats: cats.map((c) => c.key) },
    ordInscriptions: Object.fromEntries(inscriptions.map((i) => { const p = place(i.offset); return [i.id, { ...inscriptionAnswerFixture(i.id, p.satpoint, p.sat), ...onCoin }]; })),
    cat21OrdInscriptions: Object.fromEntries(cats.map((c) => { const p = place(c.offset); return [c.key, { ...cat21OrdCatAnswerFixture(c.key, c.number, p.satpoint, p.sat), ...onCoin }]; })),
  };
}
