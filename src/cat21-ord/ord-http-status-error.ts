/**
 * An ord or cat21-ord request that got an answer, but not a 2xx one. Thrown by
 * the `/output` and `/inscription` readers so a caller can tell "the index
 * answered with a status" from "the request never got an answer" (network,
 * abort, an unloaded document), which reject with the platform's own error.
 */
export class OrdHttpStatusError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = 'OrdHttpStatusError';
    this.status = status;
    this.url = url;
  }
}
