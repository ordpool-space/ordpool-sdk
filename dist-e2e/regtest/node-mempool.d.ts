export interface NodeMempoolTarget {
    /** The txids the Esplora server lists as unconfirmed. */
    accepted: () => string[];
    /** The txids in bitcoind's mempool. */
    known: () => string[];
    timeoutMs: number;
    /** Pause between two polls; 50 ms unless a spec passes less. */
    pollMs?: number;
    /**
     * Shared by every spec of one run. The first wait that times out writes its
     * error there, and every later wait throws it at once: a transaction bitcoind
     * never got stays missing, so waiting again only delays the red run.
     */
    lossFile?: string;
    /** What to add to the error of the wait that timed out: what the nodes say about the missing transactions. */
    explain?: (missing: string[]) => string;
}
/**
 * Blocks until bitcoind knows everything the server has accepted; on timeout
 * the error names what is missing. A transaction already mined that the server
 * still lists is waited for too: it leaves the list with its block.
 * Synchronous, because mining is.
 */
export declare function waitForNodeMempool({ accepted, known, timeoutMs, pollMs, lossFile, explain }: NodeMempoolTarget): void;
/** The txids an Esplora server lists as unconfirmed, read synchronously. */
export declare function esploraMempoolTxids(esploraUrl: string): string[];
//# sourceMappingURL=node-mempool.d.ts.map