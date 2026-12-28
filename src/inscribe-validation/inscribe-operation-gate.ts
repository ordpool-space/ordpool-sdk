/**
 * Inscribe operation validation gate. Parallel to
 * `validateCat21Operation` from `cat21-validation/`, separate by
 * design (different protocol, different consumer set). See the
 * types file for the full rationale.
 */

import * as btc from '@scure/btc-signer';

import { addressesEquivalent, allowlistContainsAddress } from '../cat21-script/address-format.js';
import { INSCRIPTION_CONTENT_ENCODINGS, type InscriptionContentEncoding } from '../inscribe/inscribe-compression.helper.js';
import { INSCRIBE_POSTAGE_SATS } from '../inscribe/inscription-commit.helper.js';
import { encodeParentInscriptionId } from '../inscribe/inscription-envelope.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE } from '../cat21-fee/min-relay-fee.js';
import { Network, toScureNetwork } from '../network.js';

import {
  InscribeGateRejectReason,
  InscribeGateResources,
  InscribeBatchEntry,
  InscribeBatchGateResources,
  InscribeBatchIntent,
  InscribeIntent,
  InscribeOperation,
  InscribeOperationGateConfig,
  InscribeOperationGateResult,
} from './inscribe-operation-gate.types.js';

/* ──────────────────────────  Public entry  ────────────────────────── */

export function validateInscribeOperation(args: {
  config: InscribeOperationGateConfig;
  operation: InscribeOperation;
}): InscribeOperationGateResult {
  const { config, operation } = args;

  if (!isObject(operation) || typeof operation.kind !== 'string') {
    return reject('intent-not-an-object');
  }
  if (!isObject(operation.intent)) {
    return reject('intent-not-an-object');
  }

  // An agent never confirms what an inscribe moves off a coin or onto the
  // sat of an asset (`AssetConsent`): that is a person ticking a box on a
  // page. An intent carrying confirmations is refused whole, as for the cat
  // operations; what stays the wallet's own reaches the agent as facts
  // (`InscribeSimulation.landingInfo`), never as a box to tick.
  if ('assetConsents' in operation.intent) {
    return reject('asset-consent-not-allowed', operation.kind);
  }
  // Which addresses are the wallet's own comes from the wallet connection,
  // never from an intent: an address named there would make a foreign
  // destination "home" and suppress its confirmation.
  // The one the amount of an impossible inscribe goes back to is one of them.
  if ('ownAddresses' in operation.intent || 'ordinalsAddress' in operation.intent) {
    return reject('own-addresses-not-allowed', operation.kind);
  }

  switch (operation.kind) {
    case 'inscribe':
      return validateInscribe(operation.intent, config);
    case 'inscribe_batch':
      return validateInscribeBatch(operation.intent, config);
    default: {
      const _exhaust: never = operation;
      return reject('unsupported-operation-kind', safeStringify((_exhaust as { kind?: unknown }).kind));
    }
  }
}

/* ──────────────────────────  Per-operation  ────────────────────────── */

function validateInscribe(
  intent: InscribeIntent,
  config: InscribeOperationGateConfig,
): InscribeOperationGateResult {
  // Recipient.
  const recipient = validateRecipient(intent.recipient, config);
  if (recipient.ok === false) return recipient.result;

  // Fee rate.
  const fee = validateFeeRate(intent.feeRate, config);
  if (fee.ok === false) return fee.result;

  // Content body, type and encoding.
  const content = validateContent(intent, config, '');
  if (content.ok === false) return content.result;

  // Tip — optional, validated when present.
  const tip = validateTip(intent.tip, config);
  if (tip.ok === false) return tip.result;

  // Note — optional, validated when present.
  let noteBytes: Uint8Array | undefined;
  if (intent.note !== undefined) {
    if (typeof intent.note !== 'string') {
      return reject('note-not-a-string', safeStringify(typeof intent.note));
    }
    const encoded = new TextEncoder().encode(intent.note);
    const noteCap = config.maxNoteBytes ?? DEFAULT_MAX_NOTE_BYTES;
    if (encoded.length > noteCap) {
      return reject('note-too-large', `note=${encoded.length} cap=${noteCap}`);
    }
    noteBytes = encoded;
  }


  return success({
    kind: 'inscribe',
    recipientScript: recipient.script,
    contentBytes: content.resource.contentBytes,
    contentType: content.resource.contentType,
    tip: tip.resource,
    noteBytes,
    contentEncoding: content.resource.contentEncoding,
  });
}

