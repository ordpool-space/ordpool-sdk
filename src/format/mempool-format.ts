/**
 * Number and identifier formatting, matching what mempool already does.
 *
 * ordpool.space is a mempool fork: its pages mix upstream components with
 * ours, so a format we invent here would read as an inconsistency inside a
 * single page and would fight every upstream merge. These functions encode
 * UPSTREAM's conventions rather than a house style, and the three non-fork
 * consumers adopt them to match.
 *
 * Where upstream is itself inconsistent, that is documented per function
 * rather than quietly resolved.
 *
 * Every number grouping and every space between a number and its unit is
 * U+00A0 ({@link NBSP}) rather than upstream's ordinary space. It looks the
 * same and keeps a number on one line; the grouping positions are upstream's.
 */

/**
 * U+00A0, NO-BREAK SPACE. It joins a number to its unit or word in a display
 * string, so a line never breaks inside a number or between a number and its
 * word ("block" / "6" on a phone reads as a verb). A name or an identifier
 * (a shortened inscription id, a rune name) is not a number: it sits on an
 * ordinary space, so a narrow card can break before it.
 */
export const NBSP = '\u00a0';

/** A whole number in groups of three, given as its digits. The space is {@link NBSP}, so the number never wraps between its groups. */
const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);

/** The gap between the four-character blocks of an address: an ordinary space, so a long address can wrap. */
const ADDRESS_GAP = ' ';

/**
 * A BTC amount with its unit: eight decimals, a point, and no gaps in the
 * fraction, as mempool's `app-amount` writes it. The whole part is grouped in
 * threes like {@link formatSats}, and the unit sits on a no-break space.
 *
 *   0.00299046  ->  "0.00299046 BTC"
 *   1234.5      ->  "1 234.50000000 BTC" (both spaces U+00A0)
 *
 * @throws When `btc` is not a finite number, rather than showing "NaN" as an amount.
 */
export function formatBitcoinAmount(btc: number | string): string {
  const amount = typeof btc === 'string' ? parseFloat(btc || '0') : btc;
  if (!Number.isFinite(amount)) throw new RangeError(`formatBitcoinAmount: not an amount: ${btc}`);
  const [whole, fraction] = amount.toFixed(8).split('.');
  return `${grouped(whole)}.${fraction}${NBSP}BTC`;
}

/**
 * Whether a value is an amount of sats: a whole number from 0 to
 * `Number.MAX_SAFE_INTEGER`, or a bigint from 0. False for `NaN`, `Infinity`,
 * fractions, negative numbers, texts, `null` and `undefined`. For a value from
 * outside (a server's answer, an agent's request) before it is shown or used.
 */
