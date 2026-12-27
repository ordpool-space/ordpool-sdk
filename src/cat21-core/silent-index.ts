import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { NoAnswerError } from './request-limit.js';
import { LAST_TRY_MS } from './slots.js';

/**
 * For work that reads one coin after the other through `port`: a silent index
 * is waited for once. After a read without an answer the next one has
 * `LAST_TRY_MS`, and when that passes too, every further read is refused with
 * a `NoAnswerError` without asking. An answer, also a refusal, gives the next
 * read its full time again. One watch per piece of work: the next one asks anew.
 */
export function watchingForSilence(port: CatUtxoContentPort) {
  let isLastTry = false;
  let silent = false;
  return {
    /** The next read has `LAST_TRY_MS`: the index gave no usable answer about this coin before. */
    expectSilence: () => { isLastTry = true; },
    /** Whether the last try passed without an answer. */
    isSilent: () => silent,
    port: {
      inspectCatUtxo: async (outpoint: string) => {
        if (silent) throw new NoAnswerError(`${outpoint} was not asked about: the index does not answer`);
        const wasLastTry = isLastTry;
        const read = port.inspectCatUtxo(outpoint);
        try {
          const content = await (wasLastTry ? withinLastTry(read) : read);
          isLastTry = false;
          return content;
        } catch (err) {
          isLastTry = err instanceof NoAnswerError;
          silent = wasLastTry && isLastTry;
          throw err;
        }
      },
    },
  };
}

async function withinLastTry<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswerError(`no answer within ${LAST_TRY_MS} ms`)), LAST_TRY_MS);
  });
  try {
    return await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
  }
}
