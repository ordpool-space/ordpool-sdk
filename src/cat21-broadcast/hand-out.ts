import { handedOutFailure, sendFailure, type TxFailureFieldsSet } from './tx-failure-message.js';

/** How a failure reads, by whether a wallet outside the browser had been given a transaction it can send by itself. */
export const failureAfter = (handedOut: boolean): ((raw: string) => TxFailureFieldsSet) => (handedOut ? handedOutFailure : sendFailure);

type Prompt = (unsigned: { base64: string; hex: string }) => Promise<string>;

/**
 * The export prompt of an action with one transaction, and how its failures read. Only a wallet
 * outside the browser is asked through it, and from that moment on it may have
 * sent the transaction by itself, so no failure says any more that nothing was
 * sent (`handedOutFailure`). Before it the usual sentences hold (`sendFailure`).
 */
export function handOut(prompt: Prompt | undefined): { prompt: Prompt | undefined; failure(raw: string): TxFailureFieldsSet; exported(): string | null } {
  let exported: string | null = null;
  return {
    prompt: prompt && ((unsigned) => {
      exported = unsigned.hex;
      return prompt(unsigned);
    }),
    failure: (raw) => failureAfter(exported !== null)(raw),
    /** What the wallet was given, null before that. */
    exported: () => exported,
  };
}
