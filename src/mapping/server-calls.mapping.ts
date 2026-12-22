/**
 * Every request the SDK sends to a server, with what each answer means to the
 * code and the test that gets that answer from the real server on regtest.
 *
 * `server-calls.spec.ts` compares the table with the code in both directions,
 * so a request without an entry fails CI. An answer whose `test` is null is a
 * gap: the reading of it rests on nobody having asked the server.
 */

export type ServerName = 'electrs' | 'ord' | 'cat21-ord' | 'mempool-backend' | 'cat21-indexer';

export interface ServerAnswer {
  /** The situation on the server's side. */
  when: string;
  /** What our code makes of the answer. */
  reads: string;
  /** The regtest test that gets this answer from the real server; null when there is none. */
  test: { file: string; title: string } | null;
}

export interface ServerCall {
  /** The source file that sends it. */
  file: string;
  /** The function a caller uses. */
  by: string;
  server: ServerName;
  method: 'GET' | 'POST';
  /** The path as the code writes it, every inserted value as `*`. */
  path: string;
  answers: ServerAnswer[];
  /** Why the request cannot be malformed; absent when it can, and then `answers` says what happens. */
  neverMalformed?: string;
}

const REGTEST = 'e2e/regtest/';
const at = (file: string, title: string) => ({ file: `${REGTEST}${file}`, title });

const PACKAGE = 'inscribe-package-broadcast.spec.ts';
const SENDS_PAIR = at(PACKAGE, 'sends a valid commit and reveal together');
const REFUSES_PAIR = at(PACKAGE, 'keeps the commit off the network and the funding coin unspent when the node refuses the reveal');
const RESENDS = at(PACKAGE, 'a reveal that was held back is seen as missing and sent by the next refresh');
const SPENT_CAT = at('cat-utxo-spent.spec.ts', 'read before it is spent, in the mempool, and after a block');
const CLASSIFY = 'funding-safety-classify.spec.ts';
const EXISTENCE = at('inscribe-existence.spec.ts', 'an inscription ord indexed exists; a well-formed id it never saw is missing; a malformed one is invalid');
const CAT_NUMBERS = at('funding-scan-cat-numbers.spec.ts', 'lists both cats on the shared output with the numbers cat21-ord gives them');
const AT_OUTPUT = { file: 'e2e/chain/cats-at-output.chain.spec.ts', title: 'reads each seeded cat on its output, numbered as cat21-ord numbers it at the owner address' };

