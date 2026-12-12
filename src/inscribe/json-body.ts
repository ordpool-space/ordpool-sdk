/*
 * Internal to the inscribe network helpers and re-exported by no barrel.
 */

/** `JSON.parse` that returns `undefined` instead of throwing, so a bad body keeps its real status. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
