import { sha256 } from '@noble/hashes/sha2';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import type { TransactionInputUpdate } from '@scure/btc-signer/psbt';

import { COIN_DETAILS_DIFFER } from '../cat21-broadcast/tx-failure-message.js';
import { getDummyLegacyTransaction } from '../cat21-fee/dummy-keypair.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Network, toScureNetwork } from '../network.js';

import { isSegWit } from './address-format.js';
import { buildInputScript } from './build-input-script.js';

/**
 * The canonical prepared-PSBT-input shape every CAT-21 Layer-1 builder
 * consumes (mint / transfer / bid / inscribe). scure needs different
 * fields per address type; this carries them all, optionally. The
 * per-domain input types (`Cat21MintFundingInput`,
 * `Cat21TransferCatInput` / `…FundingInput`, `Cat21BidBuyerInput`,
 * `InscribeFundingInput`) are aliases of this one shape.
 */
export interface Cat21PreparedInput {
  txid: string;
  vout: number;
  /** Sats locked in the UTXO (cat UTXOs are usually 546). */
  value: number;
  /** scriptPubKey bytes. */
  scriptPubKey: Uint8Array;
  /** For taproot inputs, the x-only internal public key (enables key-path signing). */
  tapInternalKey?: Uint8Array;
  /** For P2SH-wrapped SegWit inputs (Xverse Nested SegWit, Unisat-NestedSegWit). */
  redeemScript?: Uint8Array;
  /**
   * For legacy P2PKH inputs (Unisat-Legacy). Full previous-transaction
   * bytes — scure refuses to sign legacy inputs from witnessUtxo alone.
   */
  nonWitnessUtxo?: Uint8Array;
}

/** A coin is not what its previous transaction says. The message is the sentence for the person. */
export class CoinDetailsDifferError extends Error {
  readonly code = 'coin-details-differ';
  constructor(readonly outpoint: string, readonly detail: string) {
    super(COIN_DETAILS_DIFFER);
    this.name = 'CoinDetailsDifferError';
  }
}

/**
 * Whether the text is the transaction `txid` names. The txid is the double
 * sha256 of the bytes without witness, as Core computes it.
 * `btc.Transaction.id` answers only for a transaction whose every input
 * carries a scriptSig or a witness; an input spending an anchor output (P2A)
 * carries neither.
 */
export function hasTxid(transactionHex: string, txid: string): boolean {
  try {
    return txidOfRaw(btc.RawTx.decode(hex.decode(transactionHex))) === txid;
  } catch {
    return false;
  }
}

function txidOfRaw(raw: ReturnType<typeof btc.RawTx.decode>): string {
  return hex.encode(sha256(sha256(btc.RawTx.encode({ ...raw, segwitFlag: false }))).reverse());
}

/**
 * The previous transaction's bytes, once they are the transaction `txid`
 * names and its output `vout` holds exactly `value` and `script`.
 */
export function previousTransactionOf(utxo: Pick<TxnOutput, 'txid' | 'vout' | 'value'>, script: Uint8Array, transactionHex: string): Uint8Array {
  const differs = (detail: string) => new CoinDetailsDifferError(`${utxo.txid}:${utxo.vout}`, detail);
  let bytes: Uint8Array;
  let previous: ReturnType<typeof btc.RawTx.decode>;
  try {
    bytes = hex.decode(transactionHex);
    previous = btc.RawTx.decode(bytes);
  } catch {
    throw differs('the previous transaction cannot be read');
  }
  if (txidOfRaw(previous) !== utxo.txid) throw differs('the previous transaction has another txid');
  const output = previous.outputs[utxo.vout];
  if (output === undefined) throw differs('the previous transaction has no such output');
  if (output.amount !== BigInt(utxo.value)) throw differs('the amount differs');
  if (hex.encode(output.script) !== hex.encode(script)) throw differs('the script differs');
  return bytes;
}

export interface PrepareCat21InputArgs {
  utxo: TxnOutput;
  paymentPublicKey: Uint8Array;
  paymentAddress: string;
  isSimulation: boolean;
  network: Network;
}

/**
 * Layer-2 input adapter shared by the mint / transfer / bid / inscribe
 * pipelines: turn a raw funding UTXO (`TxnOutput`) plus the wallet's
 * payment details into the prepared PSBT-input shape the Layer-1
 * builders consume.
 *
 * Address-format-driven via `buildInputScript` — universal dispatch
 * across every wallet the SDK supports. The wallet identity is
 * irrelevant to script construction; only the payment address shape
 * matters. Handles taproot (`tapInternalKey`), P2SH-wrapped SegWit
 * (`redeemScript`), and legacy P2PKH (`nonWitnessUtxo`, since scure
 * refuses witnessUtxo on legacy inputs), which has to match the coin
 * (`CoinDetailsDifferError`). Pure function. No I/O.
 */
