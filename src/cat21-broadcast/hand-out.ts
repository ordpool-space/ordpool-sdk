import { handedOutFailure, sendFailure, type TxFailureFieldsSet } from './tx-failure-message.js';

type Prompt = (unsigned: { base64: string; hex: string }) => Promise<string>;

/**
 * The export prompt of one action, and how its failures read. Only a wallet
 * outside the browser is asked through it, and from that moment on it may have
 * sent the transaction by itself, so no failure says any more that nothing was
 * sent (`handedOutFailure`). Before it the usual sentences hold (`sendFailure`).
 */
export function handOut(prompt: Prompt | undefined): { prompt: Prompt | undefined; failure(raw: string): TxFailureFieldsSet } {
  let handedOut = false;
  return {
    prompt: prompt && ((unsigned) => {
      handedOut = true;
      return prompt(unsigned);
    }),
    failure: (raw) => (handedOut ? handedOutFailure(raw) : sendFailure(raw)),
  };
}
