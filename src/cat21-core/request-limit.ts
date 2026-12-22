/**
 * How long one read may take, from the request to the last byte of its answer.
 * It ends a server that stopped answering. Generous, because an answer about a
 * coin with many assets is long, and such a coin must not read as "not checked".
 */
export const READ_TIMEOUT_MS = 30_000;

export interface ReadLimit {
  /** Cancels the read, and every other one it is handed to. */
  signal?: AbortSignal;
  /** The time limit of each single request, `READ_TIMEOUT_MS` when not given; never of all requests together. */
  timeoutMs?: number;
}

/**
 * Runs one request, reading its answer included, under its own time limit.
 * `request` hands the signal it gets to `fetch`; that signal ends with the
 * caller's own and with the limit, and the read rejects with the reason of
 * whichever came first.
 */
export async function withinReadLimit<T>(limit: ReadLimit, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal, timeoutMs = READ_TIMEOUT_MS } = limit;
  const own = new AbortController();
  const cancel = () => own.abort(signal?.reason);
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel);
  const timer = setTimeout(() => own.abort(new Error(`no complete answer within ${timeoutMs} ms`)), timeoutMs);
  try {
    return await request(own.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
