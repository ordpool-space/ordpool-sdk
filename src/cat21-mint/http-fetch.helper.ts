import { Observable, from } from 'rxjs';

import { broadcastVia } from '../cat21-broadcast/broadcast-response.js';
import { withinReadLimit, type ReadLimit } from '../cat21-core/request-limit.js';

/**
 * Native-`fetch` HTTP primitives for the SDK's stateful clients
 * (`Cat21Service`, `Cat21ApiService`, `UtxoContentScanner`). They load and run
 * anywhere the rest of the SDK does (browser, plain Node, a regtest jest
 * harness), matching the workspace "use fetch, not axios" rule.
 *
 * Each rejects on a non-2xx status, carrying the response BODY as the error
 * message (so an electrs/mempool broadcast rejection keeps its reason, e.g.
 * "txn-mempool-conflict") — the callers' `catchError` chains read `err.message`
 * and surface it unchanged. The `Observable` form wraps the async form so the
 * clients' RxJS pipelines consume it directly.
 */
async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body || `${init?.method ?? 'GET'} ${url} failed: HTTP ${res.status}`);
  }
  return res;
}

/** `GET <url>` → parsed JSON, Promise form. Sends `Accept: application/json`
 * (the ord hosts gate HTML behind it). The framework-agnostic form used by
 * plain-async consumers (the `cat21-api.fetch` twin, bots, CLIs). A server
 * that stops answering fails the read after `limit.timeoutMs`, or `READ_TIMEOUT_MS`.
 * The answer comes from the server, never from the browser's cache, unless `cache` allows it. */
export function fetchJsonAsync<T>(url: string, limit: ReadLimit = {}, cache: RequestCache = 'no-store'): Promise<T> {
  return withinReadLimit(limit, async (signal) => await (await fetchOk(url, { headers: { Accept: 'application/json' }, cache, signal })).json() as T);
}

/** `GET <url>` → parsed JSON, Observable form. Thin RxJS wrapper over
 * `fetchJsonAsync` for the stateful clients' `.pipe(catchError)` chains. */
export function fetchJson<T>(url: string, limit: ReadLimit = {}, cache: RequestCache = 'no-store'): Observable<T> {
  return from(fetchJsonAsync<T>(url, limit, cache));
}

/** `GET <url>` → raw text (e.g. an esplora `/tx/:id/hex` response), from the server every time, under `READ_TIMEOUT_MS`. */
export function fetchText(url: string): Observable<string> {
  return from(withinReadLimit({}, async (signal) => (await fetchOk(url, { cache: 'no-store', signal })).text()));
}

/**
 * `POST <url>` with a signed transaction as hex → its txid (esplora `/tx`), read as `broadcastVia` reads it:
 * a refusal is an error with the server's reason, and an answer that does not show whether the transaction went
 * out, none within `READ_TIMEOUT_MS` included, is a `BroadcastOutcomeUnknownError`.
 */
export function postTxHex(url: string, txHex: string): Observable<string> {
  return from(withinReadLimit({}, (signal) => broadcastVia((body) => fetch(url, { method: 'POST', body, signal }))(txHex)));
}
