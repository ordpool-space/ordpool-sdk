/**
 * A rune balance in base units, rendered the way ord renders it.
 *
 * ord's `/output/` reports a rune amount in BASE units together with the
 * rune's divisibility, so the displayed figure is `amount / 10^divisibility`.
 * The amount is a u128 and routinely exceeds `Number.MAX_SAFE_INTEGER`, so the
 * conversion has to stay in BigInt from end to end: parsing it into a JS number
 * anywhere on the way silently rounds a holder's balance.
 *
 * The formatting is not a free choice. It mirrors ord's `Pile` display
 * (`crates/ordinals/src/pile.rs`) exactly, and is pinned by ord's own test
 * vectors, so three consumers rendering the same row cannot drift from each
 * other or from the explorer.
 */

/** ord's ceiling on a rune's divisibility (`Etching::MAX_DIVISIBILITY`). */
export const MAX_RUNE_DIVISIBILITY = 38;

/**
 * Render `amount` base units of a rune with `divisibility` decimal places,
 * as ord does.
 *
 * ord drops a zero fraction and strips trailing zeros from a non-zero one, so
 * the output is the shortest exact form: 100 at divisibility 2 is `"1"`, not
 * `"1.00"`, and 1100 at divisibility 3 is `"1.1"`, not `"1.100"`. It never
 * rounds and never uses exponent notation.
 *
 * Digit grouping is deliberately not applied; that is the caller's
 * presentation choice. ord pairs the figure with the rune's symbol separated
 * by a NON-BREAKING space (U+00A0), falling back to the currency sign `¤` when
 * a rune has no symbol, if a caller wants ord's complete rendering.
 *
 * @param amount Base units, in any of the shapes ord's JSON uses. `/output/`
 *               emits the amount as a JSON NUMBER, `/address/` as a STRING, so
 *               both are accepted along with a bigint. A caller converting a
 *               number itself must use `BigInt(n)`, never `String(n)`:
 *               `String(1e21)` is `"1e+21"`, which is refused, and the amount
 *               would vanish from the row.
 *
 *               A number above `Number.MAX_SAFE_INTEGER` may ALREADY be
 *               approximate, because ord emits a u128 as a JSON number and the
 *               rounding happens inside `JSON.parse`, before any of this runs.
 *               Nothing here can recover those digits. What to do about it
 *               depends on which endpoint the caller reads, so:
 *
 *               - reading `/address/`, the amounts arrive as strings and are
 *                 already exact; pass them through as strings and there is
 *                 nothing to think about;
 *               - reading `/output/`, which is per-outpoint and has no string
 *                 form to switch to, the only way to keep every digit is to
 *                 stop `JSON.parse` seeing the number at all: take the
 *                 response as text and parse it with something bigint-aware.
 *                 Short of that the approximation is already in the value, and
 *                 for a figure that is only being displayed it is usually
 *                 fine to accept it.
 * @param divisibility Decimal places, 0 to {@link MAX_RUNE_DIVISIBILITY}.
 */
export function formatRuneAmount(amount: string | number | bigint, divisibility: number): string {
  if (!Number.isInteger(divisibility) || divisibility < 0 || divisibility > MAX_RUNE_DIVISIBILITY) {
    throw new Error(`divisibility must be an integer 0..${MAX_RUNE_DIVISIBILITY}; got ${divisibility}`);
  }
  const base = toBaseUnits(amount);

  if (divisibility === 0) return base.toString();

  const cutoff = 10n ** BigInt(divisibility);
  const whole = base / cutoff;
  const fractional = base % cutoff;
  if (fractional === 0n) return whole.toString();

  // Left-pad to the full width so 6 at divisibility 3 is ".006", then strip
  // the trailing zeros ord strips.
  const padded = fractional.toString().padStart(divisibility, '0').replace(/0+$/, '');
  return `${whole}.${padded}`;
}

/** Parse base units without ever introducing a JS number of our own. */
function toBaseUnits(amount: string | number | bigint): bigint {
  if (typeof amount === 'bigint') {
    if (amount < 0n) throw new Error(`a rune amount cannot be negative; got ${amount}`);
    return amount;
  }
  if (typeof amount === 'number') {
    // A fraction here means something upstream already corrupted the value, so
    // it is refused rather than rounded into a plausible-looking balance.
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error(`a rune amount must be a non-negative integer; got ${amount}`);
    }
    return BigInt(amount);
  }
  const text = amount.trim();
  // BigInt() accepts "0x…" and "" and would quietly turn them into something
  // else; a rune amount is plain decimal digits.
  if (!/^\d+$/.test(text)) {
    throw new Error(`a rune amount must be decimal base units; got ${JSON.stringify(amount)}`);
  }
  return BigInt(text);
}

