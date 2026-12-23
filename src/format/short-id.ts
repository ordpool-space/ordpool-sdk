/**
 * Shorten an identifier to its first and last `keep` characters around a
 * single ellipsis character: `6fb976ab…bba1d897`. A value no longer than the
 * two ends together is returned whole, since shortening it would hide nothing.
 *
 * **Not for an address someone is confirming.** A lookalike address is built to
 * match exactly the characters a short form shows, and the ones that would
 * expose it are hidden. An address on an approval screen is shown in full, in
 * groups: `groupAddressForVerification`, or `addressVerificationChunks` where
 * the reader may also copy it. This form is for references a reader scans or
 * clicks.
 */
export function shortenIdentifier(value: string, keep = 8): string {
  if (value.length <= keep * 2) return value;
  return `${value.slice(0, keep)}…${value.slice(-keep)}`;
}

/**
 * An outpoint with only its txid shortened, so the output index stays whole:
 * `1a2b3c4d…9e8f7a6b:0`. Shortened as one text it would end in the middle of
 * the txid and the index would read as part of it.
 */
export function shortenOutpoint(outpoint: string): string {
  const [txid, ...rest] = outpoint.split(':');
  return [shortenIdentifier(txid), ...rest].join(':');
}
