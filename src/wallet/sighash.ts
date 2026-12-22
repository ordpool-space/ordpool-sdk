import * as btc from '@scure/btc-signer';

/**
 * Sighash whitelist for Taproot key-path inputs.
 *
 * Per BIP-341, SIGHASH_DEFAULT (0x00) and SIGHASH_ALL (0x01) commit
 * to the same set on key-path spends — every input, every output.
 * The only difference is the witness encoding: DEFAULT emits a
 * 64-byte Schnorr signature (no flag byte), ALL emits 65 bytes
 * (R|S + 0x01). The on-chain coverage is identical.
 *
 * Any SDK signer that opts into a per-input `sighashTypes` whitelist
 * (Alby's bitcoinjs-lib policy check, Unisat-shaped `toSignInputs`,
 * Binance's same shape) accepts BOTH shapes for Taproot inputs.
 * Whitelisting only `[0x01]` would force the SDK to emit explicit
 * SIGHASH_ALL on Taproot inputs, which some wallet signers reject
 * because their default bitcoinjs whitelist excludes it.
 *
 * Non-Taproot inputs (P2PKH / P2SH-P2WPKH / P2WPKH) always carry
 * explicit `sighashType: SIGHASH_ALL` in the PSBT and are enforced
 * by the post-build asserts in `cat21-mint.helper.ts` /
 * `cat21-transfer.helper.ts` / `cat21-bid.helper.ts`. This
 * constant is exclusively for Taproot-capable signing paths.
 */
export const BIP341_KEYPATH_SIGHASHES: readonly number[] = [0x00, 0x01];

/**
 * Per-input `sighashTypes` whitelist for a Unisat-family `toSignInputs`
 * entry. When the target sighash is SIGHASH_ALL (0x01) AND the input is a
 * Taproot address, whitelist BOTH SIGHASH_DEFAULT (0x00) and ALL (0x01):
 * a Taproot key-path input is commonly encoded as SIGHASH_DEFAULT (0x00)
 * in the PSBT, and the two commit to identical wire bytes (see
 * `BIP341_KEYPATH_SIGHASHES`). Otherwise — a non-Taproot input (P2WPKH /
 * P2SH), or an explicit non-ALL sighash (e.g. bid SINGLE|ANYONECANPAY)
 * — whitelist exactly that value. SIGHASH_DEFAULT (0x00) is a Taproot-only
 * concept, so it must NOT appear in a P2WPKH input's whitelist.
 *
 * `address` is the mainnet-shimmed signing address the wallet validates
 * against; Taproot is detected by the `1p` witness-v1 HRP separator
 * (`bc1p` / `tb1p` / `bcrt1p`). Omit it to widen unconditionally (the
 * single-Taproot-input paths that always pass a Taproot address).
 */
export function keypathSighashWhitelist(sigHash: number, address?: string): number[] {
  const isTaproot = address === undefined || /^(bc|tb|bcrt)1p/.test(address);
  return sigHash === 0x01 && isTaproot ? [...BIP341_KEYPATH_SIGHASHES] : [sigHash];
}

/**
 * The sighash flag of every signature on `input` that can be read, 0x01 for a
 * Taproot signature under DEFAULT, which covers the same. Reads partialSig
 * and a finalised P2WPKH witness `[sig, pubkey]` (DER plus the flag byte), and
 * a Schnorr signature (tapKeySig, or a finalised key-path witness `[sig]`),
 * which is 64 bytes for SIGHASH_DEFAULT (= ALL) or 65 with the flag last. A
 * legacy P2PKH input has no witness; its signature is the first of the two
 * pushes in the scriptSig (a nested SegWit scriptSig has one, the redeem script).
 * A scriptSig that cannot be decoded holds no readable signature.
 */
export function signatureFlags(input: ReturnType<btc.Transaction['getInput']>): { kind: string; flag: number }[] {
  const schnorr = (sig: Uint8Array) => ({ kind: 'Schnorr', flag: sig.length === 65 ? sig[64] : btc.SigHash.ALL });
  const flags: { kind: string; flag: number }[] = [];
  for (const [, sig] of input.partialSig ?? []) {
    flags.push({ kind: 'ECDSA', flag: sig[sig.length - 1] });
  }
  if (input.tapKeySig) flags.push(schnorr(input.tapKeySig));
  const witness = input.finalScriptWitness;
  if (witness && witness.length === 2 && witness[0].length > 0) {
    flags.push({ kind: 'ECDSA', flag: witness[0][witness[0].length - 1] });
  }
  if (witness && witness.length === 1 && [64, 65].includes(witness[0].length)) flags.push(schnorr(witness[0]));
  const pushes = !witness?.length && input.finalScriptSig?.length ? pushesOf(input.finalScriptSig) : [];
  if (pushes.length === 2 && pushes[0] instanceof Uint8Array) {
    flags.push({ kind: 'ECDSA', flag: pushes[0][pushes[0].length - 1] });
  }
  return flags;
}

/** The elements of a scriptSig; none when its bytes end in the middle of a push. */
function pushesOf(scriptSig: Uint8Array): ReturnType<typeof btc.Script.decode> {
  try {
    return btc.Script.decode(scriptSig);
  } catch {
    return [];
  }
}

/** The first signature on `input` whose sighash flag is not SIGHASH_ALL, described, or null when every one that can be read commits under ALL. */
export function nonAllSighashFlag(input: ReturnType<btc.Transaction['getInput']>): string | null {
  for (const { kind, flag } of signatureFlags(input)) {
    if (flag !== btc.SigHash.ALL) {
      return `${kind} sig sighash flag byte = 0x${flag.toString(16)}, expected 0x01`;
    }
  }
  return null;
}
