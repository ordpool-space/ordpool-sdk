/**
 * ord-parity coin selection + fee model.
 *
 * A TypeScript port of stock ord's cardinal-UTXO selection and fee estimation
 * from `ord/src/wallet/transaction_builder.rs`, used by the e2e parity suites
 * to build what `ord wallet send` / `wallet offer` / `wallet inscribe` would
 * build from the same UTXOs, modulo `nLockTime=21` and the change address.
 *
 * The production builders do NOT use it: they pick one best-fit coin with
 * change headroom (`select-funding.ts`) and round every fee up
 * (`feeSatsAtRate`). Byte parity with ord therefore holds in the parity
 * set-ups (one cardinal, an integer rate), not for every SDK transaction.
 *
 * Ported constructs:
 *   - `selectCardinalUtxo` ← `TransactionBuilder::select_cardinal_utxo`
 *   - `estimateTaprootVbytes` ← `TransactionBuilder::estimate_vbytes_with`
 *   - `estimateFeeSats` ← `TransactionBuilder::estimate_fee`
 *
 * ord assumes every input is a taproot key-path spend (single 64-byte Schnorr
 * signature) because its wallets are taproot-descriptor only; the fee model
 * mirrors that assumption exactly.
 */

/** A spendable non-inscription ("cardinal") UTXO candidate. */
export interface CardinalUtxoCandidate {
  txid: string;
  vout: number;
  /** Value in sats. */
  value: number;
}

/**
 * ord's best-fit cardinal-UTXO selection
 * (`transaction_builder.rs::select_cardinal_utxo`).
 *
 * Returns the candidate whose value best matches `targetValueSats`:
 *   - `preferUnder = false` (what ord's `add_value` uses): prefer the SMALLEST
 *     candidate that is `>= target` (covers the need in a single input); if
 *     none covers, the LARGEST one under (closest), and the caller loops.
 *   - `preferUnder = true`: prefer the LARGEST candidate `<= target`; if none,
 *     the smallest over.
 *
 * Candidates are scanned in ascending outpoint order (ord iterates a
 * `BTreeSet<OutPoint>`), so ties resolve deterministically. The caller must
 * pre-exclude inscription / rune / locked UTXOs — ord skips those inline; here
 * that filtering is the caller's job (the SDK already classifies outpoints).
 *
 * Verified against ord's own `select_cardinal_utxo_prefer_under` test vectors.
 * Returns `null` when `candidates` is empty (ord's `NotEnoughCardinalUtxos`).
 */
export function selectCardinalUtxo(
  candidates: ReadonlyArray<CardinalUtxoCandidate>,
  targetValueSats: number,
  preferUnder: boolean,
): CardinalUtxoCandidate | null {
  // ord iterates a BTreeSet<OutPoint>, ascending by (txid, vout). `OutPoint`
  // derives `Ord` (rust-bitcoin transaction.rs:66) and `Txid` compares its
  // internal `[u8; 32]` (bitcoin_hashes internal_macros.rs:183-185), which is
  // the display hex byte-reversed. Sorting on the reversed hex reproduces
  // ord's order, so ties between equal candidates resolve as ord resolves them.
  const ordered = [...candidates].sort((a, b) => {
    const ka = internalTxidOrder(a.txid);
    const kb = internalTxidOrder(b.txid);
    return ka === kb ? a.vout - b.vout : ka < kb ? -1 : 1;
  });

  const absDiff = (x: number, y: number): number => Math.abs(x - y);

  let best: CardinalUtxoCandidate | null = null;
  for (const utxo of ordered) {
    if (best === null) {
      // ord seeds best_match with the first candidate unconditionally.
      best = utxo;
      continue;
    }

    const bestValue = best.value;
    const current = utxo.value;
    const isCloser = absDiff(current, targetValueSats) < absDiff(bestValue, targetValueSats);

    const notPreferenceButCloser = preferUnder
      ? bestValue > targetValueSats && isCloser
      : bestValue < targetValueSats && isCloser;

    const isPreferenceAndCloser = preferUnder
      ? current <= targetValueSats && isCloser
      : current >= targetValueSats && isCloser;

    const newlyMeetsPreference = preferUnder
      ? bestValue > targetValueSats && current <= targetValueSats
      : bestValue < targetValueSats && current >= targetValueSats;

    if (isPreferenceAndCloser || notPreferenceButCloser || newlyMeetsPreference) {
      best = utxo;
    }
  }

  return best;
}

