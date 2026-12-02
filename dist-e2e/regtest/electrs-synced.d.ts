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
/** The part of `fetch` this wait uses, so a spec can answer for electrs. */
export type FetchLike = (url: string) => Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
}>;
export interface ElectrsBlockTarget {
    electrsUrl: string;
    /** The height electrs must report at least. */
    height: number;
    /** bitcoind's hash of the block at `height`, whose transactions electrs must serve. */
    blockHash: string;
    timeoutMs: number;
    /** Pause between two polls; 200 ms unless a spec passes less. */
    pollMs?: number;
    fetchFn?: FetchLike;
}
/**
 * Polls until electrs reports `height` or more and answers 200 on
 * `/block/<blockHash>/txids`. On timeout the error names the last thing that
 * was missing.
 */
export declare function waitForElectrsBlock(target: ElectrsBlockTarget): Promise<void>;
//# sourceMappingURL=electrs-synced.d.ts.map