/**
 * A batch: one commit and one reveal carrying every inscription. Each entry
 * passes the same content checks as a single inscription, and all bodies
 * together stay within `maxBatchContentBytes`, because they share one reveal.
 */
function validateInscribeBatch(
  intent: InscribeBatchIntent,
  config: InscribeOperationGateConfig,
): InscribeOperationGateResult {
  const recipient = validateRecipient(intent.recipient, config);
  if (recipient.ok === false) return recipient.result;

  const fee = validateFeeRate(intent.feeRate, config);
  if (fee.ok === false) return fee.result;

  if (!Array.isArray(intent.inscriptions)) {
    return reject('batch-not-an-array', safeStringify(typeof intent.inscriptions));
  }
  if (intent.inscriptions.length === 0) {
    return reject('batch-empty');
  }
  const inscriptions: Array<ContentResource & { recipientScript: Uint8Array }> = [];
  for (const [i, raw] of intent.inscriptions.entries()) {
    if (!isObject(raw)) return reject('intent-not-an-object', `inscriptions[${i}]`);
    const entry = raw as unknown as InscribeBatchEntry;
    const at = `inscriptions[${i}]: `;
    const content = validateContent(entry, config, at);
    if (content.ok === false) return content.result;
    // An entry without its own recipient goes to the intent's; one with its
    // own gets the same checks, and a refusal names the entry.
    let recipientScript = recipient.script;
    if (entry.recipient !== undefined) {
      const own = validateRecipient(entry.recipient, config);
      if (own.ok === false) return withDetailPrefix(own.result, at);
      recipientScript = own.script;
    }
    inscriptions.push({ ...content.resource, recipientScript });
  }
  const totalContentBytes = inscriptions.reduce((sum, e) => sum + e.contentBytes.length, 0);
  const batchCap = config.maxBatchContentBytes ?? DEFAULT_MAX_BATCH_CONTENT_BYTES;
  if (totalContentBytes > batchCap) {
    return reject('batch-content-too-large', `total=${totalContentBytes} cap=${batchCap}`);
  }

  const tip = validateTip(intent.tip, config);
  if (tip.ok === false) return tip.result;

  return success({
    kind: 'inscribe_batch',
    recipientScript: recipient.script,
    inscriptions,
    totalContentBytes,
    tip: tip.resource,
  });
}

/** A refusal whose detail is prefixed with the batch entry it is about. */
function withDetailPrefix(result: InscribeOperationGateResult, at: string): InscribeOperationGateResult {
  return result.ok ? result : { ...result, detail: `${at}${result.detail ?? ''}` };
}

/** The recipient: a well-formed address on the network, on the allowlist when one is set, not a self-send. */
function validateRecipient(
  address: unknown,
  config: InscribeOperationGateConfig,
): HelperResult<{ script: Uint8Array }> {
  const recipient = validateAddress(address, config);
  if (recipient.ok === false) return recipient;
  const value = address as string;
  const targetNet = toScureNetwork(config.network);
  if (config.allowedRecipients && config.allowedRecipients.length > 0) {
    if (!allowlistContainsAddress(value, config.allowedRecipients, targetNet)) {
      return { ok: false, result: reject('recipient-not-allowed', value) };
    }
  }
  if (config.ownPaymentAddress && addressesEquivalent(value, config.ownPaymentAddress, targetNet)) {
    return { ok: false, result: reject('self-send', value) };
  }
  return recipient;
}

/** The validated content of one inscription. */
interface ContentResource {
  contentBytes: Uint8Array;
  contentType: string | undefined;
  contentEncoding: InscriptionContentEncoding | undefined;
}

/**
 * Body bytes, size cap, content type and encoding of one inscription.
 * `at` prefixes the rejection detail (`inscriptions[2]: `) so a batch names
 * the entry that failed; empty for a single inscription.
 */