/** A display-hex txid as its internal byte order (byte-reversed hex), lower-cased. */
function internalTxidOrder(txid: string): string {
  const lower = txid.toLowerCase();
  let out = '';
  for (let i = lower.length - 2; i >= 0; i -= 2) out += lower.slice(i, i + 2);
  return out;
}

/** vbytes added per taproot key-path input (ord: `ADDITIONAL_INPUT_VBYTES`). */
export const ORD_ADDITIONAL_INPUT_VBYTES = 57;
/** vbytes added per output (ord: `ADDITIONAL_OUTPUT_VBYTES`). */
export const ORD_ADDITIONAL_OUTPUT_VBYTES = 43;
/** Schnorr signature size in bytes (ord: `SCHNORR_SIGNATURE_SIZE`). */
export const ORD_SCHNORR_SIGNATURE_SIZE = 64;

/**
 * Virtual size (vbytes) of a transaction with `numInputs` taproot key-path
 * inputs and the given output scriptPubKey lengths, matching ord's
 * `estimate_vbytes_with` (which builds a dummy tx: version 2, locktime 0, each
 * input carrying a single 64-byte Schnorr witness, then calls `.vsize()`).
 *
 * `outputScriptLengths` is the byte length of each output's scriptPubKey
 * (P2TR 34, P2WPKH 22, P2PKH 25, P2SH 23). We compute the BIP-141 weight and
 * round up, exactly as rust-bitcoin's `Transaction::vsize` does.
 */
export function estimateTaprootVbytes(
  numInputs: number,
  outputScriptLengths: ReadonlyArray<number>,
): number {
  const varInt = (n: number): number =>
    n < 0xfd ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9;

  // Non-witness (base) bytes.
  let base = 4; // version
  base += varInt(numInputs);
  base += numInputs * (32 + 4 + 1 + 4); // outpoint(36) + scriptSig len(0 -> 1) + sequence(4)
  base += varInt(outputScriptLengths.length);
  for (const len of outputScriptLengths) {
    base += 8 + varInt(len) + len; // value(8) + scriptPubKey len + scriptPubKey
  }
  base += 4; // locktime

  // Witness bytes: segwit marker+flag (2) + per-input taproot key-path witness
  // (stack items count 1, element length 1, 64-byte Schnorr sig).
  const witness = numInputs === 0 ? 0 : 2 + numInputs * (1 + 1 + ORD_SCHNORR_SIGNATURE_SIZE);

  const weight = base * 4 + witness;
  return Math.ceil(weight / 4);
}

/**
 * ord's fee for `vsize` vbytes at `feeRatePerVb`: the product rounded to the
 * nearest sat, halves away from zero (cat21-ord src/fee_rate.rs,
 * `FeeRate::fee`: `(self.0 * vsize as f64).round()`). At a fractional fee rate
 * this can be a sat below the rounded-up value. This is the ord model for the
 * parity proofs; every transaction the SDK builds pays `feeSatsAtRate`, which
 * rounds up as Bitcoin Core does when it checks the minimum relay fee.
 */
export function ordFeeSats(vsize: number, feeRatePerVb: number): number {
  // Math.round rounds halves up, which for a positive product is Rust's
  // round-half-away-from-zero; the f64 multiplication is the same in both.
  return Math.round(feeRatePerVb * vsize);
}

/**
 * ord's fee for a taproot-input transaction (`estimate_fee` →
 * `FeeRate::fee` over its all-taproot vsize estimate).
 */
export function estimateFeeSats(
  numInputs: number,
  outputScriptLengths: ReadonlyArray<number>,
  feeRatePerVb: number,
): number {
  return ordFeeSats(estimateTaprootVbytes(numInputs, outputScriptLengths), feeRatePerVb);
}

/** Result of ord-parity coin selection for a single-outgoing (cat) send. */
export interface OrdParityFundingResult {
  /** Cardinal funding UTXOs to add, in ord's selection order. */
  fundingInputs: CardinalUtxoCandidate[];
  /** Final output-0 (the cat/inscription) value in sats. */
  outputSats: number;
  /** Change output value in sats; 0 when no change output is emitted. */
  changeSats: number;
  /** Miner fee in sats (ord's `estimate_fee` on the final input/output set). */
  feeSats: number;
}

