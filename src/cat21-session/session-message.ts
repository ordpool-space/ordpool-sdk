import { Address } from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';

/**
 * Session-token capability layer for cat21 orderbook operations.
 *
 * The idea: instead of prompting the user for a BIP-322 signature
 * on every capability action (create or delete an ask or a bid),
 * prompt ONCE per session for the text of `buildCat21SessionMessage`.
 * Wallets show it as it is, so it says what the signature allows,
 * where and until when.
 *
 * The client caches the signed message + signature in localStorage,
 * keyed by the ordinals address. Every subsequent capability request
 * attaches three headers (address, valid-until, signature); the
 * backend rebuilds the text, reads it back with
 * `readCat21SessionMessage`, verifies via BIP-322 and honours the request iff the timestamp is
 * still in the future AND the header address matches the target of
 * the action.
 *
 * Threat model: a session token is a bearer capability for the
 * validity window. It is intentionally SEPARATE from per-artifact
 * signatures (per-ask BIP-322, per-bid PSBT SIGHASH_ALL), which
 * remain the tamper-proof orderbook record. The session token is
 * ONLY used for actions whose intent doesn't need to survive
 * independently as a public artifact — namely deletes and future
 * "show me my stuff" reads.
 *
 * See workspace CLAUDE.md for the philosophical rationale: the
 * orderbook layer is convenience; the real security is PSBT +
 * Bitcoin as the ledger. A leaked session token can grief the
 * orderbook (spurious delete, spurious future-my-cats read) but
 * cannot cost anyone Bitcoin.
 */

/**
 * How long a client signs a session for. One hour below 24 hours, so a clock
 * that runs up to an hour fast still stays under
 * `CAT21_SESSION_MAX_VALIDITY_MS` at the backend.
 */
export const CAT21_SESSION_VALIDITY_MS = 23 * 60 * 60 * 1_000; // 23 hours

/**
 * The furthest a session may reach ahead: 24 hours, plus 5 minutes for clocks
 * that disagree. A session cannot be ended early, so it holds no longer than
 * needed.
 */
export const CAT21_SESSION_MAX_VALIDITY_MS = (24 * 60 + 5) * 60 * 1_000; // 24 hours 5 minutes

/** The two values a session text carries. */
export interface Cat21SessionFields {
  /** The ordinals address the session is for. */
  address: string;
  /** Its end, as `Date.prototype.toISOString` writes it. */
  validUntilIso: string;
}

/** Why a session's end is not accepted. */
export type Cat21SessionValidityReason = 'malformed-timestamp' | 'session-expired' | 'session-too-far-in-future';

/** What a session text says, or why it is none. */
export type ReadCat21SessionResult =
  | ({ ok: true } & Cat21SessionFields)
  | { ok: false; reason: 'not-a-session-message' | 'malformed-address' | Cat21SessionValidityReason };

/**
 * Build the text the user signs to open a session for `address` until
 * `validUntilIso`: one line, ASCII only. The same inputs always give the same
 * bytes, so the backend rebuilds it from the headers.
 */
export function buildCat21SessionMessage(args: Cat21SessionFields): string {
  return `Sign in to the CAT-21 orderbook at cat21.space with ${args.address} until ${args.validUntilIso}. `
    + 'Until then this site can create, change and withdraw asks and bids for this address. '
    + 'Only sign this on cat21.space.';
}

/**
 * The session text of clients that do not send `buildCat21SessionMessage`'s
 * yet. A backend that accepts both tries this one second.
 */
export function buildCat21SessionMessageV1(args: Cat21SessionFields): string {
  return `Cat21 session: I control ${args.address}, valid until ${args.validUntilIso}`;
}

/**
 * Read a session text. It counts only when it is, character for character,
 * what `buildCat21SessionMessage` writes for its address and its end, the
 * address is spelled the one way its encoding writes it, and the end lies
 * ahead of `nowMs` by at most `CAT21_SESSION_MAX_VALIDITY_MS`.
 *
 * Whoever signs a session text and whoever accepts one ask this function, so
 * both mean the same text.
 */
export function readCat21SessionMessage(message: string, nowMs: number): ReadCat21SessionResult {
  return readSessionText(/ with (\S+) until (\S+)\. Until then /, buildCat21SessionMessage, message, nowMs);
}

/** `readCat21SessionMessage` for the text of `buildCat21SessionMessageV1`. */
export function readCat21SessionMessageV1(message: string, nowMs: number): ReadCat21SessionResult {
  return readSessionText(/^Cat21 session: I control (\S+), valid until (\S+)$/, buildCat21SessionMessageV1, message, nowMs);
}

/** `fields` only finds the two values; the comparison with the rebuilt text decides. */
function readSessionText(
  fields: RegExp,
  build: (args: Cat21SessionFields) => string,
  message: string,
  nowMs: number,
): ReadCat21SessionResult {
  const found = fields.exec(message);
  if (!found) return { ok: false, reason: 'not-a-session-message' };
  const [, address, validUntilIso] = found;
  if (build({ address, validUntilIso }) !== message) return { ok: false, reason: 'not-a-session-message' };
  if (!isCanonicalAddress(address)) return { ok: false, reason: 'malformed-address' };
  const reason = checkSessionValidity(validUntilIso, nowMs);
  return reason === null ? { ok: true, address, validUntilIso } : { ok: false, reason };
}

/**
 * True for an address of any network that decodes and encodes back to itself.
 * Bech32 also decodes in upper case, which is a second spelling of the same
 * address; base58 is case-sensitive, so lowercasing is no substitute.
 */
function isCanonicalAddress(address: string): boolean {
  return [Network.Mainnet, Network.Testnet4, Network.Regtest].some((network) => {
    const coder = Address(toScureNetwork(network));
    try {
      return coder.encode(coder.decode(address)) === address;
    } catch {
      // Not an address of this network.
      return false;
    }
  });
}

/**
 * Check a session's end: spelled as `Date.prototype.toISOString` writes it,
 * after `nowMs` and at most `CAT21_SESSION_MAX_VALIDITY_MS` ahead. Returns null
 * on ok, or the reason. A client also asks it whether a cached session still
 * holds.
 */
export function checkSessionValidity(validUntilIso: string, nowMs: number): null | Cat21SessionValidityReason {
  const t = Date.parse(validUntilIso);
  if (Number.isNaN(t) || new Date(t).toISOString() !== validUntilIso) return 'malformed-timestamp';
  if (t <= nowMs) return 'session-expired';
  if (t - nowMs > CAT21_SESSION_MAX_VALIDITY_MS) return 'session-too-far-in-future';
  return null;
}
