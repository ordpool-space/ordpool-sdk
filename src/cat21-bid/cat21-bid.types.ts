import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import { Cat21PreparedInput } from '../cat21-script/prepare-cat21-input.js';
import { CatOutpoint } from '../cat21-share/cat-outpoint.js';

/**
 * What the buyer needs to know about the cat they want to bid on. A consumer
 * fetches this from ord: cat number → inscription → current UTXO at the
 * seller's address. The PSBT pre-populates input 0's `witnessUtxo` from these
 * bytes so the seller can sign offline (the buyer-initiated, sniping-proof
 * property of ord-style bids).
 */
export interface BidTargetCat extends CatOutpoint {
  catNumber: number;
  /**
   * The cat UTXO's real on-chain value (any size). Fed straight to the bid
   * builder's `sellerInput.value`, so it MUST be the actual prevout value,
   * never a hardcoded 546: a wrong amount makes the seller's signature invalid
   * and the bid un-broadcastable.
   */
  value: number;
  /** scriptPubKey of the seller's cat UTXO, raw bytes. */
  scriptPubKey: Uint8Array;
}

/**
 * Alias for {@link CAT21_POSTAGE_SATS} kept for legacy import paths. The
 * canonical constant lives in `cat21-postage.ts`; every cat-touching tx
 * uses the same value across mint, transfer, and bid flows.
 */
export const CAT21_BID_POSTAGE_SATS = CAT21_POSTAGE_SATS;

/**
 * Description of the cat-bearing UTXO the bid is bidding on. The buyer
 * must know the seller's UTXO precisely so they can reference it in the
 * bid PSBT without a round-trip to the seller before signing.
 */
export interface Cat21BidSellerInput {
  txid: string;
  vout: number;
  /** Sats locked in the cat-bearing UTXO. Usually 546, caller passes through. */
  value: number;
  /** scriptPubKey of the seller's UTXO, raw bytes. */
  scriptPubKey: Uint8Array;
}

/**
 * Buyer-funded input the bid PSBT borrows to cover price + fee + postage.
 * Caller pre-selects these via the SDK's coin-selection logic (or its own);
 * the bid builder does NOT coin-select. Same prepared-input shape as
 * every other cat-touching flow ({@link Cat21PreparedInput}).
 */
export type Cat21BidBuyerInput = Cat21PreparedInput;

/** Output destinations of an ord-style bid. */
export interface Cat21BidDestinations {
  /** Where the cat lands. The first sat of this output ends up holding the cat. */
  buyerReceiveAddress: string;
  /** Where the buyer's BTC payment goes. */
  sellerPaymentAddress: string;
  /** Where buyer change goes (when above dust). */
  buyerChangeAddress: string;
}

/**
 * Reasons the bid validator may reject an inbound PSBT.
 *
 * Split by audience:
 *   - Seller-side: caller cares that the deal they'd sign matches the
 *     deal they think they're signing (input 0, seller payment, sighash,
 *     etc.). These fire whether or not any buyer-side expectation is
 *     supplied.
 *   - Orderbook / buyer-side: `cat-output-wrong-address`,
 *     `change-output-wrong-address`, `wrong-price-exact` only fire when
 *     the corresponding `expected*` arg is supplied. A bare seller-side
 *     caller (no orderbook context) never sees them.
 */
export type Cat21BidRejectionReason =
  | 'malformed-bid-psbt'
  | 'missing-seller-input'
  | 'seller-input-signed'
  | 'wrong-postage'
  | 'wrong-price'
  | 'wrong-price-exact'
  | 'wrong-seller-input-value'
  | 'sighash-not-all'
  | 'sighash-flag-byte-not-all'
  | 'buyer-input-unsigned'
  | 'missing-seller-payment-output'
  | 'payment-output-wrong-address'
  | 'cat-output-not-spendable'
  | 'cat-output-wrong-address'
  | 'change-output-wrong-address'
  // Cryptographic checks, only run when `prevouts` is supplied (see
  // verify-bid-input-signatures.ts). A structural pass proves a signature is
  // PRESENT; these prove it is REAL and spends the coin it claims to.
  | 'prevout-missing'
  | 'prevout-script-mismatch'
  | 'prevout-amount-mismatch'
  | 'unsupported-input-type'
  | 'signature-missing'
  | 'signature-invalid'
  // The values of the settled transaction do not add up (see
  // verify-bid-can-confirm.ts), by the values of `prevouts` or, without them,
  // by those the bid states.
  | 'duplicate-input'
  | 'inputs-below-outputs'
  | 'fee-below-minimum';

export interface Cat21BidValidationResult {
  ok: true;
  /** What the seller earns: output 1 less the seller input's value. */
  pricePaidSats: number;
  /**
   * The value of output 0, where the cat lands for the buyer. It only has to
   * clear the buyer address's dust floor, so it can differ from the seller
   * input's value; ord and the SDK builder set it equal.
   */
  postageSats: number;
  /**
   * The value of the seller's input 0, the coin the cat sits on, as the bid
   * states it (step 1b of `validateCat21BidPsbt` says who checks it). Output 1 pays it back to the seller with the price,
   * so it is the "Cat's sats back to you" row of the seller's ledger, whatever
   * output 0 holds.
   */
  sellerInputValueSats: number;
  /**
   * The BUYER, as the seller's agent-policy allowlist takes it
   * (`AgentActionContext.counterpartyAddresses`): the address of every
   * output except output 1, the seller's payment, so the cat's landing
   * output and any buyer change. An output whose script is no address is
   * listed as `script:<hex>` when it carries value, so it fails an
   * allowlist rather than slipping past it; a zero-value one carries
   * nothing and is left out.
   */
  buyerAddresses: string[];
}

export interface Cat21BidValidationFailure {
  ok: false;
  reason: Cat21BidRejectionReason;
  detail?: string;
}

export type Cat21BidValidation =
  | Cat21BidValidationResult
  | Cat21BidValidationFailure;
