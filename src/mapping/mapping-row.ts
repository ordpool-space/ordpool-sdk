/**
 * One row of a binding source-to-code mapping (`docs/<area>-mapping.md`).
 *
 * The doc and the code table carry the same rows: `mapping-docs.spec.ts`
 * fails CI when an id, a status or a test reference differs between the two,
 * and when a referenced test does not exist.
 */
export type MappingStatus =
  /** Our code does what the source does. */
  | 'match'
  /** Our code differs on purpose; the reason is in `note`. */
  | 'deliberate'
  /** Our code differs and nobody has decided it yet; `note` names the open point. */
  | 'open';

export interface MappingTestRef {
  /** Spec path from the repo root, e.g. `src/cat21-script/address-format.spec.ts`. */
  file: string;
  /** Text the test's `it(...)` / `it.each(...)` title contains, verbatim. */
  title: string;
}

export interface MappingRow {
  /** Row id from the mapping doc, e.g. `DUST-05`. */
  id: string;
  /** What the foreign source says, with file:line. */
  source: string;
  /** Our code, file:line. */
  code: string;
  /** The variants (address types, wallets, networks, ...) the row covers. */
  variants: string;
  status: MappingStatus;
  /** For `deliberate` and `open`: why, and the deviation id (A-01, D-11, ...) when there is one. */
  note?: string;
  /** The tests that push this row through the production code. Empty only for `open` rows. */
  tests: MappingTestRef[];
}