export function prepareCat21Input(args: PrepareCat21InputArgs): Cat21PreparedInput {
  const scureNetwork = toScureNetwork(args.network);

  const { scriptData, tapInternalKey } = buildInputScript({
    paymentAddress: args.paymentAddress,
    paymentPublicKey: args.paymentPublicKey,
    isSimulation: args.isSimulation,
    network: scureNetwork,
  });

  const result: Cat21PreparedInput = {
    txid: args.utxo.txid,
    vout: args.utxo.vout,
    value: args.utxo.value,
    scriptPubKey: scriptData.script,
  };

  if (scriptData.redeemScript) {
    result.redeemScript = scriptData.redeemScript;
  }
  if (tapInternalKey) {
    result.tapInternalKey = tapInternalKey;
  }

  if (!isSegWit(args.paymentAddress)) {
    // Legacy P2PKH path. scure refuses witnessUtxo on legacy inputs;
    // the full previous-tx bytes go via nonWitnessUtxo.
    if (args.isSimulation) {
      const dummyTx = getDummyLegacyTransaction(args.utxo, scureNetwork);
      result.txid = dummyTx.id;
      result.nonWitnessUtxo = hex.decode(dummyTx.hex);
    } else if (args.utxo.transactionHex) {
      result.nonWitnessUtxo = previousTransactionOf(args.utxo, scriptData.script, args.utxo.transactionHex);
    } else {
      throw new Error('Missing transaction hex for legacy UTXO input');
    }
  }

  return result;
}

/**
 * Add a prepared cat21 input to `tx` at the given `sequence`, encoding
 * the per-address-type PSBT fields. Shared by the mint / transfer /
 * bid-buyer builders so the input wire-format dispatch lives in one
 * place.
 *
 *   - Legacy P2PKH (`nonWitnessUtxo` set): `nonWitnessUtxo` +
 *     optional `redeemScript` (scure refuses witnessUtxo
 *     on legacy inputs).
 *   - SegWit: `witnessUtxo` + optional `redeemScript` (P2SH-wrap) +
 *     optional `tapInternalKey` (Taproot key-path).
 *
 * `pinSighashAll` writes `sighashType: SIGHASH_ALL` on non-Taproot inputs
 * (mint, transfer). A bid passes false: ord's `wallet offer accept`
 * refuses any input that specifies a sighash type, ALL included.
 *
 * Taproot inputs OMIT `sighashType`. Per BIP-341 SIGHASH_DEFAULT
 * (absent) and SIGHASH_ALL commit to identical bytes for a key-path
 * spend — only the signature length differs (64 vs 65). Some wallet
 * signers default to DEFAULT for Taproot and a few (Alby's
 * bitcoinjs-lib signer) REJECT an explicit SIGHASH_ALL on Taproot
 * because it requires an `allowedSighashTypes` opt-in the wallet
 * doesn't expose. Omitting the field lets the signer pick its default;
 * the wire commitment is identical.
 */
export function addCat21Input(
  tx: btc.Transaction,
  input: Cat21PreparedInput,
  sequence: number,
  pinSighashAll: boolean,
): void {
  if (input.nonWitnessUtxo) {
    const legacyInput: TransactionInputUpdate = {
      txid: input.txid,
      index: input.vout,
      sequence,
      nonWitnessUtxo: input.nonWitnessUtxo,
    };
    if (pinSighashAll) {
      legacyInput.sighashType = btc.SigHash.ALL;
    }
    if (input.redeemScript) {
      legacyInput.redeemScript = input.redeemScript;
    }
    tx.addInput(legacyInput);
    return;
  }

  const isTaproot = !!input.tapInternalKey;
  const base: TransactionInputUpdate = {
    txid: input.txid,
    index: input.vout,
    sequence,
    witnessUtxo: {
      script: input.scriptPubKey,
      amount: BigInt(input.value),
    },
  };
  if (!isTaproot && pinSighashAll) {
    base.sighashType = btc.SigHash.ALL;
  }
  if (input.redeemScript) {
    base.redeemScript = input.redeemScript;
  }
  if (input.tapInternalKey) {
    base.tapInternalKey = input.tapInternalKey;
  }
  tx.addInput(base);
}
