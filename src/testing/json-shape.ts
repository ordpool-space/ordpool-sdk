/** The JSON shape check the captured-answer contracts use (SDK fixtures and the e2e stub alike). */

/**
 * Where `actual` differs in shape from `captured`: one line per path. Same
 * shape means the same keys at every level with the same JSON type (null
 * stands for any type, as the backend answers null where an index is off);
 * an array is compared by its first element, an empty array matches any.
 * Empty when the shapes agree.
 */
export function sameJsonShape(actual: unknown, captured: unknown, at = '$'): string[] {
  const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  const a = kind(actual);
  const c = kind(captured);
  if (a === 'null' || c === 'null') return [];
  if (a !== c) return [`${at}: ${a}, captured ${c}`];
  if (a === 'array') {
    const [first] = actual as unknown[];
    const [capturedFirst] = captured as unknown[];
    return first === undefined || capturedFirst === undefined ? [] : sameJsonShape(first, capturedFirst, `${at}[0]`);
  }
  if (a !== 'object') return [];
  const ao = actual as Record<string, unknown>;
  const co = captured as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(co)) if (!(k in ao)) out.push(`${at}.${k}: missing`);
  for (const k of Object.keys(ao)) if (!(k in co)) out.push(`${at}.${k}: not in the capture`);
  for (const k of Object.keys(co)) if (k in ao) out.push(...sameJsonShape(ao[k], co[k], `${at}.${k}`));
  return out;
}