/** A rune balance as ord's `/output/` reports it. */
export interface RunePile {
  /** Base units, as ord emits them: a number on `/output/`, a string on `/address/`. */
  amount: string | number | bigint;
  /** Decimal places, 0 to {@link MAX_RUNE_DIVISIBILITY}. */
  divisibility: number;
  /** The rune's symbol. Absent for a rune that has none. */
  symbol?: string | null;
}

/**
 * ord separates the figure from the symbol with U+00A0, a NON-BREAKING space,
 * so a rune amount never wraps away from its symbol.
 */
export const RUNE_SYMBOL_SEPARATOR = '\u00A0';

/** What ord shows for a rune with no symbol: the generic currency sign. */
export const RUNE_SYMBOL_FALLBACK = '\u00A4';

/** One letter, digit, punctuation mark or symbol that shows something; Braille blank is a symbol without a dot. */
const VISIBLE_SYMBOL = /^(?!\p{Default_Ignorable_Code_Point}|\u2800)[\p{L}\p{N}\p{P}\p{S}]$/u;

/**
 * The symbol of a rune, or null. Whoever etches a rune picks any Unicode
 * character for it, also one that shows nothing or turns the direction of the
 * text around it. Only one visible character is shown next to an amount.
 */
function visibleSymbol(symbol: unknown): string | null {
  return typeof symbol === 'string' && VISIBLE_SYMBOL.test(symbol) ? symbol : null;
}

/**
 * A rune balance in a JSON-safe shape: base units as a decimal string, so it
 * survives `JSON.stringify` (a bigint does not) and keeps every digit of a
 * u128 that a string carried in.
 */
export interface RuneBalance {
  amount: string;
  divisibility: number;
  symbol: string | null;
}

/**
 * Read one balance object from ord's `/output/<outpoint>` `runes` map, or null
 * when it is not a readable pile.
 *
 * ord serialises the amount as a bare JSON NUMBER; a string or bigint is
 * accepted too. A number is taken only as a non-negative integer, read through
 * `BigInt`, never `String`: `String(1e21)` is `"1e+21"`. A number above
 * `Number.MAX_SAFE_INTEGER` has already lost its last digits inside
 * `JSON.parse`, before this runs, and nothing here can recover them.
 */
export function readRuneBalance(value: unknown): RuneBalance | null {
  if (typeof value !== 'object' || value === null) return null;
  const { amount, divisibility, symbol } = value as { amount?: unknown; divisibility?: unknown; symbol?: unknown };
  let units: string | null = null;
  if (typeof amount === 'number' && Number.isInteger(amount) && amount >= 0) units = BigInt(amount).toString();
  else if (typeof amount === 'bigint' && amount >= 0n) units = amount.toString();
  else if (typeof amount === 'string' && /^\d+$/.test(amount)) units = amount;
  if (units === null) return null;
  if (typeof divisibility !== 'number' || !Number.isInteger(divisibility)
    || divisibility < 0 || divisibility > MAX_RUNE_DIVISIBILITY) return null;
  return { amount: units, divisibility, symbol: visibleSymbol(symbol) };
}

/**
 * Every readable balance of ord's `runes` map, keyed by the spaced rune name.
 * An entry that cannot be read is left out, so its line says the amount is
 * unknown rather than showing a wrong one.
 */
export function readRuneBalances(runes: { [runeName: string]: unknown } | null | undefined): Record<string, RuneBalance> | null {
  if (runes == null) return null;
  const out: Record<string, RuneBalance> = {};
  for (const [name, value] of Object.entries(runes)) {
    const balance = readRuneBalance(value);
    if (balance) out[name] = balance;
  }
  return out;
}

/**
 * Render a rune balance complete with its symbol, exactly as ord's `Pile`
 * display does: the figure, a NON-BREAKING space, then the symbol, or `¤`
 * when the rune has none or one that is not a single visible character.
 *
 * This is ord's whole rendering. `Pile`'s `Display` writes the symbol
 * unconditionally in the same function, so ord never shows the figure on its
 * own; {@link formatRuneAmount} is the unusual case and this is the normal
 * one. Prefer this wherever a row sits next to an explorer that renders the
 * same balance.
 *
 * The separator being invisible is the reason it lives here: a caller typing
 * an ordinary space looks identical in review and behaves differently at a
 * line break.
 */
export function formatRunePile(pile: RunePile): string {
  return `${formatRuneAmount(pile.amount, pile.divisibility)}${RUNE_SYMBOL_SEPARATOR}${visibleSymbol(pile.symbol) ?? RUNE_SYMBOL_FALLBACK}`;
}
