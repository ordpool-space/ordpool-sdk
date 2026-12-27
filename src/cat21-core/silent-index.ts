import type { CatUtxoContentPort } from './cat-utxo-content.js';
import type { ContentScanPort } from './ports.js';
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

/**
 * `scan` for a choice beside a coin the person picked. That coin's own read
 * follows a scan without an answer in any case, so it starts as soon as the
 * scan ends and runs beside the choice, instead of after it. `port` has to
 * remember its reads (`readOncePerOutpoint`): the check of the pick then takes
 * up this read, its failure included.
 */
export function readingPickAhead(scan: ContentScanPort, port: CatUtxoContentPort, picked: { txid: string; vout: number } | null | undefined): ContentScanPort {
  if (!picked) return scan;
  const pick = `${picked.txid}:${picked.vout}`;
  return {
    classify: async (outpoint) => {
      try {
        return await scan.classify(outpoint);
      } catch (err) {
        // The check of the pick awaits the same read and tells its failure.
        if (outpoint === pick && err instanceof NoAnswerError) port.inspectCatUtxo(outpoint).catch(() => undefined);
        throw err;
      }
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
