/**
 * JSON.parse for ord's answers, without losing digits.
 *
 * ord serialises its u64 and u128 fields as bare JSON numbers (serde):
 * `Pile.amount: u128` (`crates/ordinals/src/pile.rs:5`),
 * `RuneEntry.burned / mints / premine: u128` (`src/index/entry.rs:45,48,50`),
 * `Terms.amount / cap: Option<u128>` (`crates/ordinals/src/terms.rs:5-6`).
 * `JSON.parse` turns every number into a float, so a value above
 * `Number.MAX_SAFE_INTEGER` arrives rounded: UNCOMMON•GOODS' cap
 * 340282366920938463463374607431768211455 (`/rune/1:0`) reads as
 * ...211456.
 *
 * `parseOrdJson` returns what `JSON.parse` returns, except that an integer
 * literal outside the safe range comes back as a `bigint`. Fractions and
 * exponents stay numbers. `readRuneBalance` and `formatRunePile` take the
 * bigint as it is.
 *
 * A small recursive-descent parser, because the `JSON.parse` reviver's
 * `context.source` (which would expose the literal) is missing in parts of
 * Safari. Strings are decoded by `JSON.parse` itself, so escapes behave
 * exactly as there.
 */
export function parseOrdJson(text: string): unknown {
  let i = 0;

  const fail = (what: string): never => {
    throw new SyntaxError(`parseOrdJson: ${what} at position ${i}`);
  };
  const skipWhitespace = (): void => {
    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++;
  };
  const expect = (literal: string): void => {
    if (text.startsWith(literal, i)) i += literal.length;
    else fail(`expected ${literal}`);
  };

  const parseString = (): string => {
    const start = i;
    i++; // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++;
      i++;
    }
    if (i >= text.length) fail('unterminated string');
    i++; // closing quote
    return JSON.parse(text.slice(start, i)) as string;
  };

  const parseNumber = (): number | bigint => {
    const match = /^-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!match) return fail('invalid number');
    const literal = match[0];
    i += literal.length;
    const isInteger = match[1] === undefined && match[2] === undefined;
    if (isInteger) {
      const big = BigInt(literal);
      if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) return big;
    }
    return Number(literal);
  };

  const parseValue = (): unknown => {
    skipWhitespace();
    const c = text[i];
    if (c === '{') {
      i++;
      const out: Record<string, unknown> = {};
      skipWhitespace();
      if (text[i] === '}') { i++; return out; }
      for (;;) {
        skipWhitespace();
        if (text[i] !== '"') fail('expected a key');
        const key = parseString();
        skipWhitespace();
        expect(':');
        // defineProperty, as JSON.parse does: an own `__proto__` key stays a key.
        Object.defineProperty(out, key, { value: parseValue(), enumerable: true, writable: true, configurable: true });
        skipWhitespace();
        if (text[i] === ',') { i++; continue; }
        expect('}');
        return out;
      }
    }
    if (c === '[') {
      i++;
      const out: unknown[] = [];
      skipWhitespace();
      if (text[i] === ']') { i++; return out; }
      for (;;) {
        out.push(parseValue());
        skipWhitespace();
        if (text[i] === ',') { i++; continue; }
        expect(']');
        return out;
      }
    }
    if (c === '"') return parseString();
    if (c === 't') { expect('true'); return true; }
    if (c === 'f') { expect('false'); return false; }
    if (c === 'n') { expect('null'); return null; }
    return parseNumber();
  };

  const value = parseValue();
  skipWhitespace();
  if (i !== text.length) fail('unexpected trailing content');
  return value;
}