/**
 * ord-parity coin selection + fee for a single outgoing (cat/inscription)
 * output at an exact target postage. A faithful port of ord's
 * `build_transaction` coin-selection pipeline for `Target::ExactPostage`:
 * `add_value` (deficit loop, best-fit cardinals) → `strip_value` (trim the
 * outgoing back to the target, spilling the excess to change) → `deduct_fee`
 * (subtract the fee from the last output).
 *
 * Given the same available `cardinalUtxos`, this yields the same input set,
 * output values, and fee ord would — so a builder fed these produces a tx
 * byte-identical to `ord wallet send --postage <target>` except `nLockTime=21`
 * and the change address (the caller's own). Returns `NotEnoughCardinalUtxos`
 * when the wallet can't cover target + fee.
 *
 * `outgoingScriptLen` / `changeScriptLen` are scriptPubKey byte lengths
 * (P2TR 34, P2WPKH 22, P2PKH 25, P2SH 23); `changeDustSats` is the change
 * address's dust floor.
 */
export function selectOrdParityFunding(args: {
  outgoingValueSats: number;
  targetPostageSats: number;
  feeRatePerVb: number;
  cardinalUtxos: ReadonlyArray<CardinalUtxoCandidate>;
  outgoingScriptLen: number;
  changeScriptLen: number;
  changeDustSats: number;
}): OrdParityFundingResult | { error: 'NotEnoughCardinalUtxos' } {
  const { targetPostageSats, feeRatePerVb, outgoingScriptLen, changeScriptLen, changeDustSats } = args;
  const feeFor = (inputs: number, outLens: number[]): number =>
    estimateFeeSats(inputs, outLens, feeRatePerVb);
  // ord's `fee_rate.fee(ADDITIONAL_INPUT_VBYTES)` — the incremental fee ord
  // budgets per extra input while covering a deficit.
  const additionalInputFee = ordFeeSats(ORD_ADDITIONAL_INPUT_VBYTES, feeRatePerVb);

  let pool = [...args.cardinalUtxos];
  const selected: CardinalUtxoCandidate[] = [];
  let outgoing = args.outgoingValueSats;
  const numInputs = (): number => 1 + selected.length;

  // add_value: cover (target + fee) from the outgoing value, pulling best-fit
  // cardinals as needed. During the loop the output set is just [outgoing].
  let deficit = targetPostageSats + feeFor(numInputs(), [outgoingScriptLen]) - outgoing;
  while (deficit > 0) {
    const needed = deficit + additionalInputFee;
    const pick = selectCardinalUtxo(pool, needed, false);
    if (!pick) return { error: 'NotEnoughCardinalUtxos' };
    const benefit = pick.value - additionalInputFee;
    if (benefit <= 0) return { error: 'NotEnoughCardinalUtxos' };
    pool = pool.filter((u) => !(u.txid === pick.txid && u.vout === pick.vout));
    selected.push(pick);
    outgoing += pick.value;
    deficit = benefit > deficit ? 0 : deficit - benefit;
  }

  // strip_value (ExactPostage: max = target = targetPostageSats): if the
  // outgoing exceeds the target with room for a non-dust change output after
  // the fee of the WHOLE transaction with that output added, trim it back and
  // spill the excess to change. ord: `value - target > change_dust +
  // fee(estimate_vbytes() + ADDITIONAL_OUTPUT_VBYTES)`
  // (`transaction_builder.rs:390-401`), where `estimate_vbytes()` is the
  // current transaction, so the change left after `deduct_fee` clears dust.
  const inputs = numInputs();
  const excess = outgoing - feeFor(inputs, [outgoingScriptLen]);
  const stripFee = ordFeeSats(estimateTaprootVbytes(inputs, [outgoingScriptLen]) + ORD_ADDITIONAL_OUTPUT_VBYTES, feeRatePerVb);
  let outputSats = outgoing;
  let changeSats = 0;
  if (excess > targetPostageSats && outgoing - targetPostageSats > changeDustSats + stripFee) {
    outputSats = targetPostageSats;
    changeSats = outgoing - targetPostageSats;
  }

  // deduct_fee: fee on the FINAL input/output set, subtracted from the last
  // output (change when present, else the outgoing).
  const outLens = changeSats > 0 ? [outgoingScriptLen, changeScriptLen] : [outgoingScriptLen];
  const feeSats = feeFor(inputs, outLens);
  if (changeSats > 0) {
    changeSats -= feeSats;
    if (changeSats < 0) return { error: 'NotEnoughCardinalUtxos' };
  } else {
    outputSats -= feeSats;
    if (outputSats < 0) return { error: 'NotEnoughCardinalUtxos' };
  }

  return { fundingInputs: selected, outputSats, changeSats, feeSats };
}