export const SERVER_CALLS: ServerCall[] = [
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.getUtxos', server: 'electrs', method: 'GET', path: '/api/address/*/utxo',
    answers: [
      { when: 'the address holds coins, confirmed and in the mempool', reads: 'the coins, an outpoint listed twice counted once', test: null },
      { when: 'the address never received anything', reads: 'no coins', test: null },
      { when: 'the text is no address of this network', reads: 'an error with the server\'s text', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.getTransactionHex', server: 'electrs', method: 'GET', path: '/api/tx/*/hex',
    answers: [
      { when: 'the transaction is known, in the mempool or in a block', reads: 'its hex', test: null },
      { when: 'the transaction is unknown', reads: 'an error with the server\'s text', test: null },
      { when: 'the text is no txid', reads: 'an error with the server\'s text', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.postTransaction', server: 'electrs', method: 'POST', path: '/api/tx',
    answers: [
      { when: 'the node takes the transaction', reads: 'the txid', test: null },
      { when: 'the node refuses it', reads: 'an error with the node\'s reason', test: null },
      { when: 'the node has it already, in the mempool or in a block', reads: 'an error with the node\'s reason', test: null },
      { when: 'the body is no transaction', reads: 'an error with the server\'s text', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.pendingMints$', server: 'electrs', method: 'GET', path: '/api/address/*/txs/mempool',
    answers: [
      { when: 'a mint to the address waits in the mempool', reads: 'one pending mint', test: null },
      { when: 'the address has nothing in the mempool, or its mint is confirmed', reads: 'no pending mint', test: null },
      { when: 'the server answers with an error', reads: 'no pending mint, the same as nothing waiting', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.recommendedFees$', server: 'mempool-backend', method: 'GET', path: '/api/v1/fees/precise',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the backend has fee estimates', reads: 'the five rates, rounded', test: null },
      { when: 'the backend has no block or mempool data yet', reads: 'an error that ends the polling', test: null },
    ],
  },
  {
    file: 'src/wallet/xpub/make-watch-only-probe.ts', by: 'makeWatchOnlyProbe', server: 'electrs', method: 'GET', path: '/address/*/utxo',
    answers: [
      { when: 'the address holds coins', reads: 'the coins, an outpoint listed twice counted once', test: null },
      { when: 'the address never received anything', reads: 'no coins; a 404 counts as this too', test: null },
      { when: 'the text is no address of this network', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'readOutspend', server: 'electrs', method: 'GET', path: '/tx/*/outspend/*',
    answers: [
      { when: 'the output is unspent', reads: 'not spent', test: SPENT_CAT },
      { when: 'a transaction in the mempool spends it', reads: 'spent', test: SPENT_CAT },
      { when: 'a transaction in a block spends it', reads: 'spent', test: SPENT_CAT },
      { when: 'the transaction is unknown', reads: 'not spent when the server answers 200 with spent false, otherwise throws', test: null },
      { when: 'the transaction is known and has no such output', reads: 'not spent when the server answers 200 with spent false, otherwise throws', test: null },
    ],
  },
  {
    file: 'src/inscribe/inscribe-history.ts', by: 'esploraTxStatus', server: 'electrs', method: 'GET', path: '/tx/*',
    answers: [
      { when: 'the transaction is unknown', reads: 'missing', test: RESENDS },
      { when: 'the transaction is in the mempool', reads: 'mempool', test: RESENDS },
      { when: 'the transaction is in a block', reads: 'confirmed', test: RESENDS },
      { when: 'the text is no txid', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraInscribeTransport.testPackage', server: 'electrs', method: 'POST', path: '/txs/test',
    answers: [
      { when: 'the node would take both', reads: 'both allowed', test: SENDS_PAIR },
      { when: 'the node would refuse one', reads: 'its reject-reason, nothing is sent', test: REFUSES_PAIR },
      { when: 'the commit is already in the mempool', reads: 'txn-already-in-mempool: the reveal is checked and sent alone', test: null },
      { when: 'an entry is no transaction', reads: 'throws with the server\'s text', test: null },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraInscribeTransport.submitPackage', server: 'electrs', method: 'POST', path: '/txs/package',
    answers: [
      { when: 'the node takes both', reads: 'package_msg success', test: SENDS_PAIR },
      { when: 'the node takes the commit and refuses the reveal', reads: 'commit in, reveal with its error', test: at(PACKAGE, 'bare submitpackage keeps the commit alone when it refuses the reveal, and the signed reveal can follow on its own') },
      { when: 'an entry is no transaction', reads: 'kind failed with status and text', test: null },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraInscribeTransport.sendTransaction', server: 'electrs', method: 'POST', path: '/tx',
    answers: [
      { when: 'the node takes the transaction', reads: 'the txid', test: RESENDS },
      { when: 'the node has it already, in the mempool', reads: 'an error whose text holds txn-already-in-mempool, counted as sent', test: null },
      { when: 'the node has it already, in a block', reads: 'an error with the node\'s reason', test: null },
      { when: 'the body is no transaction', reads: 'an error with the server\'s text', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/utxo-content-scanner.service.ts', by: 'UtxoContentScanner', server: 'ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and carries assets', reads: 'the assets by name', test: CAT_NUMBERS },
      { when: 'the output is unknown', reads: 'unknown content, never clean', test: null },
      { when: 'the output is in the mempool, not indexed yet', reads: 'unknown content, never clean', test: null },
      { when: 'the text is no outpoint', reads: 'unknown content, never clean', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/utxo-content-scanner.service.ts', by: 'UtxoContentScanner', server: 'cat21-ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and carries cats', reads: 'the cats by number', test: CAT_NUMBERS },
      { when: 'the output is unknown', reads: 'unknown content, never clean', test: null },
      { when: 'the output is in the mempool, not indexed yet', reads: 'unknown content, never clean', test: null },
      { when: 'the text is no outpoint', reads: 'unknown content, never clean', test: null },
    ],
  },
  {
    file: 'src/wallet/xpub/classify-outpoint.ts', by: 'classifyOutpoint', server: 'ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and clean', reads: 'clean, every content field empty', test: at(CLASSIFY, 'a plain coin is clean, and clean means every content field is empty') },
      { when: 'it carries an inscription', reads: 'the inscription id', test: at(CLASSIFY, 'a coin really carrying an inscription is refused, by inscription id') },
      { when: 'it carries a rune', reads: 'the rune as ord spells it', test: at(CLASSIFY, 'a coin really carrying a rune is refused, keyed by the rune ord spells') },
      { when: 'it carries a rare sat', reads: 'the sat', test: at(CLASSIFY, 'a coin really carrying a notable sat is refused, with the sat ord named') },
      { when: 'a block spends it', reads: 'spent', test: SPENT_CAT },
      { when: 'the output is unknown', reads: 'throws, or not indexed', test: null },
      { when: 'the text is no outpoint', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/wallet/xpub/classify-outpoint.ts', by: 'classifyOutpoint', server: 'cat21-ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'it carries a cat', reads: 'the cat id', test: at(CLASSIFY, 'a coin really carrying a cat is refused, and the cat id is a STRING from cat21-ord') },
      { when: 'a block spends it', reads: 'spent', test: SPENT_CAT },
      { when: 'the output is unknown', reads: 'throws, or not indexed', test: null },
      { when: 'the text is no outpoint', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/inscribe/sat-picker.ts', by: 'findRareSatsInOutputs', server: 'ord', method: 'GET', path: '/output/*:*',
    answers: [
      { when: 'the coin holds a rare sat', reads: 'the rarest one with its offset', test: at('inscribe-sat-picker.spec.ts', 'finds the block-first sat and agrees with ord on its rarity and its place') },
      { when: 'the coin holds none', reads: 'scanned, no rare sat', test: at('inscribe-sat-picker.spec.ts', 'a coin of mid-block sats is scanned and reports none, and ord agrees') },
      { when: 'the output is unknown, or not indexed yet', reads: 'an answer without sat ranges reads as a coin without a rare sat', test: null },
      { when: 'the text is no outpoint', reads: 'unknown', test: null },
    ],
  },
  {
    file: 'src/inscribe/inscription-existence.ts', by: 'checkInscriptionsExist', server: 'ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'a malformed id is answered without a request',
    answers: [
      { when: 'the inscription is indexed', reads: 'exists', test: EXISTENCE },
      { when: 'the inscription is unknown', reads: 'missing', test: EXISTENCE },
      { when: 'the text is no inscription id', reads: 'invalid, without a request', test: EXISTENCE },
    ],
  },
  {
    file: 'src/inscribe/parent-resolve.ts', by: 'batchParentFromInscriptionId', server: 'ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'a malformed id throws before any request',
    answers: [
      { when: 'the parent is indexed', reads: 'the coin the reveal spends, and the address it returns to', test: null },
      { when: 'the parent is unknown', reads: 'throws parent-not-found', test: null },
    ],
  },
  {
    file: 'src/inscribe/parent-resolve.ts', by: 'batchParentFromInscriptionId', server: 'ord', method: 'GET', path: '/output/*:*',
    neverMalformed: 'the outpoint comes from the record of the parent',
    answers: [
      { when: 'the coin of the parent is indexed', reads: 'its value and address', test: null },
      { when: 'the coin is unknown, or the server answers with an error', reads: 'value and address from the record of the parent', test: null },
      { when: 'the coin is spent in the mempool, ord still names the old place', reads: 'the old coin, as if unspent', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/cats-at-output.ts', by: 'getCatsAtOutput', server: 'cat21-ord', method: 'GET', path: '/output/*',
    neverMalformed: 'a malformed txid or index throws before any request',
    answers: [
      { when: 'the output carries cats, or none', reads: 'their numbers, or an empty list', test: AT_OUTPUT },
      { when: 'the output is unknown', reads: 'null', test: { file: AT_OUTPUT.file, title: 'answers null for an output cat21-ord has never seen' } },
      { when: 'the output is spent', reads: 'null', test: null },
      { when: 'the output is in the mempool, not indexed yet', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/cats-at-output.ts', by: 'getCatsAtOutput', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the cat is indexed', reads: 'its number', test: AT_OUTPUT },
      { when: 'the cat is unknown', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'inspectCatUtxoViaOrd', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the cat is on this output', reads: 'its place and number', test: SPENT_CAT },
      { when: 'the cat is unknown', reads: 'notFound', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'inspectCatUtxoViaOrd', server: 'ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the inscription is on this output', reads: 'its place and number', test: null },
      { when: 'the inscription is unknown', reads: 'notFound', test: null },
    ],
  },
  {
    file: 'src/cat21-ord/cat-number.ts', by: 'lookupCatRecord, lookupCatNumber', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'a malformed id is null without a request',
    answers: [
      { when: 'the cat is indexed', reads: 'number, satpoint and sat', test: CAT_NUMBERS },
      { when: 'the cat is unknown', reads: 'null', test: null },
      { when: 'the text is no cat id', reads: 'null, without a request', test: null },
    ],
  },
  {
    file: 'src/wallet/xpub/cats-at-address.ts', by: 'catsAtAddress, addressHoldsCat', server: 'cat21-ord', method: 'GET', path: '/address/*',
    answers: [
      { when: 'the address holds cats', reads: 'their numbers', test: AT_OUTPUT },
      { when: 'the address never received anything', reads: 'an empty list', test: null },
      { when: 'the text is no address of this network', reads: 'throws', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/rune-etching.ts', by: 'lookupRuneEtching, resolveRuneEtchingTxid', server: 'ord', method: 'GET', path: '/rune/*',
    answers: [
      { when: 'the rune was etched', reads: 'etched, with the txid', test: null },
      { when: 'the rune is reserved and has no etching', reads: 'not-etched', test: null },
      { when: 'the rune is unknown', reads: 'unknown', test: null },
      { when: 'the text is no rune name', reads: 'unavailable, or unknown on a 404', test: null },
    ],
  },
  {
    file: 'src/cat21-mint/cat21-api.service.ts', by: 'Cat21ApiService.getCatImageUrl (the page loads it as an image)', server: 'cat21-indexer', method: 'GET', path: '/api/cat/*/image.webp',
    neverMalformed: 'takes a number',
    answers: [
      { when: 'the cat exists', reads: 'the image', test: null },
      { when: 'the cat does not exist', reads: 'no image', test: null },
    ],
  },
  ...(['src/cat21-mint/cat21-api.service.ts', 'src/cat21-mint/cat21-api.fetch.ts'].flatMap((file): ServerCall[] => {
    const isService = file.includes('service');
    return [
      {
        file, by: isService ? 'Cat21ApiService.getStatus' : 'fetchCat21Status', server: 'cat21-indexer', method: 'GET', path: '/api/status',
        neverMalformed: 'takes no value',
        answers: [
          { when: 'the indexer has cats', reads: 'the status', test: null },
          { when: 'the indexer has no cats yet', reads: 'the status', test: null },
        ],
      },
      {
        file, by: isService ? 'Cat21ApiService.getLatestCatNumbers' : 'fetchLatestCatNumbers', server: 'cat21-indexer', method: 'GET', path: '/api/cats/numbers/*/1',
        answers: [
          { when: 'the indexer has cats', reads: 'the newest numbers', test: null },
          { when: 'the indexer has no cats yet', reads: 'an empty page', test: null },
          { when: 'the page size is not allowed', reads: 'an error with the server\'s text', test: null },
        ],
      },
    ];
  })),
];

/** Requests that load a file of the page itself, not an answer the code interprets. */
export const ASSET_FETCHES: Array<{ file: string; what: string }> = [
  { file: 'src/inscribe/brotli-wasm-encoder.ts', what: 'the brotli encoder\'s wasm file' },
];