export function isSatAmount(value: unknown): value is number | bigint {
  return typeof value === 'bigint' ? value >= 0n : Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Refuses what is no whole number of sats. A negative one passes: a difference between two amounts can be shown. */
function assertWholeSats(by: string, sats: number | bigint): void {
  if (typeof sats !== 'bigint' && !Number.isSafeInteger(sats)) throw new RangeError(`${by}: not a whole number: ${sats}`);
}

/**
 * A whole number of sats, grouped in threes with a space.
 *
 *   1234567  ->  "1 234 567"
 *
 * mempool renders sat counts through Angular's `number` pipe, which uses the
 * ACTIVE LOCALE. On a German locale that yields "21.000", which an English reader takes for
 * twenty-one: a spending prompt wrong by three orders of magnitude. A space
 * cannot be read as a decimal point in any locale.
 *
 * An amount of money for a person is written with {@link formatSatAmount},
 * which adds the unit and takes bitcoin for a larger one, so the same amount
 * reads the same on every site.
 *
 * @throws When `sats` is not a whole number (`NaN`, a fraction, a text), rather
 *         than showing it as an amount. `isSatAmount` tells before.
 */
export function formatSats(sats: number | bigint): string {
  assertWholeSats('formatSats', sats);
  const negative = sats < 0;
  return (negative ? '-' : '') + grouped((negative ? -sats : sats).toString());
}

/**
 * How many of something there are ("63 786" cats, "400 000" weight units), or
 * a position: grouped exactly as {@link formatSats}. A number that names a
 * thing (a block height, a sat number, a cat number) is written without groups.
 */
export function formatCount(count: number | bigint): string {
  return formatSats(count);
}

/** From this many sats on (0.01 BTC) a person reads an amount in bitcoin, below it in sats: neither 468 402 609 sats nor 0.00000990 BTC is easy to picture. */
export const SHOWN_IN_BITCOIN_FROM_SATS = 1_000_000;

const SATS_PER_BITCOIN = 100_000_000n;

/** An amount as a person reads it, for a page that sets the unit apart from a large number. */
export interface SatAmountParts {
  /** "21 000" or "4.68402609", every space U+00A0. */
  amount: string;
  unit: 'sats' | 'BTC';
}

/**
 * An amount given in sats, as every family surface writes it for a person.
 * Its size alone decides the unit, never its kind or the page:
 *
 *   formatSatAmount(21000)       ->  "21 000 sats"
 *   formatSatAmount(999999)      ->  "999 999 sats"
 *   formatSatAmount(1000000)     ->  "0.01000000 BTC"
 *   formatSatAmount(468402609)   ->  "4.68402609 BTC"
 *
 * Every space is U+00A0, so an amount never wraps. In bitcoin it has eight
 * decimals and is written digit by digit from the whole number of sats, so it
 * is never rounded, also past 2^53. A difference is shown with its sign and
 * takes the unit of its size without it. The unit "sats" stands behind 1 as
 * well, as mempool writes it. What has to stay in sats is written with
 * {@link formatInSats}.
 *
 * @throws When `sats` is not a whole number.
 */
export function formatSatAmount(sats: number | bigint): string {
  const { amount, unit } = satAmountParts(sats);
  return `${amount}${NBSP}${unit}`;
}

/**
 * The number and the unit of {@link formatSatAmount}, for a page that shows
 * them in different sizes. Put {@link NBSP} between them.
 *
 *   satAmountParts(21000)      ->  { amount: "21 000", unit: "sats" }
 *   satAmountParts(468402609)  ->  { amount: "4.68402609", unit: "BTC" }
 *
 * @throws When `sats` is not a whole number.
 */
export function satAmountParts(sats: number | bigint): SatAmountParts {
  assertWholeSats('satAmountParts', sats);
  const value = BigInt(sats);
  const size = value < 0n ? -value : value;
  if (size < SHOWN_IN_BITCOIN_FROM_SATS) return { amount: formatSats(sats), unit: 'sats' };
  const whole = grouped((size / SATS_PER_BITCOIN).toString());
  const fraction = (size % SATS_PER_BITCOIN).toString().padStart(8, '0');
  return { amount: `${value < 0n ? '-' : ''}${whole}.${fraction}`, unit: 'BTC' };
}

/**
 * An amount in sats whatever its size, for the places where the unit is fixed:
 * a limit beside a field in sats, a technical threshold, how many places a
 * coin has for a sat, an answer to an agent.
 *
 *   formatInSats(1000000)  ->  "1 000 000 sats" (every space U+00A0)
 *
 * @throws When `sats` is not a whole number.
 */
export function formatInSats(sats: number | bigint): string {
  assertWholeSats('formatInSats', sats);
  return `${formatSats(sats)}${NBSP}sats`;
}

const twoDigits = (n: number): string => String(n).padStart(2, '0');

/**
 * A day as every family page shows it, in the visitor's time zone and never in
 * their locale's order: `2026-11-04`.
 *
 * @throws When `date` is not a valid date, rather than showing "NaN".
 */
export function formatDate(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new RangeError('formatDate: not a valid date');
  return `${String(date.getFullYear()).padStart(4, '0')}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** A moment as a page shows it: `text`, and the full date and time for its `title`. */
export interface ShownDateTime {
  text: string;
  title: string;
}

/**
 * A moment in 24 hours, in the visitor's time zone: `today 14:32` on the
 * calendar day of `now`, `2026-11-04 14:32` on every other day. `title` always
 * has the date. The spaces are no-break spaces.
 *
 * `text` holds for the day of `now` only: a page that stays open past midnight
 * calls this again with the new `now`, or it goes on saying "today" about
 * yesterday.
 *
 * @throws When either is not a valid date.
 */
export function formatDateTime(date: Date, now: Date): ShownDateTime {
  const day = formatDate(date);
  const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  const title = `${day}${NBSP}${time}`;
  return { text: day === formatDate(now) ? `today${NBSP}${time}` : title, title };
}

/**
 * A sat amount with an optional CURRENT-USD equivalent appended: the readout
 * the ordpool family shows wherever a sat value is a real amount someone is
 * deciding on (a mint cost, an ask, a bid). The sat count is the stable
 * anchor; the USD figure floats with the live BTC price, exactly as
 * mempool/ordpool present fiat. The fiat half carries no "~": the sats are
 * exact and the fiat is that exact amount at the live rate.
 *
 *   formatSatsWithUsd(3000, 65000)  ->  "3 000 sats ($1.95)"
 *   formatSatsWithUsd(0, 65000)     ->  "0 sats ($0.00)"
 *   formatSatsWithUsd(10, 65000)    ->  "10 sats (<$0.01)"
 *   formatSatsWithUsd(3000, null)   ->  "3 000 sats"
 *   formatSatsWithUsd(5000000, 65000)  ->  "0.05000000 BTC ($3,250.00)"
 *
 * `usdPerBtc == null` (no live price: regtest, a failed fetch, or the
 * backend's cold-start sentinel) drops the USD suffix entirely rather than
 * show a stale or zero dollar figure. The amount alone is always honest,
 * so the caller passes `null` and the number stands on its own.
 *
 * The amount and its unit come from {@link formatSatAmount}, so it matches
 * every other readout in the family. Zero renders as a real `$0.00`; only `0 < value <
 * 0.01` becomes `<$0.01`, the "less than a cent" bucket that would otherwise
 * round to `$0.00` and mislead.
 */
export interface FiatDisplayOptions {
  /**
   * ISO 4217 code, as the backend's `/api/v1/prices` keys them: USD, EUR, GBP,
   * CAD, CHF, AUD, JPY at the time of writing. Not restricted to that list on
   * purpose. The endpoint decides what it serves, and a copy of its keys here
   * would be a second source of truth that goes stale.
   */
  currency: string;
  /** Formatting locale. Defaults to `en-US`, matching the family's other readouts. */
  locale?: string;
}

/**
 * A sat amount with a CURRENT fiat equivalent appended, in whichever currency
 * the caller asks for.
 *
 *   formatSatsWithFiat(3000, 65000, { currency: 'USD' })  ->  "3 000 sats ($1.95)"
 *   formatSatsWithFiat(3000, 60000, { currency: 'EUR' })  ->  "3 000 sats (€1.80)"
 *   formatSatsWithFiat(3000, 11962841, { currency: 'JPY' }) -> "3 000 sats (¥359)"
 *   formatSatsWithFiat(3000, null,  { currency: 'EUR' })  ->  "3 000 sats"
 *   formatSatsWithFiat(1000000, 65000, { currency: 'USD' }) -> "0.01000000 BTC ($650.00)"
 *
 * The currency decides its own symbol, grouping and number of decimal places,
 * via `Intl.NumberFormat`, rather than any of those being assumed. That is not
 * cosmetic: JPY has NO minor unit, so a fixed two decimals renders a yen
 * figure that is wrong by two orders of magnitude and a "less than" bucket
 * that talks about hundredths of a yen. The threshold below which a value is
 * shown as "less than" is likewise the currency's own smallest representable
 * unit, `<$0.01` for dollars and `<¥1` for yen.
 *
 * `ratePerBtc == null` (no live price: regtest, a failed fetch, or the
 * backend's cold-start sentinel) drops the suffix entirely rather than show a
 * stale or zero figure, exactly as {@link formatSatsWithUsd} does.
 *
 * @throws When `currency` is not a code `Intl` recognises, rather than
 *         silently rendering the code as though it were a symbol.
 */
export function formatSatsWithFiat(
  sats: number | bigint,
  ratePerBtc: number | null,
  options: FiatDisplayOptions,
): string {
  const satStr = formatSatAmount(sats);
  const fiat = formatFiatAmount(sats, ratePerBtc, options);
  return fiat === null ? satStr : `${satStr} (${fiat})`;
}

/**
 * The fiat half alone, for a column or a cost line that places it itself:
 *
 *   formatFiatAmount(5800, 65000, { currency: 'USD' })  ->  "$3.77"
 *   formatFiatAmount(10, 65000, { currency: 'USD' })    ->  "<$0.01"
 *   formatFiatAmount(0, 65000, { currency: 'USD' })     ->  "$0.00"
 *   formatFiatAmount(5800, null, { currency: 'USD' })   ->  null
 *
 * Null without a rate, so the caller drops the fiat rather than show a stale
 * or zero figure. A rate that is 0, negative, `NaN` or infinite is no rate. Zero is a real zero; only a positive value below the
 * currency's smallest unit becomes "less than" it, because it would otherwise
 * round to a zero that reads as free. Where a currency puts a space between
 * code and amount ("CHF 3.77"), `Intl` writes it as U+00A0, so the two stay
 * together; the spec pins that.
 *
 * @throws When `currency` is not a code `Intl` recognises, rather than
 *         silently rendering the code as though it were a symbol.
 */
export function formatFiatAmount(
  sats: number | bigint,
  ratePerBtc: number | null,
  options: FiatDisplayOptions,
): string | null {
  assertWholeSats('formatFiatAmount', sats);
  if (ratePerBtc == null || !Number.isFinite(ratePerBtc) || ratePerBtc <= 0) return null;

  const locale = options.locale ?? 'en-US';
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(locale, { style: 'currency', currency: options.currency });
  } catch {
    throw new Error(`formatSatsWithFiat: ${JSON.stringify(options.currency)} is not a currency code Intl recognises`);
  }

  const value = (Number(sats) / 1e8) * ratePerBtc;
  // The currency's own smallest representable unit: 0.01 for dollars and
  // euros, 1 for yen.
  const smallestUnit = 10 ** -(format.resolvedOptions().minimumFractionDigits ?? 2);

  return value > 0 && value < smallestUnit
    ? `<${format.format(smallestUnit)}`
    : format.format(value);
}

export function formatSatsWithUsd(sats: number | bigint, usdPerBtc: number | null): string {
  return formatSatsWithFiat(sats, usdPerBtc, { currency: 'USD' });
}

/**
 * Group an address into four-character blocks so a reader can compare it
 * chunk by chunk instead of character by character.
 *
 *   "bc1putuz..." -> "bc1p utuz ..."
 *
 * The counterpart to `shortenIdentifier`: this is what a full address gets when
 * it IS the thing being verified. Grouping is display only; strip the spaces
 * before the value reaches a signer.
 *
 * **Prefer {@link addressVerificationChunks} whenever the reader might also
 * COPY the address**, which is any address they are asked to send to. This
 * function puts real space characters in the text, so a reader who drags a
 * selection across it instead of pressing the copy button gets an address
 * their wallet will reject.
 */
export function groupAddressForVerification(address: string): string {
  return (address.match(/.{1,4}/g) ?? []).join(ADDRESS_GAP);
}

/**
 * The same four-character grouping, as chunks to render in their own
 * elements with the gaps drawn in CSS.
 *
 *   ["bc1p", "utuz", ...]  ->  <span>bc1p</span><span>utuz</span>...
 *
 * Use this for an address the reader is asked to SEND to, where they will
 * verify it AND copy it. Because no space character exists in the DOM, a
 * dragged selection yields the raw address, so manual copy and the copy
 * button agree.
 *
 * Two constraints, both load-bearing and both invisible in the markup:
 *
 * - **Space the chunks with `margin`, never `word-spacing`.** There are no
 *   space characters left for `word-spacing` to widen, so it does nothing.
 *   And never put a space back in.
 * - **Keep the chunks `display: inline`.** The browser's copy serialiser
 *   inserts line breaks by LAYOUT, not by text nodes, so chunks laid out as
 *   flex or grid items can reach the clipboard newline-separated even though
 *   the DOM holds no whitespace at all.
 *
 * That second one also decides how to verify this: select and copy in a real
 * browser and compare. `textContent` reports the raw address either way, so
 * it cannot see the defect.
 *
 * Grouping a send-address is worth this much care because the reader's task
 * is genuinely both: they compare it against what their own wallet shows,
 * and then they paste it somewhere. Serving only the second is how the
 * unreadable-run-of-62-characters problem came back.
 */
export function addressVerificationChunks(address: string): string[] {
  return address.match(/.{1,4}/g) ?? [];
}

/**
 * The same sentence with every space next to a digit made {@link NBSP}, so a
 * number stays on one line with its neighbouring word ("400 000 weight units",
 * "Inscription 2 has"). A line may break between a rune's name and its amount:
 * a name can fill a line by itself, and glued to it the amount would be cut in
 * the middle. Applied to every user message the SDK writes.
 */
export function keepNumbersOnOneLine(text: string): string {
  return text.replace(/(?<=\d) |(?<!Rune [A-Z•]+) (?=\d)/g, NBSP);
}
