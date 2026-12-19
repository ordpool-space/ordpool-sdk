/**
 * Shorten an identifier to its first and last `keep` characters around a
 * single ellipsis character: `6fb976ab…bba1d897`. A value no longer than the
 * two ends together is returned whole, since shortening it would hide nothing.
 */
export function shortenIdentifier(value: string, keep = 8): string {
  if (value.length <= keep * 2) return value;
  return `${value.slice(0, keep)}…${value.slice(-keep)}`;
}
