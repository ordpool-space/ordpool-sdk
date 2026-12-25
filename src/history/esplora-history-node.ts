/** The node questions of a history check over Esplora-compatible servers. */
import { esploraTxStatus, type EsploraTxStatusOptions } from '../inscribe/inscribe-history.js';
import { esploraSendTransaction, esploraTestPackage } from '../inscribe/inscribe-package-broadcast.js';
import { parseJson } from '../inscribe/json-body.js';
import { errorMessage } from '../wallet/wallet-error.js';
import type { CoinSpender, HistoryNodePorts } from './check-history-entry.js';

const TXID = /^[0-9a-f]{64}$/;

/**
 * `HistoryNodePorts` over one or more base URLs. A question goes to them in
 * order and the first readable answer counts; without one it rejects, also on
 * a 404. A transaction is sent to all of them.
 */
export function esploraHistoryNode(endpoints: ReadonlyArray<string>, options: EsploraTxStatusOptions = {}): HistoryNodePorts {
  const bases = endpoints.map((e) => e.replace(/\/+$/, ''));
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  /** `read` gives null for an answer that is not the one asked for. */
  async function ask<T>(path: string, read: (text: string) => T | null): Promise<T> {
    const failures: string[] = [];
    for (const base of bases) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}${path}`, { cache: 'no-store', signal: controller.signal });
        const text = await res.text();
        const value = res.ok ? read(text) : null;
        if (value !== null) return value;
        failures.push(`${base}: HTTP ${res.status} ${text.slice(0, 200)}`);
      } catch (err) {
        failures.push(`${base}: ${errorMessage(err)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`${path} unavailable: ${failures.join(' | ')}`);
  }

  const testPackage = esploraTestPackage(endpoints, options);

  return {
    txStatus: esploraTxStatus(endpoints, options),
    refusalOf: async (signedHex) => {
      const [check] = await testPackage([signedHex]);
      if (check?.allowed === true) return null;
      const reason = check?.['reject-reason'];
      if (!reason) throw new Error('/txs/test: refused without a reason');
      return reason;
    },
    spenderOf: (outpoint) => {
      const [txid, vout] = outpoint.split(':');
      return ask(`/tx/${txid}/outspend/${vout}`, readSpender);
    },
    txHex: (txid) => ask(`/tx/${txid}/hex`, (text) => (/^([0-9a-f]{2})+$/.test(text.trim()) ? text.trim() : null)),
    tipHeight: () => ask('/blocks/tip/height', (text) => (/^\d+$/.test(text.trim()) ? Number(text) : null)),
    blockHeightOf: async (txid) => (await ask(`/tx/${txid}`, readBlock)).height,
    sendTransaction: esploraSendTransaction(endpoints, options),
  };
}

/** `{ spent, txid, status: { confirmed, block_height } }`; null when the spender or its place is missing from the answer. */
function readSpender(text: string): CoinSpender | null {
  const body = parseJson(text) as { spent?: unknown; txid?: unknown; status?: { confirmed?: unknown; block_height?: unknown } } | null | undefined;
  if (body?.spent === false) return { by: null };
  if (body?.spent !== true || typeof body.txid !== 'string' || !TXID.test(body.txid)) return null;
  if (body.status?.confirmed === false) return { by: body.txid, height: null };
  const height = body.status?.confirmed === true ? body.status.block_height : null;
  return typeof height === 'number' && Number.isSafeInteger(height) ? { by: body.txid, height } : null;
}

/** `{ status: { confirmed, block_height } }`; null when the answer says neither. */
function readBlock(text: string): { height: number | null } | null {
  const status = (parseJson(text) as { status?: { confirmed?: unknown; block_height?: unknown } } | null | undefined)?.status;
  if (status?.confirmed === false) return { height: null };
  const height = status?.confirmed === true ? status.block_height : null;
  return typeof height === 'number' && Number.isSafeInteger(height) ? { height } : null;
}
