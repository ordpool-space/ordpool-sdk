/**
 * What a person sees before the amount set aside for an inscribe goes back to
 * the address that paid for it, and what they have to confirm.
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
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort } from '../cat21-core/ports.js';
import type { HistoryNodePorts } from '../history/check-history-entry.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import { readWalletHistory, type InscribeHistoryEntry } from '../history/wallet-history.js';
import type { Network } from '../network.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { inscribeConsentRequest, readActionInputs, type InscribeFlow } from './inscribe-asset-consent.js';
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
    private readonly to: { readonly payer: string; readonly network: Network },
    private readonly reader: CoinReader | null,
  ) {
    this.#setAside = setAside;
    this.#storage = storage;
  }

  /** Of a stored entry. Null without a key, and when the key does not fit its second transaction. */
  static ofEntry({ oneTimeKey, reveal, payer }: InscribeHistoryEntry, storage: WalletHistoryStorage, network: Network, reader: CoinReader | null): WayBack | null {
    const setAside = oneTimeKey === undefined || reveal.hex === null ? null : SetAside.of(oneTimeKey, reveal.hex);
    return setAside === null || payer === null ? null : new WayBack(setAside, storage, { payer, network }, reader);
  }

  /** See `amountLeftBy`. */
  leftBy(pair: InscribedPair, node: Pick<HistoryNodePorts, 'spenderOf' | 'txHex'>): Promise<SetAsideCoin | null> {
    return amountLeftBy(this.#setAside, pair, node);
  }

  make(coin: SetAsideCoin, feeRatePerVbyte: number): AmountReturn | null {
    return this.#setAside.returnTo(this.to.payer, coin, feeRatePerVbyte, this.to.network);
  }

  preview(back: AmountReturn): Promise<AmountBackPreview> {
    return previewAmountBack(back, this.to.network, this.reader);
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

/** The way back as a page shows it before the click. */
export interface AmountBackPreview {
  /** What arrives, and at which address. */
  readonly amountSats: number;
  readonly feeSats: number;
  readonly address: string;
  /** What has to be confirmed because it would go to the miner. Null when nothing would. */
  readonly assetConsentRequest: AssetConsentRequest | null;
  /** Why it cannot be sent now, in words for the person. Null when it can. */
  readonly blocked: string | null;
  /** Why the coin could not be read. For a log, not for the page. */
  readonly lastError: string | null;
}

/** Reads the coin and says what the way back would do with what is on it. Never rejects. */
export async function previewAmountBack(back: AmountReturn, network: Network, reader: CoinReader | null): Promise<AmountBackPreview> {
  const shown = { amountSats: back.amountSats, feeSats: back.feeSats, address: back.address };
  const blocked = (why: string): AmountBackPreview => ({ ...shown, assetConsentRequest: null, blocked: AMOUNT_BACK_UNREAD, lastError: why });
  if (reader === null) return blocked('no reader for the content of coins');
  const { txid, vout } = back.coin;
  try {
    // As for a padding coin: nothing new lands on it, so everything on it counts.
    const { leavings: [leaving] } = await readActionInputs(reader.scan, reader.catUtxoContent, [{ role: 'padding', txid, vout, offset: -1 }]);
    if (leaving === undefined) return { ...shown, assetConsentRequest: null, blocked: null, lastError: null };
    if (leaving.unchecked) return blocked(leaving.refusal.message);
    const { flow, ownScripts } = flowOf(back);
    const request = inscribeConsentRequest(leaving, flow, { network, action: 'inscribe', ownScripts, otherScripts: new Set() });
    return request === 'underivable' ? blocked(leaving.refusal.message) : { ...shown, assetConsentRequest: request, blocked: null, lastError: null };
  } catch (err) {
    return blocked(errorMessage(err));
  }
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
  return consentStaleOf([request], consents)?.userMessage ?? request.statements.join(' ');
}
