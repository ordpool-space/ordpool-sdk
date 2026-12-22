import { firstValueFrom, from } from 'rxjs';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { OrdinalsAddress, PaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { validateCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Cat21BidValidation } from '../cat21-bid/cat21-bid.types.js';
import { BroadcastOutcome, BroadcastPort } from './ports.js';
import { broadcastSigned } from './broadcast-spend.js';
import type { CatId } from './cat-id.js';
import {
  assertBidAcceptable,
  namedCoinContentOf,
  readBidAcceptContent,
  readCatUtxoForAccept,
  type BidNamesOrPreview,
  type CatUtxoContent,
  type CatUtxoContentPort,
} from './cat-utxo-content.js';
import type { AssetConsent, AssetConsentRequest } from './asset-consent.js';
import { assertCatUtxoConsented, type CatUtxoConsentContext } from './cat-utxo-consent.js';
import { flowTxOfPsbt, scriptHexOf } from './asset-consent-psbt.js';
import type { InscriptionId } from './inscription-id.js';

/**
 * Everything the accept-bid core needs. The SELLER accepts a buyer-built
 * bid PSBT: validate it against the seller's intent, sign input 0 (their
 * cat) with SIGHASH_ALL, broadcast. There is NO coin selection here — the buyer
 * already funded the bid — so this flow carries no UtxosPort/ContentScanPort.
 * It reads the cat UTXO itself (`CatUtxoContentPort`) and applies ord's accept
 * rule to it (`bidAcceptRefusal`): the seller names everything on it.
 */
export interface AcceptBidCoreParams {
  walletType: KnownOrdinalWalletType;
  network: Network;
  /** Seller's ordinals identity — the cat input 0 belongs to it. */
  ordinalsAddress: string;
  /** Seller's ordinals pubkey hex (input 0's taproot internal key). */
  ordinalsPublicKey: string;
  /** The buyer-signed bid PSBT. */
  bidPsbt: Uint8Array;
  /** The seller's cat UTXO the bid must spend at input 0. */
  expectedSellerUtxo: { txid: string; vout: number };
  /**
   * Every cat on the seller's UTXO, bonus cats included, by cat id (mint
   * txid), each once. With `expectedInscriptionIds` it is ord's repeatable
   * `--inscription`. The accept is refused when one repeats, when the UTXO
   * carries a cat not listed, or when a listed one is not on it.
   */
  expectedCatIds: readonly CatId[];
  /**
   * Every ord inscription on the seller's UTXO, by inscription id, each once,
   * refused the same way. A lockTime-21 reveal is a cat and an inscription:
   * its txid is in `expectedCatIds` and `<txid>i0` here.
   */
  expectedInscriptionIds: readonly InscriptionId[];
  /** Minimum acceptable net price in sats. */
  floorPriceSats: number;
  /** Where the seller must be paid (output 1). */
  expectedSellerPaymentAddress: PaymentAddress;
  /** Optional: verify the cat lands at the buyer's declared address (output 0). */
  expectedBuyerReceiveAddress?: OrdinalsAddress;
  /**
   * Confirmations of what the seller hands over beyond the names: runes,
   * items not named, content that could not be checked
   * (`AssetConsentRequest`, from a refusal's `consentRequest`). Omitted
   * means none: such a coin is refused, as ord's accept refuses it.
   */
  assetConsents?: ReadonlyArray<AssetConsent>;
}

/**
 * How what leaves the seller's coin is judged: the coin is input 0 of the
 * bid, the buyer is the counterparty, and only the seller's ordinals
 * address (the wallet the coin sits at) counts as home.
 */
export function acceptConsentContext(params: Pick<AcceptBidCoreParams, 'network' | 'ordinalsAddress' | 'bidPsbt' | 'expectedSellerUtxo'>): CatUtxoConsentContext {
  return {
    network: params.network,
    action: 'accept-bid',
    role: 'seller-utxo',
    outpoint: `${params.expectedSellerUtxo.txid}:${params.expectedSellerUtxo.vout}`,
    tx: flowTxOfPsbt(params.bidPsbt, params.network),
    inputIndex: 0,
    counterparty: 'buyer',
    ownScripts: new Set([scriptHexOf(params.ordinalsAddress, params.network)]),
  };
}

/**
 * Validate a bid against the seller's intent WITHOUT signing — the
 * preview the accept UI shows before the seller commits. Pure.
 */
export function validateBid(params: AcceptBidCoreParams): Cat21BidValidation {
  return validateCat21BidPsbt({
    psbt: params.bidPsbt,
    expectedSellerUtxo: params.expectedSellerUtxo,
    floorPriceSats: params.floorPriceSats,
    expectedSellerPaymentAddress: params.expectedSellerPaymentAddress,
    network: params.network,
    expectedBuyerReceiveAddress: params.expectedBuyerReceiveAddress,
  });
}

/**
 * The checks ord runs on the settled transaction after the seller's wallet
 * signed (`offer/accept.rs:125-154`), before anything is broadcast:
 *   - the same inputs, in the same order, as the bid;
 *   - the seller's input 0 now carries a signature ("seller input ... was not
 *     signed by wallet");
 *   - every buyer input still carries exactly the buyer's signature ("buyer
 *     input ... signature changed after signing").
 * Throws with the first mismatch.
 */
export function assertSettleMatchesBid(bidPsbt: Uint8Array, signedTxHex: string): void {
  const bid = btc.Transaction.fromPSBT(bidPsbt, { allowUnknownInputs: true });
  const settle = btc.Transaction.fromRaw(hex.decode(signedTxHex), { allowUnknownInputs: true, allowUnknownOutputs: true });
  if (settle.inputsLength !== bid.inputsLength) {
    throw new Error(`Settle refused: ${settle.inputsLength} inputs, the bid has ${bid.inputsLength}`);
  }
  for (let i = 0; i < bid.inputsLength; i++) {
    const want = bid.getInput(i);
    const got = settle.getInput(i);
    if (!want.txid || !got.txid || hex.encode(want.txid) !== hex.encode(got.txid) || want.index !== got.index) {
      throw new Error(`Settle refused: input ${i} spends a different outpoint than the bid`);
    }
  }
  const seller = settle.getInput(0);
  const sellerSigned = (seller.finalScriptWitness?.length ?? 0) > 0 || (seller.finalScriptSig?.length ?? 0) > 0;
  if (!sellerSigned) throw new Error('Settle refused: the seller input was not signed by the wallet');
  for (let i = 1; i < bid.inputsLength; i++) {
    const before = buyerSignature(bid.getInput(i));
    const after = finalSignature(settle.getInput(i));
    if (!before || !after || hex.encode(before) !== hex.encode(after)) {
      throw new Error(`Settle refused: the buyer input ${i} signature changed after signing`);
    }
  }
}

type TxInput = ReturnType<btc.Transaction['getInput']>;

/** The buyer's signature on a bid input: from a finalized input, a taproot key-path signature, or an ECDSA partial signature. */
function buyerSignature(input: TxInput): Uint8Array | undefined {
  return finalSignature(input) ?? input.tapKeySig ?? input.partialSig?.[0]?.[1];
}

/**
 * The signature of a finalized input: the first witness item for a segwit or
 * taproot spend (P2WPKH, P2SH-P2WPKH, P2TR key path), else the first push of
 * the scriptSig for a legacy spend (P2PKH `<sig> <pubkey>`), which carries no
 * witness at all.
 */
function finalSignature(input: TxInput): Uint8Array | undefined {
  if (input.finalScriptWitness && input.finalScriptWitness.length > 0) return input.finalScriptWitness[0];
  if (!input.finalScriptSig || input.finalScriptSig.length === 0) return undefined;
  const first = btc.Script.decode(input.finalScriptSig)[0];
  return first instanceof Uint8Array ? first : undefined;
}

/**
 * What the seller would hand over: every cat and ord inscription on the
 * seller's UTXO, wherever on it each sits.
 *
 * The two name lists are required, so no caller gets the coin's content by
 * forgetting the names. With the names, the whole bid rule applies
 * (`assertBidAcceptable`) and anything not named, missing, repeated or
 * away from offset 0 throws `CatUtxoRefusedError`. With both `null` the read
 * only lists the coin for a person or agent to name: it throws on
 * what needs no names (unknown content, runes, nothing on it) and decides
 * nothing else. `acceptBid` always applies the whole rule.
 *
 * `action` is what the seller is doing, accepting a bid or listing the cat
 * (`ask`): a spent coin is told in the words of that action.
 */
export function readBidCatUtxo(
  params: Pick<AcceptBidCoreParams, 'expectedSellerUtxo'> & BidNamesOrPreview,
  port: CatUtxoContentPort,
  action: 'accept' | 'ask',
): Promise<CatUtxoContent> {
  const { txid, vout } = params.expectedSellerUtxo;
  const outpoint = `${txid}:${vout}`;
  const names = namedCoinContentOf(params);
  return names === null
    ? readBidAcceptContent(port, outpoint, action)
    : assertBidAcceptable(port, outpoint, names, action);
}

/**
 * Accept a bid end-to-end: validate → sign the seller's cat input 0 →
 * broadcast the settled tx. Throws with the validator's reason when the PSBT
 * doesn't match the seller's intent (never signs a mismatched bid).
 * `promptForSignedPsbt` is the watch-only signing bridge (Promise form).
 */
export async function acceptBid(
  params: AcceptBidCoreParams,
  ports: {
    broadcast: BroadcastPort;
    catUtxoContent: CatUtxoContentPort;
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>;
  },
): Promise<BroadcastOutcome & { catUtxoContent: CatUtxoContent; assetConsentRequest: AssetConsentRequest | null }> {
  const validation = validateBid(params);
  if (validation.ok !== true) {
    const detail = validation.detail ? ` — ${validation.detail}` : '';
    throw new Error(`Bid rejected: ${validation.reason}${detail}`);
  }
  const { txid, vout } = params.expectedSellerUtxo;
  const read = await readCatUtxoForAccept(ports.catUtxoContent, `${txid}:${vout}`, {
    catIds: params.expectedCatIds,
    inscriptionIds: params.expectedInscriptionIds,
  });
  const assetConsentRequest = assertCatUtxoConsented(read, acceptConsentContext(params), params.assetConsents);
  const catUtxoContent = read.content;

  const signer = findSignerOrThrow(params.walletType);
  const prompt = ports.promptForSignedPsbt;
  // signBidAccept only surfaces the txid; capture the broadcast channel here.
  let channel: BroadcastOutcome['channel'] = 'mempool';
  const { txId } = await firstValueFrom(
    signer.signBidAccept({
      psbtBytes: params.bidPsbt,
      ordinalsAddress: params.ordinalsAddress,
      ordinalsPublicKey: params.ordinalsPublicKey,
      network: params.network,
      broadcast: (txHex) =>
        from(
          Promise.resolve().then(() => assertSettleMatchesBid(params.bidPsbt, txHex)).then(() => broadcastSigned(ports.broadcast, txHex)).then((r) => {
            channel = r.channel;
            return r.txid;
          }),
        ),
      promptForSignedPsbt: prompt ? (unsigned) => from(prompt(unsigned)) : undefined,
    }),
  );
  return { txid: txId, channel, catUtxoContent, assetConsentRequest };
}
