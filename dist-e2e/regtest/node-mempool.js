"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.waitForNodeMempool = waitForNodeMempool;
exports.esploraMempoolTxids = esploraMempoolTxids;
/**
 * Waiting until bitcoind knows every transaction the Esplora server has accepted.
 *
 * rbitcoin is a node of its own: it answers `POST /tx` as soon as the
 * transaction is in ITS mempool and hands it to bitcoind over the peer
 * connection afterwards. A block mined in between does not contain it. electrs
 * asks bitcoind itself, so there both sides know the transaction at once.
 */
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
/**
 * Blocks until bitcoind knows everything the server has accepted; on timeout
 * the error names what is missing. A transaction already mined that the server
 * still lists is waited for too: it leaves the list with its block.
 * Synchronous, because mining is.
 */
function waitForNodeMempool({ accepted, known, timeoutMs, pollMs = 50, lossFile, explain }) {
    if (lossFile && (0, node_fs_1.existsSync)(lossFile))
        throw new Error(`${(0, node_fs_1.readFileSync)(lossFile, 'utf8')} (found earlier in this run, so nothing was waited for here)`);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const listed = accepted();
        const here = new Set(listed.length === 0 ? [] : known());
        const missing = listed.filter((txid) => !here.has(txid));
        if (missing.length === 0)
            return;
        if (Date.now() >= deadline) {
            const message = `bitcoind does not know what the Esplora server accepted, after ${timeoutMs}ms: ${missing.join(', ')}`;
            if (lossFile)
                (0, node_fs_1.writeFileSync)(lossFile, message);
            throw new Error(explain ? `${message}\n${explain(missing)}` : message);
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollMs);
    }
}
/** The txids an Esplora server lists as unconfirmed, read synchronously. */
function esploraMempoolTxids(esploraUrl) {
    return JSON.parse((0, node_child_process_1.execFileSync)('curl', ['-sS', '--fail', '--max-time', '10', `${esploraUrl}/mempool/txids`], { encoding: 'utf8' }));
}
//# sourceMappingURL=node-mempool.js.map