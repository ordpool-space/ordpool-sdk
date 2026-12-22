/**
 * Runs a long search in short slices, so checking a coin with thousands of sat
 * ranges never holds up the page. The search is a generator that yields where
 * it can pause; `drain` runs it in one go, `runInSlices` hands the thread back
 * between slices. Both run the same search.
 */

/** A search that can pause at each `yield` and returns its result. */
export type Steps<T> = Generator<void, T, void>;

/** How long one slice runs before the thread is handed back. */
export const SLICE_MS = 4;

/** Runs a search to its end in one go. */
export function drain<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Runs a search to its end, handing the thread back every `SLICE_MS`. Resolves
 * with the complete result only: aborting `signal` rejects with its reason, so
 * a search that was stopped never reads as one that found nothing.
 */
export async function runInSlices<T>(steps: Steps<T>, signal?: AbortSignal): Promise<T> {
  throwIfStopped(signal);
  let pauseAt = performance.now() + SLICE_MS;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() < pauseAt) continue;
    await handBack();
    throwIfStopped(signal);
    pauseAt = performance.now() + SLICE_MS;
  }
}

/** `AbortSignal.throwIfAborted`, which jsdom does not have. */
function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason;
}

/**
 * Lets the host run its other tasks. `scheduler.yield` where the host has it,
 * else a message to ourselves: neither is slowed down in a background tab, as
 * a chain of timers is, and both exist in pages, service workers and Node. A
 * timer only where there is no message channel at all (jsdom).
 */
function handBack(): Promise<void> {
  const { scheduler } = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => { setTimeout(resolve, 0); });
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
