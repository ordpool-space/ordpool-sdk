"use strict";
/**
 * Waiting until electrs serves a block: its height AND its transactions.
 *
 * ordpool-electrs `Indexer::update` (src/new_index/schema.rs) applies the new
 * block headers first, and `/blocks/tip/height` reads those headers. It
 * writes the blocks' transactions (`add`, which `/block/<hash>/txids` and
 * `/tx/<txid>` read) only afterwards, and address history (`index`) after
 * that again. So the height alone can already stand while `/tx/<txid>` for a
 * transaction in that block still answers 404. Address reads keep their own
 * waits (`waitForUtxoMatching`).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.waitForElectrsBlock = waitForElectrsBlock;
/**
 * Polls until electrs reports `height` or more and answers 200 on
 * `/block/<blockHash>/txids`. On timeout the error names the last thing that
 * was missing.
 */
async function waitForElectrsBlock(target) {
    const fetchFn = target.fetchFn ?? ((url) => fetch(url));
    const pollMs = target.pollMs ?? 200;
    const deadline = Date.now() + target.timeoutMs;
    let lastFailure = 'no answer yet';
    for (;;) {
        try {
            const tip = await fetchFn(`${target.electrsUrl}/blocks/tip/height`);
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
                const txids = await fetchFn(`${target.electrsUrl}/block/${target.blockHash}/txids`);
                if (txids.ok)
                    return;
                lastFailure = `GET /block/${target.blockHash}/txids -> HTTP ${txids.status}`;
            }
        }
        catch (error) {
            // electrs not accepting connections yet.
            lastFailure = error instanceof Error ? error.message : String(error);
        }
        if (Date.now() >= deadline) {
            throw new Error(`electrs didn't serve block ${target.height} (${target.blockHash}) within ${target.timeoutMs}ms; last: ${lastFailure}`);
        }
        await new Promise((r) => setTimeout(r, pollMs));
    }
}
//# sourceMappingURL=electrs-synced.js.map