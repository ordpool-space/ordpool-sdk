"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.sameJsonShape = void 0;
exports.ordpoolBlocksCapture = ordpoolBlocksCapture;
exports.ordpoolWsCapture = ordpoolWsCapture;
/**
 * Captured answers of our own ordpool backend (api.ordpool.space), for the
 * contract a stand-in must keep: what the start page loads (`/api/v1/blocks`
 * and the WebSocket's `blocks` and `projected-block-transactions`). Each file
 * under `fixtures/` carries its source and capture date; the values are
 * mainnet and only their shape is the contract (`sameJsonShape`).
 */
const node_fs_1 = require("node:fs");
const path = __importStar(require("node:path"));
/** The fixtures sit two levels under the package root, from `e2e/regtest` and from `dist-e2e/regtest` alike. */
const FIXTURES = path.resolve(__dirname, '..', '..', 'e2e', 'regtest', 'fixtures');
const read = (file) => JSON.parse((0, node_fs_1.readFileSync)(path.join(FIXTURES, file), 'utf8'));
/** `GET /api/v1/blocks/<h>` of the ordpool backend, captured: `{ source, capturedAt, body }`, `body` the block list. */
function ordpoolBlocksCapture() {
    return read('ordpool-api-v1-blocks.capture.json');
}
/** The ordpool backend's WebSocket frames, captured: `{ source, capturedAt, frames: { blocks, 'projected-block-transactions' } }`. */
function ordpoolWsCapture() {
    return read('ordpool-ws.capture.json');
}
var testing_1 = require("ordpool-sdk/testing");
Object.defineProperty(exports, "sameJsonShape", { enumerable: true, get: function () { return testing_1.sameJsonShape; } });
//# sourceMappingURL=ordpool-backend-captures.js.map