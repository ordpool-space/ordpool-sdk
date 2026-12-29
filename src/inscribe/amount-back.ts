/**
 * What a person sees before the amount set aside for an inscribe goes back to
 * their wallet, and what they have to confirm. An amount with nothing on it
 * goes to the address that paid. With a cat, an inscription or any other asset
 * on it, all of it goes to the ordinals address, where the wallet keeps those.
 *
 * The coin holds sats of the coin that paid, so an asset of that one can be on
 * it. The transaction has one input and one output: the first sats arrive, and
 * the fee comes off the end. An asset in front stays the person's own; one at
 * the end would go to the miner, which only a confirmation by name allows.
 * What could not be read is never sent.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { consentGiven, consentStaleOf, type AssetConsent, type AssetConsentRequest } from '../cat21-core/asset-consent.js';
import { inFull } from '../cat21-core/asset-names.js';
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort } from '../cat21-core/ports.js';
import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE } from '../cat21-fee/min-relay-fee.js';
import type { HistoryNodePorts } from '../history/check-history-entry.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import { readWalletHistory, type InscribeHistoryEntry } from '../history/wallet-history.js';
import type { Network } from '../network.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { inscribeConsentRequest, readActionInputs, type InscribeFlow, type InscribeLeaving } from './inscribe-asset-consent.js';
import { SetAside, amountLeftBy, type AmountReturn, type InscribedPair, type SetAsideCoin } from './set-aside.js';

/** How the content of a coin is read: the two ports every inscribe has. */
export interface CoinReader {
  scan: ContentScanPort;
  catUtxoContent: CatUtxoContentPort;
}

/**
 * Only the two readers: what a list of the page holds must not lead to the
 * storage with the keys. Each is taken from `deps` when a coin is read, so one
 * that cannot be had fails that reading and nothing before it.
 */
export const coinReaderOf = (deps: CoinReader): CoinReader => ({
  get scan() { return deps.scan; },
  get catUtxoContent() { return deps.catUtxoContent; },
});

/**
 * The way back of the amount of one inscribe: finds it, signs for it and stores
 * what it signed. A page holds this in its list, so the key and the storage are
 * in private fields.
 */
export class WayBack {
  readonly #setAside: SetAside;
  readonly #storage: WalletHistoryStorage;

  constructor(
    setAside: SetAside,
    storage: WalletHistoryStorage,
    private readonly to: { readonly paymentAddress: string; readonly ordinalsAddress: string; readonly network: Network },
    private readonly reader: CoinReader | null,
  ) {
    this.#setAside = setAside;
    this.#storage = storage;
  }

  /** Of a stored entry. Null without a key or one of the two addresses, and when the key does not fit its second transaction. */
  static ofEntry({ oneTimeKey, reveal, payer: paymentAddress, ordinalsAddress }: InscribeHistoryEntry, storage: WalletHistoryStorage, network: Network, reader: CoinReader | null): WayBack | null {
    const setAside = oneTimeKey === undefined || reveal.hex === null ? null : SetAside.of(oneTimeKey, reveal.hex);
    if (setAside === null || paymentAddress === null || ordinalsAddress === undefined) return null;
    return new WayBack(setAside, storage, { paymentAddress, ordinalsAddress, network }, reader);
  }

