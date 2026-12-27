import type { CatUtxoContent, CatUtxoContentPort } from './cat-utxo-content.js';
import type { ContentScanPort, UtxoClassification } from './ports.js';
import { NoAnswerError } from './request-limit.js';

export interface IndexPorts {
  scan: ContentScanPort;
  catUtxoContent: CatUtxoContentPort;
}

/**
 * What the indexes answered for the preview a page shows. A ticked checkbox
 * confirms exactly that preview and changes no coin, so it is worked out again
 * from these answers, without a request: with a silent index every new round of
 * questions would keep the button disabled for as long as the first one did.
 *
 * Only the preview may use this. The execute methods read the coins they spend
 * again before the wallet is asked, and every other input asks the indexes anew.
 */
export class PreviewReads {
  /** The answers of the preview asked for last; `null` once a click has read the coins itself. */
  private shown: ReturnType<typeof answersOf> | null = null;

  /**
   * The ports for a preview that asks the indexes, and remembers their answers.
   * A port is taken from the page when the preview uses it, so one that cannot
   * be had fails the whole preview instead of leaving every coin "not checked".
   */
  asking(ports: IndexPorts): IndexPorts {
    const answers = answersOf();
    this.shown = answers;
    return {
      get scan() {
        const { scan } = ports;
        return { classify: (outpoint: string) => remembered(answers.scans, outpoint, scan.classify(outpoint)) };
      },
      get catUtxoContent() {
        const { catUtxoContent } = ports;
        return { inspectCatUtxo: (outpoint: string) => remembered(answers.contents, outpoint, catUtxoContent.inspectCatUtxo(outpoint)) };
      },
    };
  }

  /**
   * A click reads the coins itself, so from here on the shown answers may be
   * outdated: whatever refuses the click, the next checkbox asks the indexes
   * anew. Otherwise it would confirm the refused contents again and again.
   */
  clicked(): void {
    this.shown = null;
  }

  /** The preview that asked is on the page. One a click has overtaken stays forgotten. */
  isShown(): void {
    if (this.shown) this.shown.isComplete = true;
  }

  /**
   * The ports that repeat the answers of the shown preview; `null` while there
   * is none, also after a click. A coin that preview did not ask about, or got
   * no answer for yet, is unanswered here too, so it stays "not checked".
   */
  repeating(): IndexPorts | null {
    if (!this.shown?.isComplete) return null;
    const { scans, contents } = this.shown;
    return { scan: { classify: async (o) => repeated(scans, o) }, catUtxoContent: { inspectCatUtxo: async (o) => repeated(contents, o) } };
  }
}

type Answers<T> = Map<string, PromiseSettledResult<T>>;

function answersOf() {
  return { scans: new Map() as Answers<UtxoClassification>, contents: new Map() as Answers<CatUtxoContent>, isComplete: false };
}

async function remembered<T>(answers: Answers<T>, outpoint: string, read: Promise<T>): Promise<T> {
  try {
    const value = await read;
    answers.set(outpoint, { status: 'fulfilled', value });
    return value;
  } catch (reason) {
    answers.set(outpoint, { status: 'rejected', reason });
    throw reason;
  }
}

function repeated<T>(answers: Answers<T>, outpoint: string): T {
  const answer = answers.get(outpoint);
  if (answer?.status === 'fulfilled') return answer.value;
  throw answer ? answer.reason : new NoAnswerError(`${outpoint} has no answer in the preview shown`);
}
