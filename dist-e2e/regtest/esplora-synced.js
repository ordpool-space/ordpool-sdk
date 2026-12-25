"use strict";
/**
 * Waiting until the Esplora server serves a block: its height, its transactions AND what
 * they spend and pay.
 *
 * ordpool-electrs `Indexer::update` (src/new_index/schema.rs) applies the new
 * block headers first, and `/blocks/tip/height` reads those headers. It
 * writes the blocks' transactions (`add`, which `/block/<hash>/txids` and
 * `/tx/<txid>` read) only afterwards, and the history (`index`: address
 * history and which transaction spends which coin) after that again. So the
 * height can already stand while `/tx/<txid>` for a transaction in that block
 * answers 404, and the transactions while `/tx/<txid>/outspend/<n>` still names
 * a spender in that block as unconfirmed, read from electrs' mempool.
 *
 * `index` writes the history of a block in one database batch
 * (src/new_index/db.rs `write`), so the block's first transaction in the
 * history of the address it pays says that all of it is there.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.waitForEsploraBlock = waitForEsploraBlock;
/**
 * Polls until it reports `height` or more, answers 200 on
 * `/block/<blockHash>/txids` and lists the block's coinbase in the newest
 * history of the address it pays. On timeout the error names the last thing
 * that was missing. For a block just mined: that list holds the newest 25.
 */
async function waitForEsploraBlock(target) {
    const fetchFn = target.fetchFn ?? ((url) => fetch(url));
    const pollMs = target.pollMs ?? 200;
    const deadline = Date.now() + target.timeoutMs;
    let lastFailure = 'no answer yet';
    for (;;) {
        try {
            const tip = await fetchFn(`${target.esploraUrl}/blocks/tip/height`);
            const tipText = await tip.text();
            const tipHeight = Number(tipText);
            // Only an ok answer holding a number is a height; an error body or an
            // empty one is Number NaN, and NaN compares false against any height.
            if (!tip.ok) {
                lastFailure = `GET /blocks/tip/height -> HTTP ${tip.status}`;
            }
            else if (tipText.trim() === '' || !Number.isFinite(tipHeight) || tipHeight < target.height) {
                lastFailure = `tip height ${tipText}`;
            }
            else {
                const txids = await fetchFn(`${target.esploraUrl}/block/${target.blockHash}/txids`);
                if (txids.ok) {
                    const missing = await missingHistory(target.esploraUrl, JSON.parse(await txids.text())[0], fetchFn);
                    if (missing === null)
                        return;
                    lastFailure = missing;
                }
                else {
                    lastFailure = `GET /block/${target.blockHash}/txids -> HTTP ${txids.status}`;
                }
            }
        }
        catch (error) {
            // The server not accepting connections yet.
            lastFailure = error instanceof Error ? error.message : String(error);
        }
        if (Date.now() >= deadline) {
            throw new Error(`the Esplora server didn't serve block ${target.height} (${target.blockHash}) within ${target.timeoutMs}ms; last: ${lastFailure}`);
        }
        await new Promise((r) => setTimeout(r, pollMs));
    }
}
/** What still keeps `coinbase` out of the history of the address it pays, null when it is there. */
async function missingHistory(esploraUrl, coinbase, fetchFn) {
    const tx = await fetchFn(`${esploraUrl}/tx/${coinbase}`);
    if (!tx.ok)
        return `GET /tx/${coinbase} -> HTTP ${tx.status}`;
    const { vout } = JSON.parse(await tx.text());
    const address = vout[0].scriptpubkey_address;
    if (!address)
        return `coinbase ${coinbase} pays no address, so its history cannot be asked for`;
    const history = await fetchFn(`${esploraUrl}/address/${address}/txs/chain`);
    if (!history.ok)
        return `GET /address/${address}/txs/chain -> HTTP ${history.status}`;
    const listed = JSON.parse(await history.text()).some((t) => t.txid === coinbase);
    return listed ? null : `coinbase ${coinbase} not in the history of ${address} yet`;
}
//# sourceMappingURL=esplora-synced.js.map