  /** See `amountLeftBy`. */
  leftBy(pair: InscribedPair, node: Pick<HistoryNodePorts, 'spenderOf' | 'txHex'>): Promise<SetAsideCoin | null> {
    return amountLeftBy(this.#setAside, pair, node);
  }

  /**
   * Reads the coin, chooses the address by what is on it, and signs for that
   * one. Blocked when the fee would leave less than an output there may hold.
   * What could not be read is not signed for. Never rejects.
   */
  async offer(coin: SetAsideCoin, feeRatePerVbyte: number): Promise<AmountBackOffer> {
    const { paymentAddress, ordinalsAddress, network } = this.to;
    try {
      const leaving = await readAsset(coin, this.reader);
      const backAt = (rate: number) => this.#setAside.returnTo(leaving === null ? paymentAddress : ordinalsAddress, coin, rate, network);
      const back = backAt(feeRatePerVbyte);
      if (back !== null) return { back, preview: previewOf(back, leaving, network) };
      return blockedOffer(backAt(BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE) === null ? 'too-small' : 'fee', `at ${feeRatePerVbyte} sat/vB less than the dust limit would arrive`);
    } catch (err) {
      return blockedOffer('unread', errorMessage(err));
    }
  }

  /** Adds it to the stored entry of the inscribe, so a later page follows it too; null takes it out. Rejects when there is no entry to add it to or it cannot be stored. */
  async keep(commitTxid: string, back: AmountReturn | null): Promise<void> {
    const entry = readWalletHistory(await this.#storage.load()).find((e) => e.kind === 'inscribe' && e.commit.txid === commitTxid);
    if (entry?.kind !== 'inscribe') {
      if (back === null) return;
      throw new Error(`the history does not hold ${commitTxid}`);
    }
    await recordWalletHistory(this.#storage, { ...entry, amountBack: back === null ? undefined : { txid: back.txid, hex: back.hex } });
  }
}

export const AMOUNT_BACK_UNREAD = 'This coin could not be read, so it cannot be moved safely. Try again.';
export const AMOUNT_BACK_FEE_TOO_HIGH = 'The fee is too high for this amount. Lower the fee rate and try again.';
export const AMOUNT_BACK_TOO_SMALL = 'This amount is too small to send back, even at the lowest fee rate.';

/**
 * Why the amount cannot be sent now:
 * - `unread`: what is on the coin could not be read, so ask again after a while;
 * - `fee`: only a lower fee rate helps;
 * - `too-small`: no fee rate the network takes helps.
 */
export type AmountBackBlock = 'unread' | 'fee' | 'too-small';

const BLOCKED: Record<AmountBackBlock, string> = { unread: AMOUNT_BACK_UNREAD, fee: AMOUNT_BACK_FEE_TOO_HIGH, 'too-small': AMOUNT_BACK_TOO_SMALL };

const blockedOffer = (blockedBy: AmountBackBlock, lastError: string): AmountBackOffer =>
  ({ back: null, preview: { amountSats: null, feeSats: null, address: null, assetConsentRequest: null, blocked: BLOCKED[blockedBy], blockedBy, lastError } });

/** The way back as a page shows it before the click. */
export type AmountBackPreview = {
  /** What arrives, and at which address of the wallet. */
  readonly amountSats: number;
  readonly feeSats: number;
  readonly address: string;
  /** What has to be confirmed because it would go to the miner. Null when nothing would. */
  readonly assetConsentRequest: AssetConsentRequest | null;
  readonly blocked: null;
  readonly blockedBy: null;
  readonly lastError: null;
} | {
  /** Nothing is signed while it is blocked, so there is nothing to show. */
  readonly amountSats: null;
  readonly feeSats: null;
  readonly address: null;
  readonly assetConsentRequest: null;
  /** Why it cannot be sent now, in words for the person. */
  readonly blocked: string;
  readonly blockedBy: AmountBackBlock;
  /** The same in more detail. For a log, not for the page. */
  readonly lastError: string;
};

/** The signed way back and what a page shows of it. Nothing is signed while it is blocked. */
export type AmountBackOffer =
  | { readonly back: AmountReturn; readonly preview: Extract<AmountBackPreview, { blocked: null }> }
  | { readonly back: null; readonly preview: Extract<AmountBackPreview, { blocked: string }> };

/** What is on the coin, null when nothing is. Rejects when that is not surely known. */
async function readAsset({ txid, vout }: SetAsideCoin, reader: CoinReader | null): Promise<InscribeLeaving | null> {
  if (reader === null) throw new Error('no reader for the content of coins');
  // As for a padding coin: nothing new lands on it, so everything on it counts.
  const { leavings: [leaving] } = await readActionInputs(reader.scan, reader.catUtxoContent, [{ role: 'padding', txid, vout, offset: -1 }]);
  if (leaving?.unchecked) throw leaving.refusal;
  return leaving ?? null;
}

function previewOf(back: AmountReturn, leaving: InscribeLeaving | null, network: Network): Extract<AmountBackPreview, { blocked: null }> {
  const { amountSats, feeSats, address } = back;
  const shown = { amountSats, feeSats, address, blocked: null, blockedBy: null, lastError: null };
  if (leaving === null) return { ...shown, assetConsentRequest: null };
  const { flow, ownScripts } = flowOf(back);
  const request = inscribeConsentRequest(leaving, flow, { network, action: 'inscribe', ownScripts, otherScripts: new Set() });
  if (request === 'underivable') throw leaving.refusal;
  return { ...shown, assetConsentRequest: request };
}

/** The one input and the one output, which is the person's own. */
function flowOf({ hex: signedHex, coin, address }: AmountReturn): { flow: InscribeFlow; ownScripts: ReadonlySet<string> } {
  const { script, amount } = btc.Transaction.fromRaw(hex.decode(signedHex), { allowUnknownOutputs: true }).getOutput(0);
  if (!script || amount === undefined) throw new Error('the way back has one output');
  const own = hex.encode(script);
  return {
    flow: {
      chain: [{ tx: { inputValues: [BigInt(coin.value)], outputs: [{ value: amount, script: own, address }] }, next: null }],
      inputAt: (outpoint) => (outpoint === `${coin.txid}:${coin.vout}` ? { step: 0, inputIndex: 0 } : null),
    },
    ownScripts: new Set([own]),
  };
}

/** Why the way back may not be sent with these confirmations, in words for the person. Null when it may. */
export function amountBackRefusal({ blocked, assetConsentRequest: request }: AmountBackPreview, consents: readonly AssetConsent[]): string | null {
  if (blocked !== null) return blocked;
  if (request === null || consentGiven(request, consents)) return null;
  return consentStaleOf([request], consents)?.userMessage ?? request.statementDetails.map(inFull).join(' ');
}
