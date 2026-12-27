import { firstValueFrom, from } from 'rxjs';

import { findSignerOrThrow } from '../wallet/signers/index.js';
import { BroadcastOutcome, BroadcastPort } from './ports.js';
import { broadcastSigned } from './broadcast-spend.js';
import { assertCatCoinUnspent, readCatUtxoForAccept, type CatUtxoContent, type CatUtxoContentPort } from './cat-utxo-content.js';
import type { AssetConsentRequest } from './asset-consent.js';
import { landingInfoFields, type LandingInfoFields } from './asset-names.js';
import { assertCatUtxoConsented, catUtxoStayInfo } from './cat-utxo-consent.js';
import { acceptConsentContext, assertSellerCoinValue, assertSettleMatchesBid, validateBid, type AcceptBidCoreParams } from './accept-bid-checks.js';

export * from './accept-bid-checks.js';

/**
 * Accept a bid end-to-end: validate → read the seller's coin → sign the seller's cat input 0 →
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
    /** Called right before the wallet is asked to sign. An error until then says that it was not asked. */
    onWalletAsked?: () => void;
  },
): Promise<BroadcastOutcome & LandingInfoFields & { catUtxoContent: CatUtxoContent; assetConsentRequest: AssetConsentRequest | null }> {
  const validation = validateBid(params);
  if (validation.ok !== true) {
    const detail = validation.detail ? ` — ${validation.detail}` : '';
    throw new Error(`Bid rejected: ${validation.reason}${detail}`);
  }
  const { txid, vout } = params.expectedSellerUtxo;
  assertCatCoinUnspent(`${txid}:${vout}`, 'accept');
  const read = await readCatUtxoForAccept(ports.catUtxoContent, `${txid}:${vout}`, {
    catIds: params.expectedCatIds,
    inscriptionIds: params.expectedInscriptionIds,
  });
  assertSellerCoinValue(params, read.content);
  const context = acceptConsentContext(params);
  const assetConsentRequest = assertCatUtxoConsented(read, context, params.assetConsents);
  const stays = landingInfoFields(catUtxoStayInfo(read.content, context));
  const catUtxoContent = read.content;

  // The page may have sent the cat elsewhere while its coin was read.
  assertCatCoinUnspent(`${txid}:${vout}`, 'accept');
  const signer = findSignerOrThrow(params.walletType);
  const prompt = ports.promptForSignedPsbt;
  // signBidAccept only surfaces the txid; capture the broadcast channel here.
  let channel: BroadcastOutcome['channel'] = 'mempool';
  ports.onWalletAsked?.();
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
  return { txid: txId, channel, catUtxoContent, assetConsentRequest, ...stays };
}
