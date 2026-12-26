import { OpenSends } from '../history/open-sends.js';

/** The page's list of open sends for specs that are not about it: the node it asks gives no answer. */
export function openSendsWithoutNode(): OpenSends {
  const noAnswer = async (): Promise<never> => { throw new Error('no node in this spec'); };
  return new OpenSends(() => ({ txStatus: noAnswer, spenderOf: noAnswer, txHex: noAnswer, sendTransaction: noAnswer, blockHeightOf: noAnswer, tipHeight: noAnswer }));
}
