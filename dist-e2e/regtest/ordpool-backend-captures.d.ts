/** `GET /api/v1/blocks/<h>` of the ordpool backend, captured: `{ source, capturedAt, body }`, `body` the block list. */
export declare function ordpoolBlocksCapture(): {
    source: string;
    capturedAt: string;
    body: unknown[];
};
/** The ordpool backend's WebSocket frames, captured: `{ source, capturedAt, frames: { blocks, 'projected-block-transactions' } }`. */
export declare function ordpoolWsCapture(): {
    source: string;
    capturedAt: string;
    frames: Record<string, unknown>;
};
export { sameJsonShape } from 'ordpool-sdk/testing';
//# sourceMappingURL=ordpool-backend-captures.d.ts.map