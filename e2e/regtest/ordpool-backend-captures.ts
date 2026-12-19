/**
 * Captured answers of our own ordpool backend (api.ordpool.space), for the
 * contract a stand-in must keep: what the start page loads (`/api/v1/blocks`
 * and the WebSocket's `blocks` and `projected-block-transactions`). Each file
 * under `fixtures/` carries its source and capture date; the values are
 * mainnet and only their shape is the contract (`sameJsonShape`).
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

/** The fixtures sit two levels under the package root, from `e2e/regtest` and from `dist-e2e/regtest` alike. */
const FIXTURES = path.resolve(__dirname, '..', '..', 'e2e', 'regtest', 'fixtures');

const read = <T>(file: string): T => JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8')) as T;

/** `GET /api/v1/blocks/<h>` of the ordpool backend, captured: `{ source, capturedAt, body }`, `body` the block list. */
export function ordpoolBlocksCapture(): { source: string; capturedAt: string; body: unknown[] } {
  return read('ordpool-api-v1-blocks.capture.json');
}

/** The ordpool backend's WebSocket frames, captured: `{ source, capturedAt, frames: { blocks, 'projected-block-transactions' } }`. */
export function ordpoolWsCapture(): { source: string; capturedAt: string; frames: Record<string, unknown> } {
  return read('ordpool-ws.capture.json');
}

export { sameJsonShape } from 'ordpool-sdk/testing';
