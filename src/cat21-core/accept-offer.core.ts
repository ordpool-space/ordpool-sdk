import { firstValueFrom, from } from 'rxjs';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { OrdinalsAddress, PaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { validateCat21BuyOfferPsbt } from '../cat21-offer/cat21-offer.helper.js';
import { Cat21OfferValidation } from '../cat21-offer/cat21-offer.types.js';
import { BroadcastOutcome, BroadcastPort } from './ports.js';
import { broadcastSigned } from './broadcast-spend.js';
import { assertOfferAcceptable, readOfferAcceptContent, type CatUtxoContent, type CatUtxoContentPort } from './cat-utxo-content.js';

/**
 * Everything the accept-offer core needs. The SELLER accepts a buyer-built
 * buy-offer PSBT: validate it against the seller's intent, sign input 0 (their
 * cat) with SIGHASH_ALL, broadcast. There is NO coin selection here — the buyer
 * already funded the offer — so this flow carries no UtxosPort/ContentScanPort.
 * It reads the cat UTXO itself (`CatUtxoContentPort`) and applies ord's accept
 * rule to it (`offerAcceptRefusal`): the seller names everything on it.
 */
export interface AcceptOfferCoreParams {
  walletType: KnownOrdinalWalletType;
  network: Network;
  /** Seller's ordinals identity — the cat input 0 belongs to it. */
  ordinalsAddress: string;
  /** Seller's ordinals pubkey hex (input 0's taproot internal key). */
  ordinalsPublicKey: string;
  /** The buyer-signed buy-offer PSBT. */
  offerPsbt: Uint8Array;
  /** The seller's cat UTXO the offer must spend at input 0. */
  expectedSellerUtxo: { txid: string; vout: number };
  /**
   * ord's repeatable `--inscription`: the id of every cat (its cat21-ord
   * inscription id) and every ord inscription on the seller's UTXO, including
   * a bonus cat on the cat's sat, each id once (`canonicalInscriptionIds`: a
   * lockTime-21 reveal is a cat and an ord inscription under one id). The
   * accept is refused when one repeats, when
   * the UTXO carries one not listed, or when a listed one is not on it.
   */
  expectedInscriptionIds: readonly string[];
  /** Minimum acceptable net price in sats. */
  floorPriceSats: number;
  /** Where the seller must be paid (output 1). */
  expectedSellerPaymentAddress: PaymentAddress;
  /** Optional: verify the cat lands at the buyer's declared address (output 0). */
  expectedBuyerReceiveAddress?: OrdinalsAddress;
}

/**
 * Validate a buy-offer against the seller's intent WITHOUT signing — the
 * preview the accept UI shows before the seller commits. Pure.
 */
export function validateOffer(params: AcceptOfferCoreParams): Cat21OfferValidation {
  return validateCat21BuyOfferPsbt({
    psbt: params.offerPsbt,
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
 *   - the same inputs, in the same order, as the offer;
 *   - the seller's input 0 now carries a signature ("seller input ... was not
 *     signed by wallet");
 *   - every buyer input still carries exactly the buyer's signature ("buyer
 *     input ... signature changed after signing").
 * Throws with the first mismatch.
 */
export function assertSettleMatchesOffer(offerPsbt: Uint8Array, signedTxHex: string): void {
  const offer = btc.Transaction.fromPSBT(offerPsbt, { allowUnknownInputs: true });
  const settle = btc.Transaction.fromRaw(hex.decode(signedTxHex), { allowUnknownInputs: true, allowUnknownOutputs: true });
  if (settle.inputsLength !== offer.inputsLength) {
    throw new Error(`Settle refused: ${settle.inputsLength} inputs, the offer has ${offer.inputsLength}`);
  }
  for (let i = 0; i < offer.inputsLength; i++) {
    const want = offer.getInput(i);
    const got = settle.getInput(i);
    if (!want.txid || !got.txid || hex.encode(want.txid) !== hex.encode(got.txid) || want.index !== got.index) {
      throw new Error(`Settle refused: input ${i} spends a different outpoint than the offer`);
    }
  }
  const seller = settle.getInput(0);
  const sellerSigned = (seller.finalScriptWitness?.length ?? 0) > 0 || (seller.finalScriptSig?.length ?? 0) > 0;
  if (!sellerSigned) throw new Error('Settle refused: the seller input was not signed by the wallet');
  for (let i = 1; i < offer.inputsLength; i++) {
    const before = buyerSignature(offer.getInput(i));
    const after = finalSignature(settle.getInput(i));
    if (!before || !after || hex.encode(before) !== hex.encode(after)) {
      throw new Error(`Settle refused: the buyer input ${i} signature changed after signing`);
    }
  }
}

type TxInput = ReturnType<btc.Transaction['getInput']>;

/** The buyer's signature on an offer input: from a finalized input, a taproot key-path signature, or an ECDSA partial signature. */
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
 * `expectedInscriptionIds` is required, so no caller gets the listing by
 * forgetting the names. With the names, the whole offer rule applies
 * (`assertOfferAcceptable`) and anything not named, missing, repeated or
 * away from offset 0 throws `CatUtxoRefusedError`. With an explicit `null`
 * the read only lists the coin for a person or agent to name: it throws on
 * what needs no names (unknown content, runes, nothing on it) and decides
 * nothing else. `acceptOffer` always applies the whole rule.
 */
export function readOfferCatUtxo(
  params: Pick<AcceptOfferCoreParams, 'expectedSellerUtxo'> & { expectedInscriptionIds: readonly string[] | null },
  port: CatUtxoContentPort,
): Promise<CatUtxoContent> {
  const { txid, vout } = params.expectedSellerUtxo;
  const outpoint = `${txid}:${vout}`;
  return params.expectedInscriptionIds === null
    ? readOfferAcceptContent(port, outpoint)
    : assertOfferAcceptable(port, outpoint, params.expectedInscriptionIds);
}

/**
 * Accept a buy-offer end-to-end: validate → sign the seller's cat input 0 →
 * broadcast the settled tx. Throws with the validator's reason when the PSBT
 * doesn't match the seller's intent (never signs a mismatched offer).
 * `promptForSignedPsbt` is the watch-only signing bridge (Promise form).
 */
export async function acceptOffer(
  params: AcceptOfferCoreParams,
  ports: {
    broadcast: BroadcastPort;
    catUtxoContent: CatUtxoContentPort;
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>;
  },
): Promise<BroadcastOutcome & { catUtxoContent: CatUtxoContent }> {
  const validation = validateOffer(params);
  if (validation.ok !== true) {
    const detail = validation.detail ? ` — ${validation.detail}` : '';
    throw new Error(`Offer rejected: ${validation.reason}${detail}`);
  }
  const { txid, vout } = params.expectedSellerUtxo;
  const catUtxoContent = await assertOfferAcceptable(ports.catUtxoContent, `${txid}:${vout}`, params.expectedInscriptionIds);

  const signer = findSignerOrThrow(params.walletType);
  const prompt = ports.promptForSignedPsbt;
  // signOfferAccept only surfaces the txid; capture the broadcast channel here.
  let channel: BroadcastOutcome['channel'] = 'mempool';
  const { txId } = await firstValueFrom(
    signer.signOfferAccept({
      psbtBytes: params.offerPsbt,
      ordinalsAddress: params.ordinalsAddress,
      ordinalsPublicKey: params.ordinalsPublicKey,
      network: params.network,
      broadcast: (txHex) =>
        from(
          Promise.resolve().then(() => assertSettleMatchesOffer(params.offerPsbt, txHex)).then(() => broadcastSigned(ports.broadcast, txHex)).then((r) => {
            channel = r.channel;
            return r.txid;
          }),
        ),
      promptForSignedPsbt: prompt ? (unsigned) => from(prompt(unsigned)) : undefined,
    }),
  );
  return { txid: txId, channel, catUtxoContent };
}