function validateContent(
  entry: { body: unknown; contentType?: unknown; contentEncoding?: unknown },
  config: InscribeOperationGateConfig,
  at: string,
): HelperResult<{ resource: ContentResource }> {
  // Content body.
  if (!ArrayBuffer.isView(entry.body) || entry.body.constructor.name !== 'Uint8Array') {
    return { ok: false, result: reject('content-not-bytes', `${at}${safeStringify(typeof entry.body)}`) };
  }
  const body = entry.body as Uint8Array;
  const cap = config.maxContentBytes ?? DEFAULT_MAX_CONTENT_BYTES;
  if (body.length > cap) {
    return { ok: false, result: reject('content-too-large', `${at}body=${body.length} cap=${cap}`) };
  }

  // Content type — optional, validated when present.
  let normalisedContentType: string | undefined;
  if (entry.contentType !== undefined) {
    if (typeof entry.contentType !== 'string') {
      return { ok: false, result: reject('content-type-not-string', `${at}${safeStringify(typeof entry.contentType)}`) };
    }
    normalisedContentType = entry.contentType.toLowerCase().trim();
    // Defensive blocklist runs FIRST. A misconfigured allowlist that
    // accidentally permits `application/javascript` (a JS XSS vector
    // inside inscribed HTML) still loses to the blocklist.
    if (config.blockedContentTypes && config.blockedContentTypes.length > 0) {
      if (config.blockedContentTypes.some(s => s.toLowerCase().trim() === normalisedContentType)) {
        return { ok: false, result: reject('content-type-blocked', `${at}${entry.contentType}`) };
      }
    }
    if (config.allowedContentTypes && config.allowedContentTypes.length > 0) {
      if (!config.allowedContentTypes.some(s => s.toLowerCase().trim() === normalisedContentType)) {
        return { ok: false, result: reject('content-type-not-allowed', `${at}${entry.contentType}`) };
      }
    }
  }

  // Content encoding — 'gzip' or 'br'. This is the untrusted-input
  // boundary (agent mode), so validate against the runtime allowlist
  // even though the typed surface narrows it.
  let contentEncoding: InscriptionContentEncoding | undefined;
  if (entry.contentEncoding !== undefined) {
    const encoding = entry.contentEncoding as InscriptionContentEncoding;
    if (!INSCRIPTION_CONTENT_ENCODINGS.includes(encoding)) {
      return { ok: false, result: reject('content-encoding-invalid', `${at}${safeStringify(entry.contentEncoding)}`) };
    }
    contentEncoding = encoding;
  }

  return {
    ok: true,
    resource: { contentBytes: body, contentType: normalisedContentType, contentEncoding },
  };
}

/**
 * Validate the optional reveal-tx tip output.
 *
 * A tip is either absent (`undefined`, no resource) OR fully valid, no partial passes. `value=0`
 * is allowed as a no-op (matches the reveal builder's zero-skip
 * sentinel); the resource is only produced when `value > 0`.
 */
function validateTip(
  tip: unknown,
  config: InscribeOperationGateConfig,
): HelperResult<{ resource: { address: string; tipScript: Uint8Array; tipValueSats: number } | undefined }> {
  if (tip === undefined) return { ok: true, resource: undefined };
  if (!isObject(tip)) {
    return { ok: false, result: reject('tip-not-an-object', safeStringify(typeof tip)) };
  }
  const t = tip as { address?: unknown; value?: unknown };

  // Value first — cheaper to reject.
  if (typeof t.value !== 'number' || !Number.isFinite(t.value)) {
    return { ok: false, result: reject('tip-value-not-finite-number', safeStringify(t.value)) };
  }
  if (!Number.isInteger(t.value)) {
    return { ok: false, result: reject('tip-value-not-integer', safeStringify(t.value)) };
  }
  if (t.value < 0) {
    return { ok: false, result: reject('tip-value-negative', String(t.value)) };
  }
  if (t.value === 0) {
    // Documented no-op: the reveal builder skips the output for value=0.
    // We still require the address to be well-formed so a policy allowlist
    // can't be bypassed by "just send 0".
  }
  if (t.value > 0 && t.value < INSCRIBE_POSTAGE_SATS) {
    return { ok: false, result: reject('tip-value-below-dust', `value=${t.value} dust=${INSCRIBE_POSTAGE_SATS}`) };
  }
  if (config.maxTipValueSats != null && t.value > config.maxTipValueSats) {
    return { ok: false, result: reject('tip-value-above-cap', `${t.value} > ${config.maxTipValueSats}`) };
  }

  // Address validation runs even at value=0 so an allowlist bypass isn't possible.
  if (typeof t.address !== 'string' || t.address.length === 0) {
    return { ok: false, result: reject('tip-address-not-a-bitcoin-address', safeStringify(t.address)) };
  }
  const scureTarget = toScureNetwork(config.network);
  let tipScript: Uint8Array;
  try {
    const decoded = btc.Address(scureTarget).decode(t.address);
    tipScript = btc.OutScript.encode(decoded);
  } catch {
    const otherNet = config.network === Network.Mainnet ? btc.TEST_NETWORK : btc.NETWORK;
    try {
      btc.Address(otherNet).decode(t.address);
      return { ok: false, result: reject('tip-address-wrong-network', t.address) };
    } catch {
      return { ok: false, result: reject('tip-address-not-a-bitcoin-address', t.address) };
    }
  }
  if (config.allowedTipAddresses && config.allowedTipAddresses.length > 0) {
    if (!allowlistContainsAddress(t.address, config.allowedTipAddresses, scureTarget)) {
      return { ok: false, result: reject('tip-address-not-allowed', t.address) };
    }
  }

  return {
    ok: true,
    resource: t.value > 0 ? { address: t.address, tipScript, tipValueSats: t.value } : undefined,
  };
}

