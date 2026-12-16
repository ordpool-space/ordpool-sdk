import { buildAskMessage, AskMessageFields } from './build-ask-message.js';
import { verifyBip322Signature } from '../wallet/verify-bip322-signature.js';

/**
 * Result of `verifyAskSignature`. On success, `ok: true` — the
 * BIP-322 signature is valid for the given ordinals address AND the
 * message it commits to matches the ask fields byte-for-byte.
 * On failure, `ok: false` with a `reason` code the caller (backend
 * insert path, frontend re-verifier) can log / show.
 */
export type VerifyAskSignatureResult =
  | { ok: true }
  | { ok: false; reason: VerifyAskRejectionReason; detail?: string };

export type VerifyAskRejectionReason =
  | 'malformed-signature'         // base64 / structure decode failed
  | 'unsupported-address-type'    // BIP-322 verify supports P2TR only in v1
  | 'invalid-address'             // ordinalsAddress doesn't decode as a Bitcoin address
  | 'signature-does-not-verify';  // schnorr.verify returned false

/**
 * Verify a BIP-322 "simple" signature over the canonical ask
 * message, for a P2TR ordinals address.
 *
 * The BIP-322 primitive itself lives in
 * `../wallet/verify-bip322-signature.ts`; this function is the
 * ask-shaped wrapper that (a) rebuilds the canonical message
 * from the ask fields and (b) reuses the shared primitive.
 * The ask-shape validation (cats-bundle sanity, headline
 * membership, MAX_ASK_SATS) lives in `buildAskMessage` — a
 * caller who hands us structurally-broken fields cannot have a
 * signature that verifies against a canonical rebuild, so we
 * collapse a build-time throw into the same `signature-does-not-
 * verify` reason the caller already handles.
 */
export function verifyAskSignature(args: {
  fields: AskMessageFields;
  signatureBase64: string;
}): VerifyAskSignatureResult {
  const { fields, signatureBase64 } = args;

  let message: string;
  try {
    message = buildAskMessage(fields);
  } catch {
    return { ok: false, reason: 'signature-does-not-verify' };
  }

  const result = verifyBip322Signature({
    address: fields.ordinalsAddress,
    message,
    signatureBase64,
  });

  // The two Result types have identical shapes and reason enums;
  // the cast is a no-op re-branding for consumers that expect the
  // ask-specific type name.
  return result as VerifyAskSignatureResult;
}
