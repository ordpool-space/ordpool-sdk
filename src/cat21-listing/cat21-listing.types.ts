import { Network } from '../network.js';
import { OrdinalsAddress, PaymentAddress } from '../wallet/address-types.js';

/**
 * Upper bound on `askSats`. 21 million BTC = 2.1 × 10^15 sats — the
 * total supply ceiling. Any value above this is nonsense (a listing
 * can't cost more than every bitcoin that will ever exist). Both the
 * SDK message builder and the backend DTO enforce this so garbage
 * or attention-grab values never land in the orderbook DB.
 */
export const MAX_ASK_SATS = 21_000_000 * 100_000_000; // 2_100_000_000_000_000

/**
 * A CAT-21 sell listing — the seller's advertised intent to sell a
 * specific cat UTXO at a specific price. Sits between the private
 * "share-a-URL" flow (workspace HARD RULE "Offers can be shared in
 * the wild") and the on-chain buy-offer PSBT flow — a listing is a
 * public advertisement, not a signed transaction.
 *
 * Every field is required so anyone (frontend, backend, mirror,
 * third-party crawler) can reconstruct the canonical signed message
 * from the row alone and re-verify the BIP-322 signature. No trust
 * in cat21-indexer.
 */
export interface Cat21Listing {
  /**
   * Headline cat number for the listing — the lowest-numbered cat on
   * the UTXO. Presentational only (drives sort order and the "Cat #N"
   * display); the load-bearing identifier for what's being sold is
   * `cats` below. Every cat in `cats` is included in the sale because
   * a PSBT spends the whole UTXO, not individual sats.
   */
  catNumber: number;
  /**
   * Every cat currently sitting on the UTXO the listing pins
   * (`catTxid:catVout`). Ord's `/output/<outpoint>` endpoint returns
   * an array — a UTXO CAN carry multiple cats (typical: consolidation
   * of previously-minted cat UTXOs into one output ≥ N × 546 sats).
   * The seller cryptographically commits to this exact set, sorted
   * ascending, so the buyer sees "you're buying this whole bundle"
   * before signing. If a cat gets bundled onto the UTXO between sign
   * and accept, the bundle drifts and the listing is stale (same
   * eviction class as an outpoint drift).
   */
  cats: number[];
  /**
   * Every ord inscription on the same UTXO, by inscription id, in ord's
   * spelling and order (`canonicalInscriptionIds`); empty when there is
   * none. cat21-ord does not see ord inscriptions, so `cats` alone does not
   * say everything the buyer receives. Together with the cats' ids they are
   * the names an offer on the UTXO passes (`expectedInscriptionIds`).
   */
  inscriptions: string[];
  /**
   * Bitcoin network the seller signed against. Load-bearing for
   * anti-replay: without this field, an attacker with a legit
   * testnet listing could replay the raw bytes to mainnet (or vice
   * versa) — cat numbering is shared across networks, and the
   * SDK's `verifyListingSignature` decodes both `bc1p` and `tb1p`
   * addresses. The seller's message COMMITS to the network, so
   * cross-network replays produce a signature that doesn't verify
   * against the destination network's address expectations.
   */
  network: Network;
  /** Price the seller is asking, in sats. Positive integer. Capped at MAX_ASK_SATS (21 M BTC). */
  askSats: number;
  /**
   * Where the seller's sale proceeds should land. Branded — same
   * "never derived from an on-chain lookup" guardrail the create-
   * offer orchestrator carries; see the SDK HARD RULE.
   */
  payTo: PaymentAddress;
  /** Cat UTXO the listing is pinned to (intent-lock). Lowercase hex. */
  catTxid: string;
  /** vout of the cat UTXO. */
  catVout: number;
  /**
   * The seller's ordinals address at signing time. This IS the
   * address whose ownership of the cat UTXO the BIP-322 signature
   * proves — the verifier decodes the P2TR script from here to
   * check the schnorr signature. Branded for the same reason as
   * `payTo`: address category is load-bearing.
   */
  ordinalsAddress: OrdinalsAddress;
  /**
   * Unix seconds at signing time. Anti-replay hint — the backend
   * MAY reject listings whose `signedAt` is older than a window
   * (e.g. > 24h in the past) or too far in the future. Also lets
   * the pruner sort by age for eviction ties.
   */
  signedAt: number;
  /**
   * Base64-encoded BIP-322 "simple" signature witness. For P2TR
   * ordinals addresses (the only kind cats live on today) this is
   * the serialized witness stack containing a single 64- or 65-byte
   * schnorr signature. Wallet-generated: Xverse's `signMessage`,
   * Leather's `signMessage`, cat21-wallet's `signMessage`, etc.
   */
  signature: string;
}
