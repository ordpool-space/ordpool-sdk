/**
 * Waiting until electrs serves a block: its height, its transactions AND what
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
 * Polls until electrs reports `height` or more, answers 200 on
 * `/block/<blockHash>/txids` and lists the block's coinbase in the newest
 * history of the address it pays. On timeout the error names the last thing
 * that was missing. For a block just mined: that list holds the newest 25.
 */
export declare function waitForElectrsBlock(target: ElectrsBlockTarget): Promise<void>;
//# sourceMappingURL=electrs-synced.d.ts.map