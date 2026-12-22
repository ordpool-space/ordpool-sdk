import type { RawTransactionPort } from '../cat21-core/read-prevouts.js';
import { readCoinContent, type CoinContentOptions } from '../cat21-ord/read-coin-content.js';
import type { FeeBumpReadPorts } from './fee-bump.core.js';

/** The reads of a fee bump over HTTP: transactions from an Esplora API, contents from both ords. Only the wallet's coins are left to the caller. */
export function esploraFeeBumpPorts(options: CoinContentOptions): Omit<FeeBumpReadPorts, 'utxos'> {
  const base = options.esploraApiUrl.replace(/\/+$/, '');
  const get = async (path: string, signal: AbortSignal | undefined): Promise<Response> => {
    const response = await fetch(`${base}${path}`, { signal });
    if (!response.ok) throw new Error(`electrs ${base}${path} answered ${response.status}`);
    return response;
  };
  const json = async (path: string): Promise<unknown> => (await get(path, options.signal)).json();
  return {
    transactions: {
      rawTransactionHex: async (txid, { signal, maxHexLength }) =>
        readAtMost(await get(`/tx/${txid}/hex`, signal), maxHexLength),
    } satisfies RawTransactionPort,
    confirmation: {
      isConfirmed: async (txid) => {
        const status = (await json(`/tx/${txid}/status`)) as { confirmed?: unknown } | null;
        if (typeof status?.confirmed !== 'boolean') throw new Error(`electrs gave no status for ${txid}`);
        // electrs answers "unconfirmed" for a txid it does not know, so an unconfirmed one must be served as a transaction.
        if (!status.confirmed) await json(`/tx/${txid}`);
        return status.confirmed;
      },
    },
    content: { read: (outpoint, spender) => readCoinContent(outpoint, spender, options) },
    descendants: {
      outspends: (txids) => json(`/txs/outspends?txids=${txids.join(',')}`),
      tx: (txid) => json(`/tx/${txid}`),
    },
  };
}

/** The body as text; stops reading once it is longer than `max` characters. */
async function readAtMost(response: Response, max: number): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
    if (text.length > max) {
      await reader.cancel();
      throw new Error(`longer than ${max} characters`);
    }
  }
}
