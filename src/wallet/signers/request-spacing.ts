import { defer, MonoTypeOperatorFunction, Observable, switchMap, tap, timer } from 'rxjs';

/**
 * Keeps a wallet request out of the moment in which the wallet still closes
 * the window of the request before it.
 *
 * Xverse 2.3.2 usually answers a sign request a few milliseconds before its
 * window is gone. A request sent in that gap can be swallowed: no window
 * opens and no answer ever comes. Measured on the wallet lane with a commit
 * and a reveal signature back to back: sent at once, 4 of 16 (run
 * 50988850216) and 5 of 12 (run 50990267324) hung; sent 50, 150 or 400 ms
 * after the answer, 0 of 36 (run 50990267324). The page gets no event when
 * the window closes, so the distance is a time.
 *
 * This keeps the gap from being met; it is no time limit. A request the wallet
 * never answers stays open, because an open window and a swallowed request
 * look the same to the page, and a person may take any time to sign.
 */

/**
 * The distance between an answer and the next request. The slowest window
 * measured was gone 24 ms after the answer; this leaves about 20 times that
 * for a slower machine.
 */
export const REQUEST_SPACING_MS = 500;

/**
 * Returns a function that sends requests through one shared spacing: a
 * request goes out at once, unless the previous one was answered (signed or
 * refused) less than `REQUEST_SPACING_MS` ago; then it waits for the rest.
 */
export function createRequestSpacing(): <T>(send: () => Observable<T>) => Observable<T> {
  let answeredAt: number | null = null;
  const noteAnswer = <T>(): MonoTypeOperatorFunction<T> => {
    const note = () => { answeredAt = Date.now(); };
    return tap({ next: note, error: note });
  };
  return <T>(send: () => Observable<T>) => defer(() => {
    // Capped, so a system clock set back never holds a request longer.
    const wait = answeredAt === null ? 0 : Math.min(answeredAt + REQUEST_SPACING_MS - Date.now(), REQUEST_SPACING_MS);
    return (wait > 0 ? timer(wait).pipe(switchMap(send)) : send()).pipe(noteAnswer<T>());
  });
}
