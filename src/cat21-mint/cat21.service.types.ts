import * as btc from '@scure/btc-signer';

/**
 * Esplora-API `status` shape on a UTXO record. Mirrors the field set
 * mempool/electrs returns; inlined here so the SDK doesn't reach back
 * into the frontend's `interfaces/electrs.interface.ts`.
 */
export interface TxnOutputStatus {
  confirmed: boolean;
  block_height?: number;
  block_hash?: string;
  block_time?: number;
}

export interface TxnOutput {
  txid: string;
  vout: number;
  status: TxnOutputStatus;
  value: number;

  // add the hex for legacy inputs only!
  transactionHex?: string;
}

// see https://github.com/leather-wallet/extension/blob/8dbfefe8fcf5de687c2a137bce5eb2ff7a94b794/src/shared/rpc/methods/sign-psbt.ts#L49
export interface LeatherSignPsbtRequestParams {
  hex: string;
  allowedSighash?: any[];
  signAtIndex?: number | number[];
  network?: 'mainnet' | 'testnet' | 'signet' | 'sbtcDevenv' | 'devnet'; // default is user's current network
  account?: number; // default is user's current account
  broadcast?: boolean; // default is false - finalize/broadcast tx
}

export interface LeatherPSBTBroadcastResponse {
  jsonrpc: string;
  id: string;
  result: {
    hex: string;
  };
}

export interface DummyKeypairResult {
  dummyPrivateKey: Uint8Array
  dummyPublicKey: Uint8Array,

  // for taproot transactions which are using schnorr signatures
  xOnlyDummyPublicKey: Uint8Array

  /**
   * "Legacy" Pay-to-Public-Key-Hash (P2PKH)
   */
  addressP2PKH: string,

  /**
   * Nested Segwit (P2SH-P2WPKH)
   */
  addressP2SH_P2WPKH: string,

  /**
   * Native Seqwit (P2WPKH)
   */
  addressP2WPKH: string,

  /**
   * TapRoot (P2TR)
   */
  addressP2TR: string
}

export interface CreateTransactionResult {
  tx: btc.Transaction,
  amountToRecipient: bigint, // 546: a mint creates this output
  singleInputAmount: bigint,
  changeAmount: bigint,
  finalTransactionFee: bigint
}

export interface SimulateTransactionResult extends CreateTransactionResult {
  vsize: number
}

/**
 * Trimmed shape of a mempool transaction as returned by electrs
 * (`/api/address/:addr/txs/mempool`). Only the fields the pendingMints
 * helper needs are declared — electrs returns more (vin, scriptpubkey
 * details, weight breakdowns), all ignored.
 */
export interface MempoolTx {
  txid: string;
  locktime: number;
  weight: number;
  fee: number;
  vout: Array<{
    scriptpubkey_address?: string;
    value: number;
  }>;
}

/**
 * A CAT-21 mint we've spotted in the mempool addressed to one of the
 * wallet's queried addresses. `seenAt` is the ISO timestamp of the
 * first poll that included this txid — stable across re-emissions in
 * the same polling session, so a UI can render "in mempool for 2m".
 */
export interface PendingMint {
  txid: string;
  vsize: number;
  fee: number;
  feeRate: number; // sat/vB, as `roundFeeRate` gives it
  recipientAddress: string; // vout[0].scriptpubkey_address
  seenAt: string; // ISO timestamp
}

/**
 * Shape of the mempool-framework `/api/v1/fees/precise` response
 * (api.ordpool.space serves it; `/api/v1/fees/recommended` has the same
 * shape with every tier rounded up to a whole sat/vB). Five tiers in sat/vB —
 * fastest within ~10 minutes, halfHour, hour, economy, and the
 * mempool minimum that would be accepted at all. The fee picker in
 * both consumers renders the three middle tiers as quick-pick
 * buttons. `minimumFee` is the mempool minimum at the time of the
 * answer; no SDK gate reads it (typed rates are checked against the
 * min relay fee), so a rate between the two is accepted here and refused
 * by the node as "mempool min fee not met" while the mempool is full.
 */
export interface RecommendedFees {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee: number;
  minimumFee: number;
}

/** One reading of the mempool for a set of addresses (`Cat21Service.pendingMints$`). */
export interface PendingMintsReading {
  /** The mints that wait. For an address that could not be read, those of its last reading. */
  mints: PendingMint[];
  /**
   * False when an address could not be read just now: then an empty list does
   * not say that nothing waits, and the page shows `PENDING_MINTS_INCOMPLETE_SENTENCE`.
   */
  complete: boolean;
}

/**
 * What every page says while a reading of the waiting mints is not complete:
 * in the place of "nothing waits" when the list is empty, once above the list
 * when it has entries, until the next complete reading.
 */
export const PENDING_MINTS_INCOMPLETE_SENTENCE =
  'We could not check your waiting mints just now, so this list may be out of date. We will ask again.';