/** Default note cap (bytes). 128 is enough for "inscribed via ordpool.space" + a URL. */
const DEFAULT_MAX_NOTE_BYTES = 128;

/**
 * 350 KB default cap on inscription body bytes. Phase-1 hard
 * ceiling — keeps the reveal tx under the ~400 kWU standard relay
 * cap. Override via `config.maxContentBytes`.
 */
const DEFAULT_MAX_CONTENT_BYTES = 350_000;

/**
 * Default cap on the bodies of all inscriptions in a batch together, in
 * bytes: 350 KB, the maintainer's decision for ordpool (2026-11-28), because a
 * batch's files share one reveal. Necessary, not sufficient: each inscription
 * also adds a non-witness output at four weight units per byte, so the reveal
 * weight is checked against MAX_STANDARD_TX_WEIGHT when it is simulated and
 * built. Override via `config.maxBatchContentBytes`.
 */
export const DEFAULT_MAX_BATCH_CONTENT_BYTES = 350_000;

/* ──────────────────────────  Helpers  ────────────────────────── */

/**
 * Internal helper return shape. Success carries the pre-decoded
 * value; failure carries the public gate result. Callers narrow via
 * `if (x.ok === false) return x.result;` — explicit `=== false` is
 * used because the caller's outer `InscribeOperationGateResult`
 * union also has an `ok: true` variant, and truthy-narrowing on
 * plain `!x.ok` fails to discriminate under a strict
 * tsconfig.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
type HelperResult<S = {}> = ({ ok: true } & S) | { ok: false; result: InscribeOperationGateResult };

function validateAddress(
  address: unknown,
  config: InscribeOperationGateConfig,
): HelperResult<{ script: Uint8Array }> {
  if (typeof address !== 'string' || address.length === 0) {
    return { ok: false, result: reject('recipient-not-a-bitcoin-address', safeStringify(address)) };
  }
  const targetNet = toScureNetwork(config.network);
  try {
    const decoded = btc.Address(targetNet).decode(address);
    const script = btc.OutScript.encode(decoded);
    return { ok: true, script };
  } catch {
    const otherNet = config.network === Network.Mainnet ? btc.TEST_NETWORK : btc.NETWORK;
    try {
      btc.Address(otherNet).decode(address);
      return { ok: false, result: reject('recipient-wrong-network', address) };
    } catch {
      return { ok: false, result: reject('recipient-not-a-bitcoin-address', address) };
    }
  }
}

function validateFeeRate(
  feeRate: unknown,
  config: InscribeOperationGateConfig,
): HelperResult {
  if (typeof feeRate !== 'number' || !Number.isFinite(feeRate)) {
    return { ok: false, result: reject('fee-rate-not-finite-number', safeStringify(feeRate)) };
  }
  if (feeRate <= 0) {
    return { ok: false, result: reject('fee-rate-not-positive', safeStringify(feeRate)) };
  }
  // A fractional rate is valid (0.85, 1.501 sat/vB); every builder rounds the
  // fee in sats up (`feeSatsAtRate`). Below the minimum relay fee no node
  // relays the transaction.
  if (feeRate < BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE) {
    return {
      ok: false,
      result: reject('fee-rate-below-min-relay', `${safeStringify(feeRate)} < ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE}`),
    };
  }
  if (config.maxFeeRatePerVbyte != null && feeRate > config.maxFeeRatePerVbyte) {
    return {
      ok: false,
      result: reject('fee-rate-above-cap', `${feeRate} > ${config.maxFeeRatePerVbyte}`),
    };
  }
  return { ok: true };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function reject(
  reason: InscribeGateRejectReason,
  detail?: string,
): InscribeOperationGateResult {
  return { ok: false, reason, detail };
}

function success(resources: InscribeGateResources | InscribeBatchGateResources): InscribeOperationGateResult {
  return { ok: true, resources };
}
