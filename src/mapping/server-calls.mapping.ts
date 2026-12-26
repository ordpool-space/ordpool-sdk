/**
 * Every request the SDK sends to a server, with what each answer means to the
 * code and the test that gets that answer from the real server on regtest.
 *
 * `server-calls.spec.ts` compares the table with the code in both directions,
 * so a request without an entry fails CI. An answer regtest cannot give names
 * its substitute instead of a `test`: the recorded answer, the contradiction it
 * stands for, or the repository whose server it is.
 */

export type ServerName = 'electrs' | 'ord' | 'cat21-ord' | 'mempool-backend' | 'cat21-indexer';

export interface ServerAnswer {
  /** The situation on the server's side. */
  when: string;
  /** What our code makes of the answer. */
  reads: string;
  /** The regtest test that gets this answer from the real server; null when there is none. */
  test: { file: string; title: string } | null;
  /** For an answer regtest cannot give: the unit test holding the recorded one, with its source and date. */
  recorded?: { file: string; title: string; source: string; date: string };
  /** For an answer a server gives only while its index contradicts itself: the unit test that builds it. */
  contradiction?: { file: string; title: string };
  /** For a server that is not part of the SDK's regtest stack: the repository whose tests ask it. */
  askedIn?: { repo: 'cat21-indexer'; file: string; title: string };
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
  /**
   * Why the browser may answer a repeated GET from its cache. Absent, the read
   * has to reach the server every time (`cache: 'no-store'`), so a new request
   * is read fresh until somebody writes down why it need not be.
   */
  cacheable?: string;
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

const esploraTest = (title: string) => ({ file: 'e2e/chain/server-calls-esplora.chain.spec.ts', title });
const BLOCK_HEIGHT = esploraTest('esploraHistoryNode reads the height of the block a transaction is in');
const ordTest = (title: string) => ({ file: 'e2e/chain/server-calls-ord.chain.spec.ts', title });

/** The indexer's own controller over HTTP against a real MariaDB. */
const indexerTest = (title: string) => ({ repo: 'cat21-indexer' as const, file: 'backend/src/modules/cats/cats.http.regtest.spec.ts', title });

/** What an ord answers about an output whatever it indexes, read by the scanner and by `classifyOutpoint`. */
const UNKNOWN_OUTPUT_SCANNED: ServerAnswer = { when: 'the output is unknown', reads: 'unknown content, never clean', test: ordTest('an unknown output is never clean, and the sat picker does not call it scanned') };
const MEMPOOL_OUTPUT_SCANNED: ServerAnswer = { when: 'the output is in the mempool, not indexed yet', reads: 'unknown content, never clean', test: ordTest('an output in the mempool is never clean, and the sat picker does not call it scanned') };
const MALFORMED_OUTPUT_SCANNED: ServerAnswer = { when: 'the text is no outpoint', reads: 'throws, never clean', test: ordTest('a malformed outpoint throws, and is unknown to the sat picker') };
const SPENT_OUTPUT_CLASSIFIED: ServerAnswer = { when: 'a block spends it', reads: 'spent', test: SPENT_CAT };
const PENDING_SPEND_CLASSIFIED: ServerAnswer = { when: 'a pending transaction spends it', reads: 'spent, with its content; for the input of a replaced transaction only the content counts', test: { file: 'e2e/chain/replaced-input.chain.spec.ts', title: 'is clean for that payment only, and the replacement takes its place in the mempool' } };
const UNKNOWN_OUTPUT_CLASSIFIED: ServerAnswer = { when: 'the output is unknown', reads: 'throws, or not indexed', test: ordTest('an unknown output is never clean, and the sat picker does not call it scanned') };
const MALFORMED_OUTPUT_CLASSIFIED: ServerAnswer = { when: 'the text is no outpoint', reads: 'throws', test: ordTest('a malformed outpoint throws, and is unknown to the sat picker') };

export const SERVER_CALLS: ServerCall[] = [
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.getUtxos', server: 'electrs', method: 'GET', path: '/api/address/*/utxo',
    answers: [
      { when: 'the address holds coins, confirmed and in the mempool', reads: 'the coins, an outpoint listed twice counted once', test: esploraTest('getUtxos lists the coins of an address, in a block and in the mempool') },
      { when: 'the address never received anything', reads: 'no coins', test: esploraTest('getUtxos of an address that never received anything is an empty list') },
      { when: 'the text is no address of this network', reads: 'an error with the server\'s text', test: esploraTest('getUtxos of a malformed address is an error') },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.getTransactionHex', server: 'electrs', method: 'GET', path: '/api/tx/*/hex',
    answers: [
      { when: 'the transaction is known, in the mempool or in a block', reads: 'its hex', test: esploraTest('getTransactionHex gives the hex, in the mempool and in a block') },
      { when: 'the transaction is unknown', reads: 'an error with the server\'s text', test: esploraTest('getTransactionHex of an unknown transaction and of a malformed txid is an error') },
      { when: 'the text is no txid', reads: 'an error with the server\'s text', test: esploraTest('getTransactionHex of an unknown transaction and of a malformed txid is an error') },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.postTransaction', server: 'electrs', method: 'POST', path: '/api/tx',
    answers: [
      { when: 'the node takes the transaction', reads: 'the txid', test: esploraTest('postTransaction sends, and tells a body that is no transaction') },
      { when: 'the node refuses it', reads: 'an error with the node\'s reason', test: esploraTest('a transaction the node refuses is an error on every way to send it') },
      { when: 'the node has it already, in the mempool', reads: 'the txid again, as if sent just now', test: esploraTest('the same transaction sent again, in the mempool and in a block') },
      { when: 'the node has it already, in a block', reads: 'an error with the node\'s reason', test: esploraTest('the same transaction sent again, in the mempool and in a block') },
      { when: 'the body is no transaction', reads: 'an error with the server\'s text', test: esploraTest('postTransaction sends, and tells a body that is no transaction') },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.pendingMints$', server: 'electrs', method: 'GET', path: '/api/address/*/txs/mempool',
    answers: [
      { when: 'a mint to the address waits in the mempool', reads: 'one pending mint', test: esploraTest('pendingMints$ shows a mint in the mempool, and none once it is in a block') },
      { when: 'the address has nothing in the mempool, or its mint is confirmed', reads: 'no pending mint', test: esploraTest('pendingMints$ shows a mint in the mempool, and none once it is in a block') },
      { when: 'the server answers with an error', reads: 'an incomplete reading, the mints of the last one stay', test: esploraTest('pendingMints$ says that an address the server refuses was not read') },
    ],
  },
  {
    file: 'src/cat21-mint/cat21.service.ts', by: 'Cat21Service.recommendedFees$', server: 'mempool-backend', method: 'GET', path: '/api/v1/fees/precise',
    cacheable: 'an estimate, not the state of a coin; the server sets how long it holds',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the backend has fee estimates', reads: 'the five rates, rounded', test: null, recorded: { file: 'src/cat21-mint/cat21.service.spec.ts', title: 'rounds each precise tier to the two decimals every family page shows', source: 'api.ordpool.space', date: '2026-12-08' } },
      { when: 'the backend is not in sync yet (503)', reads: 'no value, the last one stays and it is read again', test: null, recorded: { file: 'src/cat21-mint/cat21.service.spec.ts', title: 'a reading that fails gives no value and ends nothing', source: 'getPreciseRecommendedFees in the backend\'s bitcoin.routes.ts', date: '2026-12-22' } },
    ],
  },
  {
    file: 'src/wallet/xpub/make-watch-only-probe.ts', by: 'makeWatchOnlyProbe', server: 'electrs', method: 'GET', path: '/address/*/utxo',
    answers: [
      { when: 'the address holds coins', reads: 'the coins, an outpoint listed twice counted once', test: esploraTest('makeWatchOnlyProbe counts a clean coin, and leaves out one no ord has indexed') },
      { when: 'the address never received anything', reads: 'no coins; a 404 counts as this too', test: esploraTest('makeWatchOnlyProbe of an address that never received anything is unfunded') },
      { when: 'the text is no address of this network', reads: 'throws', test: esploraTest('makeWatchOnlyProbe of a malformed address throws') },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'readOutspendStatus, readOutspend', server: 'electrs', method: 'GET', path: '/tx/*/outspend/*',
    answers: [
      { when: 'the output is unspent', reads: 'not spent', test: SPENT_CAT },
      { when: 'a transaction in the mempool spends it', reads: 'spent, in the mempool', test: SPENT_CAT },
      { when: 'a transaction in a block spends it', reads: 'spent, in a block', test: SPENT_CAT },
      { when: 'the transaction is unknown', reads: 'not spent when the server answers 200 with spent false, otherwise throws', test: esploraTest('readOutspend of an unknown transaction never says spent') },
      { when: 'the transaction is known and has no such output', reads: 'not spent when the server answers 200 with spent false, otherwise throws', test: esploraTest('readOutspend of an output the transaction does not have says not spent') },
    ],
  },
  {
    file: 'src/inscribe/inscribe-history.ts', by: 'esploraTxStatus', server: 'electrs', method: 'GET', path: '/tx/*',
    answers: [
      { when: 'the transaction is unknown', reads: 'missing', test: RESENDS },
      { when: 'the transaction is in the mempool', reads: 'mempool', test: RESENDS },
      { when: 'the transaction is in a block', reads: 'confirmed', test: RESENDS },
      { when: 'the text is no txid', reads: 'throws', test: esploraTest('esploraTxStatus of a malformed txid throws') },
    ],
  },
  {
    file: 'src/history/esplora-history-node.ts', by: 'esploraHistoryNode.spenderOf', server: 'electrs', method: 'GET', path: '/tx/*/outspend/*',
    answers: [
      { when: 'a transaction in the mempool spends it, also one that replaced another', reads: 'that transaction, no height', test: esploraTest('a replaced transaction: unknown itself, its coin names the one that took its place, in the mempool and in a block') },
      { when: 'a transaction in a block spends it', reads: 'that transaction and its height', test: esploraTest('a replaced transaction: unknown itself, its coin names the one that took its place, in the mempool and in a block') },
      { when: 'the output is unspent', reads: 'nobody', test: esploraTest('esploraHistoryNode reads an unspent coin, the hex and the tip') },
      { when: 'the transaction is unknown', reads: 'nobody when the server answers 200 with spent false, otherwise throws', test: esploraTest('esploraHistoryNode of an unknown and of a malformed transaction') },
      { when: 'the text is no txid', reads: 'throws', test: esploraTest('esploraHistoryNode of an unknown and of a malformed transaction') },
    ],
  },
  {
    file: 'src/history/esplora-history-node.ts', by: 'esploraHistoryNode.txHex', server: 'electrs', method: 'GET', path: '/tx/*/hex',
    answers: [
      { when: 'the transaction is known', reads: 'its hex', test: esploraTest('esploraHistoryNode reads an unspent coin, the hex and the tip') },
      { when: 'the transaction is unknown', reads: 'throws', test: esploraTest('esploraHistoryNode of an unknown and of a malformed transaction') },
      { when: 'the text is no txid', reads: 'throws', test: esploraTest('esploraHistoryNode of an unknown and of a malformed transaction') },
    ],
  },
  {
    file: 'src/history/esplora-history-node.ts', by: 'esploraHistoryNode.blockHeightOf', server: 'electrs', method: 'GET', path: '/tx/*',
    answers: [
      { when: 'the transaction is in a block', reads: 'the height of the block', test: BLOCK_HEIGHT },
      { when: 'the transaction is in the mempool', reads: 'no block', test: BLOCK_HEIGHT },
      { when: 'the transaction is unknown', reads: 'throws', test: BLOCK_HEIGHT },
      { when: 'the text is no txid', reads: 'throws', test: BLOCK_HEIGHT },
    ],
  },
  {
    file: 'src/history/esplora-history-node.ts', by: 'esploraHistoryNode.tipHeight', server: 'electrs', method: 'GET', path: '/blocks/tip/height',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the server has a tip', reads: 'its height', test: esploraTest('esploraHistoryNode reads an unspent coin, the hex and the tip') },
      { when: 'a block was mined', reads: 'the new height', test: esploraTest('esploraHistoryNode reads an unspent coin, the hex and the tip') },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraTestPackage, for esploraInscribeTransport.testPackage and esploraHistoryNode.refusalOf', server: 'electrs', method: 'POST', path: '/txs/test',
    answers: [
      { when: 'the node would take both', reads: 'both allowed', test: SENDS_PAIR },
      { when: 'the node would refuse one', reads: 'its reject-reason, nothing is sent', test: REFUSES_PAIR },
      { when: 'the commit is already in the mempool', reads: 'txn-already-in-mempool: the reveal is checked and sent alone', test: esploraTest('the same transaction sent again, in the mempool and in a block') },
      { when: 'the transaction is in a block, its outputs unspent', reads: 'txn-already-known: not missing, whatever the index says', test: esploraTest('a transaction of a block the index does not show yet is never missing, its outputs unspent or spent') },
      { when: 'the transaction is in a block, its outputs spent', reads: 'missing-inputs from electrs, txn-already-known from rbitcoin: not missing, whatever the index says', test: esploraTest('a transaction of a block the index does not show yet is never missing, its outputs unspent or spent') },
      { when: 'an entry is no transaction', reads: 'throws with the server\'s text', test: esploraTest('a package with an entry that is no transaction is refused by the check and by the send') },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraInscribeTransport.submitPackage', server: 'electrs', method: 'POST', path: '/txs/package',
    answers: [
      { when: 'the node takes both', reads: 'package_msg success', test: SENDS_PAIR },
      { when: 'the node takes the commit and refuses the reveal', reads: 'commit in, reveal with its error', test: at(PACKAGE, 'bare submitpackage keeps the commit alone when it refuses the reveal, and the signed reveal can follow on its own') },
      { when: 'an entry is no transaction', reads: 'kind failed with status and text', test: esploraTest('a package with an entry that is no transaction is refused by the check and by the send') },
    ],
  },
  {
    file: 'src/inscribe/inscribe-package-broadcast.ts', by: 'esploraSendTransaction', server: 'electrs', method: 'POST', path: '/tx',
    answers: [
      { when: 'the node takes the transaction', reads: 'the txid', test: RESENDS },
      { when: 'the node has it already, in the mempool', reads: 'the txid again, as if sent just now', test: esploraTest('the same transaction sent again, in the mempool and in a block') },
      { when: 'the node has it already, in a block', reads: 'an error whose text says already in the chain', test: esploraTest('the same transaction sent again, in the mempool and in a block') },
      { when: 'the transaction is in a block, its outputs spent', reads: 'already sent: bad-txns-inputs-missingorspent from electrs with the transaction found, txn-already-known from rbitcoin', test: esploraTest('a transaction of a block whose outputs are all spent counts as sent, and nothing goes out a second time') },
      { when: 'another transaction in a block spent its coins', reads: 'coins gone, never sent', test: esploraTest('a transaction whose coins another one spent in a block never counts as sent') },
      { when: 'the body is no transaction', reads: 'an error with the server\'s text', test: esploraTest('a transaction the node refuses is an error on every way to send it') },
    ],
  },
  {
    file: 'src/cat21-mint/utxo-content-scanner.service.ts', by: 'UtxoContentScanner', server: 'ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and carries assets', reads: 'the assets by name', test: CAT_NUMBERS },
      UNKNOWN_OUTPUT_SCANNED,
      MEMPOOL_OUTPUT_SCANNED,
      MALFORMED_OUTPUT_SCANNED,
    ],
  },
  {
    file: 'src/cat21-mint/utxo-content-scanner.service.ts', by: 'UtxoContentScanner', server: 'cat21-ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and carries cats', reads: 'the cats by number', test: CAT_NUMBERS },
      UNKNOWN_OUTPUT_SCANNED,
      MEMPOOL_OUTPUT_SCANNED,
      MALFORMED_OUTPUT_SCANNED,
    ],
  },
  {
    file: 'src/wallet/xpub/classify-outpoint.ts', by: 'classifyOutpoint', server: 'ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'the output is indexed and clean', reads: 'clean, every content field empty', test: at(CLASSIFY, 'a plain coin is clean, and clean means every content field is empty') },
      { when: 'it carries an inscription', reads: 'the inscription id', test: at(CLASSIFY, 'a coin really carrying an inscription is refused, by inscription id') },
      { when: 'it carries a rune', reads: 'the rune as ord spells it', test: at(CLASSIFY, 'a coin really carrying a rune is refused, keyed by the rune ord spells') },
      { when: 'it carries a rare sat', reads: 'the sat', test: at(CLASSIFY, 'a coin really carrying a notable sat is refused, with the sat ord named') },
      SPENT_OUTPUT_CLASSIFIED,
      PENDING_SPEND_CLASSIFIED,
      UNKNOWN_OUTPUT_CLASSIFIED,
      MALFORMED_OUTPUT_CLASSIFIED,
    ],
  },
  {
    file: 'src/wallet/xpub/classify-outpoint.ts', by: 'classifyOutpoint', server: 'cat21-ord', method: 'GET', path: '/output/*',
    answers: [
      { when: 'it carries a cat', reads: 'the cat id', test: at(CLASSIFY, 'a coin really carrying a cat is refused, and the cat id is a STRING from cat21-ord') },
      SPENT_OUTPUT_CLASSIFIED,
      PENDING_SPEND_CLASSIFIED,
      UNKNOWN_OUTPUT_CLASSIFIED,
      MALFORMED_OUTPUT_CLASSIFIED,
    ],
  },
  {
    file: 'src/inscribe/sat-picker.ts', by: 'findRareSatsInOutputs', server: 'ord', method: 'GET', path: '/output/*:*',
    answers: [
      { when: 'the coin holds a rare sat', reads: 'the rarest one with its offset', test: at('inscribe-sat-picker.spec.ts', 'finds the block-first sat and agrees with ord on its rarity and its place') },
      { when: 'the coin holds none', reads: 'scanned, no rare sat', test: at('inscribe-sat-picker.spec.ts', 'a coin of mid-block sats is scanned and reports none, and ord agrees') },
      { when: 'the output is unknown, or not indexed yet', reads: 'unknown, never without a rare sat', test: ordTest('an output in the mempool is never clean, and the sat picker does not call it scanned') },
      { when: 'the text is no outpoint', reads: 'unknown', test: ordTest('a malformed outpoint throws, and is unknown to the sat picker') },
    ],
  },
  {
    file: 'src/inscribe/inscription-existence.ts', by: 'checkInscriptionsExist', server: 'ord', method: 'GET', path: '/inscription/*',
    cacheable: 'an inscription that exists stays; that there is none can change, and the server decides whether that answer may be kept',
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
      { when: 'the parent is indexed', reads: 'the coin the reveal spends, and the address it returns to', test: ordTest('names the coin the parent sits on, follows it, and refuses it once it belongs to someone else') },
      { when: 'the parent is unknown', reads: 'throws parent-not-found', test: ordTest('an unknown parent is parent-not-found') },
    ],
  },
  {
    file: 'src/inscribe/parent-resolve.ts', by: 'batchParentFromInscriptionId', server: 'ord', method: 'GET', path: '/output/*:*',
    neverMalformed: 'the outpoint comes from the record of the parent',
    answers: [
      { when: 'the coin of the parent is indexed', reads: 'its value and address', test: ordTest('names the coin the parent sits on, follows it, and refuses it once it belongs to someone else') },
      { when: 'the coin is unknown, or the server answers with an error', reads: 'value and address from the record of the parent', test: null, contradiction: { file: 'src/inscribe/parent-resolve.spec.ts', title: 'own value when the output lookup fails' } },
      { when: 'the coin is spent in the mempool, ord still names the old place', reads: 'the old coin; the orchestrator then reads it as spent and refuses (outpoint-spent)', test: ordTest('names the coin the parent sits on, follows it, and refuses it once it belongs to someone else') },
    ],
  },
  {
    file: 'src/cat21-ord/cats-at-output.ts', by: 'getCatsAtOutput', server: 'cat21-ord', method: 'GET', path: '/output/*',
    neverMalformed: 'a malformed txid or index throws before any request',
    answers: [
      { when: 'the output carries cats, or none', reads: 'their numbers, or an empty list', test: AT_OUTPUT },
      { when: 'the output is unknown', reads: 'null', test: { file: AT_OUTPUT.file, title: 'answers null for an output cat21-ord has never seen' } },
      { when: 'the output is spent', reads: 'null', test: ordTest('getCatsAtOutput answers null once a block has spent the output') },
      { when: 'the output is in the mempool, not indexed yet', reads: 'throws', test: ordTest('an output in the mempool is never clean, and the sat picker does not call it scanned') },
    ],
  },
  {
    file: 'src/cat21-ord/cats-at-output.ts', by: 'getCatsAtOutput', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the cat is indexed', reads: 'its number', test: AT_OUTPUT },
      { when: 'the cat is unknown', reads: 'throws', test: null, contradiction: { file: 'src/cat21-ord/cats-at-output.spec.ts', title: 'an inscription id /inscription answers 404 for' } },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'inspectCatUtxoViaOrd', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the cat is on this output', reads: 'its place and number', test: SPENT_CAT },
      { when: 'the cat is unknown', reads: 'notFound', test: null, contradiction: { file: 'src/inscribe/funding-inscription-not-found.spec.ts', title: 'a listed cat cat21-ord cannot find by id is told apart the same way' } },
    ],
  },
  {
    file: 'src/cat21-ord/inspect-cat-utxo.ts', by: 'inspectCatUtxoViaOrd', server: 'ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'the key comes from the answer about the output',
    answers: [
      { when: 'the inscription is on this output', reads: 'its place and number', test: ordTest('names the coin the parent sits on, follows it, and refuses it once it belongs to someone else') },
      { when: 'the inscription is unknown', reads: 'notFound', test: null, contradiction: { file: 'src/inscribe/funding-inscription-not-found.spec.ts', title: 'the read tells a 404 apart from a record without a position on the coin' } },
    ],
  },
  {
    file: 'src/cat21-ord/cat-number.ts', by: 'lookupCatRecord, lookupCatNumber', server: 'cat21-ord', method: 'GET', path: '/inscription/*',
    neverMalformed: 'a malformed id is null without a request',
    answers: [
      { when: 'the cat is indexed', reads: 'number, satpoint and sat', test: CAT_NUMBERS },
      { when: 'the cat is unknown', reads: 'null', test: ordTest('lookupCatRecord places a known cat, and an unknown cat is null') },
      { when: 'the text is no cat id', reads: 'null, without a request', test: ordTest('lookupCatRecord places a known cat, and an unknown cat is null') },
    ],
  },
  {
    file: 'src/wallet/xpub/cats-at-address.ts', by: 'catsAtAddress, addressHoldsCat', server: 'cat21-ord', method: 'GET', path: '/address/*',
    answers: [
      { when: 'the address holds cats', reads: 'their numbers', test: AT_OUTPUT },
      { when: 'the address never received anything', reads: 'an empty list', test: ordTest('catsAtAddress of an address that never received anything is empty, and a malformed address throws') },
      { when: 'the text is no address of this network', reads: 'throws', test: ordTest('catsAtAddress of an address that never received anything is empty, and a malformed address throws') },
    ],
  },
  {
    file: 'src/cat21-mint/rune-etching.ts', by: 'lookupRuneEtching, resolveRuneEtchingTxid', server: 'ord', method: 'GET', path: '/rune/*',
    answers: [
      { when: 'the rune was etched', reads: 'etched, with the txid', test: ordTest('an etched rune has its transaction, an unknown name is unknown, a text that is no name is unavailable') },
      {
        when: 'the rune is reserved and has no etching', reads: 'not-etched', test: null,
        recorded: { file: 'src/cat21-mint/rune-etching.spec.ts', title: 'UNCOMMON•GOODS, as our ord answers it, is not etched', source: 'ord.ordpool.space', date: '2026-12-22' },
      },
      { when: 'the rune is unknown', reads: 'unknown', test: ordTest('an etched rune has its transaction, an unknown name is unknown, a text that is no name is unavailable') },
      { when: 'the text is no rune name', reads: 'unavailable, or unknown on a 404', test: ordTest('an etched rune has its transaction, an unknown name is unknown, a text that is no name is unavailable') },
    ],
  },
  ...([['getCatSvgUrl', 'svg'], ['getCatImageUrl', 'webp']].map(([by, kind]): ServerCall => ({
    file: 'src/cat21-mint/cat21-api.service.ts', by: `Cat21ApiService.${by} (the page loads it as an image)`, server: 'cat21-indexer', method: 'GET', path: `/api/cat/*/image.${kind}`,
    cacheable: 'the image of a cat never changes',
    neverMalformed: 'takes a number',
    answers: [
      { when: 'the cat exists', reads: 'the image', test: null, askedIn: indexerTest(kind === 'svg' ? 'GET /api/cat/0/image.svg: the parser\'s own image' : 'GET /api/cat/0/image.webp: a WebP of 440 by 440 px') },
      { when: 'the cat does not exist', reads: 'no image', test: null, askedIn: indexerTest(`GET /api/cat/3/image.${kind}: 404 for a cat nobody minted, never cached`) },
    ],
  }))),
  ...(['src/cat21-mint/cat21-api.service.ts', 'src/cat21-mint/cat21-api.fetch.ts'].flatMap((file): ServerCall[] => {
    const isService = file.includes('service');
    return [
      {
        file, by: isService ? 'Cat21ApiService.getStatus' : 'fetchCat21Status', server: 'cat21-indexer', method: 'GET', path: '/api/status',
        cacheable: 'numbers to show, not the state of a coin; the server sets how long they hold',
        neverMalformed: 'takes no value',
        answers: [
          { when: 'the indexer has cats', reads: 'the status', test: null, askedIn: indexerTest('GET /api/status: their count, the last number and the fees they paid') },
          { when: 'the indexer has no cats yet', reads: 'the status, -1 as the last cat number', test: null, askedIn: indexerTest('GET /api/status: no cats, and -1 as the last cat number') },
        ],
      },
      {
        file, by: isService ? 'Cat21ApiService.getLatestCatNumbers' : 'fetchLatestCatNumbers', server: 'cat21-indexer', method: 'GET', path: '/api/cats/numbers/*/1',
        cacheable: 'numbers to show, not the state of a coin; the server sets how long they hold',
        answers: [
          { when: 'the indexer has cats', reads: 'the newest numbers', test: null, askedIn: indexerTest('GET /api/cats/numbers/2/1: the newest cats first') },
          { when: 'the indexer has no cats yet', reads: 'an empty page', test: null, askedIn: indexerTest('GET /api/cats/numbers/48/1: an empty page') },
          { when: 'the page size is out of range', reads: 'a page of 1 or 100, itemsPerPage names the size used', test: null, askedIn: indexerTest('GET /api/cats/numbers/101/1: a size out of range is answered with 100') },
          { when: 'the page size is no whole number', reads: 'an error with the server\'s text', test: null, askedIn: indexerTest('GET /api/cats/numbers/abc/1: 400, never cached') },
        ],
      },
    ];
  })),
];

/** Requests that load a file of the page itself, not an answer the code interprets. */
export const ASSET_FETCHES: Array<{ file: string; what: string }> = [
  { file: 'src/inscribe/brotli-wasm-encoder.ts', what: 'the brotli encoder\'s wasm file' },
];
