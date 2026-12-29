/**
 * What this page sent, or may have sent, and somebody still has to look after.
 *
 * One object per loaded page, created by the page and given to every flow on
 * it. Changing the wallet, the view or the form leaves it alone: an entry goes
 * when the person closes it. The node is asked here, once for the whole page,
 * and only while something is open and the page is visible.
 */
import { BROADCAST_OUTCOME_UNKNOWN_LEAD } from '../cat21-broadcast/broadcast-leads.js';
import { describeTxFailure, previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { scriptOnNetwork } from '../cat21-core/own-spends.js';
import { coinByCoin } from '../cat21-core/slots.js';
import type { AssetConsent } from '../cat21-core/asset-consent.js';
import { WayBack, amountBackRefusal, type AmountBackBlock, type AmountBackOffer, type AmountBackPreview, type CoinReader } from '../inscribe/amount-back.js';
import type { Network } from '../network.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { remakerOfEntry, type RevealRemaker } from '../inscribe/reveal-remaker.js';
import type { AmountReturn, SetAsideCoin } from '../inscribe/set-aside.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { coinsOf, isDeep, sendReveal, type HistoryNodePorts } from './check-history-entry.js';
import { shortenIdentifier } from '../format/short-id.js';
import { sentTx } from './one-send.js';
import { isSettledEntry, readWalletHistory, type HistoryTx, type WalletHistoryEntry } from './wallet-history.js';
import { loadWalletHistory, type WalletHistoryStores } from './wallet-history-store.js';

export type OpenSendAction = 'mint' | 'transfer' | 'accept' | 'inscribe';

/**
 * - `unclear`: nobody can say yet whether it went out;
 * - `sent`: the node knows it, for an inscribe both transactions;
 * - `replaced`: another transaction in a block spent its coin. An inscribe can
 *   still have its amount to get back (`OpenSend.amountBack`).
 */
export type OpenSendState = 'unclear' | 'sent' | 'replaced';

/** One entry as a page shows it. */
export interface OpenSend {
  readonly id: string;
  readonly action: OpenSendAction;
  readonly state: OpenSendState;
  /** What to tell the person now. */
  readonly sentence: string;
  /** The code of the failure it began with, null when it began with a success. */
  readonly failureCode: string | null;
  readonly network: Network;
  /** The address that paid. The entry is shown whichever account is connected, so it is shown with it. */
  readonly sendingAddress: string | null;
  /** The coins it spends, `<txid>:<vout>`. A page compares them before it lets the same coin or cat go again. */
  readonly coins: readonly string[];
  /** The transaction, for an inscribe the first of the two. Null when it is not known. */
  readonly txid: string | null;
  /**
   * The first transactions of this inscribe that `txid` took the place of, oldest
   * first; empty until the wallet replaced one. A page that kept the id of its
   * payment finds the entry by either.
   */
  readonly replacedTxids: readonly string[];
  /**
   * The second transaction of an inscribe. `onlyCopy` is the signed transaction
   * while this page holds the only copy of it: to be offered for copying, and
   * asked about before the entry is closed (`ONLY_COPY_QUESTION`).
   */
  readonly second: { readonly txid: string; readonly onlyCopy: string | null } | null;
  /** While the first transaction of an inscribe waits for its block: `KEEP_FIRST_FEE`, or `FEE_RAISED_KEEP_PAGE` once this page made the second one again. Otherwise null, also while another transaction spends its coin. */
  readonly feeWarning: string | null;
  /**
   * This inscription is impossible for good and its amount is still there
   * (`amountLeftBy`): `offered` until the person takes the amount
   * back (`previewAmountBack`, `getAmountBack`), then `sent`, and `txid` is the
   * transaction that brings it, sent again by itself while the node does not
   * know it. Null on every other entry.
   */
  readonly amountBack: 'offered' | 'sent' | null;
  /** Why the last question had no readable answer, or why the node refused the second transaction. For a log, not for the page. */
  readonly lastError: string | null;
}

export const OPEN_SEND_SENT = 'Your transaction was sent.';
export const OPEN_SEND_REPLACED =
  'This transaction can no longer go through: another transaction spent the same coin. If you raised the fee in your wallet, that one counts instead. Check your wallet before you try again.';
export const OPEN_INSCRIBE_REPLACED =
  'This inscription can no longer go through: another transaction spent the same coin. If you raised the fee in your wallet, your payment may have gone out without the inscription. Check your wallet before you try again.';
export const OPEN_INSCRIBE_REMADE =
  'The first transaction was replaced by one with a higher fee, so the second one was made again and sent. Your inscription is on its way.';
export const KEEP_FIRST_FEE =
  'Don’t raise the fee of the first transaction in your wallet: the inscription may not go through any more. You could then get back the sats set aside for it, minus a fee, but only in this browser.';
/** In place of `KEEP_FIRST_FEE` once the second transaction was made again and sent: the page does that another time while it is open, and when it is opened again with its history. */
export const FEE_RAISED_KEEP_PAGE =
  'If you raise the fee again, keep this page open until your inscription is in a block, or open it again in this browser. Otherwise the inscription may not go through.';
/** With the button `GET_AMOUNT_BACK`. */
export const OPEN_INSCRIBE_AMOUNT_LEFT =
  'This inscription can no longer go through. You can get the amount back.';
export const GET_AMOUNT_BACK = 'Get the amount back';
export const AMOUNT_BACK_SENT = 'The amount is on its way back to your wallet.';

/** A label with an identifier: a page shows `label` and `short`, has `full` in the tooltip, and may link `short`. */
export interface IdentifierLine {
  readonly label: string;
  readonly short: string;
  readonly full: string;
}
/** Where the amount goes, beside `GET_AMOUNT_BACK`. The address is the wallet's own and nobody types it, so the short form is enough. */
export const amountBackToLine = (address: string): IdentifierLine => ({ label: 'To', short: shortenIdentifier(address), full: address });
/** The transaction that brings it, beside `AMOUNT_BACK_SENT`. */
export const amountBackTransactionLine = (txid: string): IdentifierLine => ({ label: 'Transaction', short: shortenIdentifier(txid), full: txid });

/** Before the same content is inscribed again while `openInscribes` is not empty: the warning, and the label of its checkbox. */
export const REPEAT_INSCRIBE = {
  file: { warning: 'Your last inscription of this file may have been sent. If you inscribe it again now, you could pay twice.', confirm: 'Inscribe it again anyway' },
  files: { warning: 'Your last inscription of these files may have been sent. If you inscribe them again now, you could pay twice.', confirm: 'Inscribe them again anyway' },
  cube: { warning: 'Your last mint of this cube may have been sent. If you mint it again now, you could pay twice.', confirm: 'Mint it again anyway' },
} as const;
/** Asked before the entry with the only copy is closed. */
export const ONLY_COPY_QUESTION = {
  question: 'This page holds the only copy of the second transaction. If you close this, you can’t send it any more.',
  keep: 'Keep it',
  close: 'Close anyway',
} as const;

export type { AmountBackBlock, AmountBackPreview };
export { AMOUNT_BACK_FEE_TOO_HIGH, AMOUNT_BACK_TOO_SMALL, AMOUNT_BACK_UNREAD } from '../inscribe/amount-back.js';

/** What the object asks a node. `esploraHistoryNode` implements it. */
export type OpenSendsNode = Pick<HistoryNodePorts, 'txStatus' | 'spenderOf' | 'txHex' | 'sendTransaction' | 'blockHeightOf' | 'tipHeight'>;

/** The first question about an entry comes this long after it, each further one after twice the time, up to `ASK_MAX_MS`. */
export const ASK_FIRST_MS = 15_000;
export const ASK_MAX_MS = 240_000;
/** Between two entries the page waits at least this long. */
export const ASK_GAP_MS = 5_000;
/** A sent transaction counts as unclear again after two answers that the node does not know it, this far apart. */
export const SENT_GONE_MS = 60_000;

/** What a flow reports. */
export interface NewOpenSend {
  action: OpenSendAction;
  state: 'unclear' | 'sent';
  /** The sentence of the failure, and its code. */
  sentence?: string;
  failureCode?: string;
  network: Network;
  sendingAddress: string | null;
  coins: readonly string[];
  /** Null while it is not known: a signature that is still to come can be part of it. */
  txid: string | null;
  /** Whether no other signature can give the transaction another id. Without that a spent coin says nothing: the same payment may be out under another id. */
  isTxidFixed: boolean;
  second?: HistoryTx | null;
  /** Whether the signed second transaction is kept in the wallet history. */
  isStored?: boolean;
  /**
   * Stores the pair with its one-time key when `isStored` is false. The list
   * tries it in its rhythm until the browser has room, so a later page can
   * still get the amount back.
   */
  store?: (() => Promise<void>) | null;
  contentId?: string | null;
  /** Makes the second transaction again when the first one is replaced. Without it a replaced inscribe is told as `replaced`. */
  remaker?: RevealRemaker | null;
  /** Gets the amount back when the inscription is impossible. Without it a page offers nothing. */
  wayBack?: WayBack | null;
}

/** The amount did not go back. `userMessage` is for the person; nothing was sent unless the node gave no answer. */
export class AmountBackError extends Error {
  override readonly name = 'AmountBackError';
  constructor(readonly userMessage: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

interface OfferedAmount {
  entry: Kept;
  wayBack: WayBack;
  left: SetAsideCoin;
}

interface Kept extends Required<Omit<NewOpenSend, 'failureCode'>> {
  failureCode: string | null;
  id: string;
  now: OpenSendState;
  /** In the list of the page. A success is not, as long as its flow shows it. */
  isShown: boolean;
  /** Closed by the person. Nothing is sent for it any more. */
  isClosed: boolean;
  /** From the wallet history of an earlier page, which shows it once the node knows it. */
  isFromHistory: boolean;
  /** Nobody could say whether it went out, and the person has not closed it as sent since. */
  wasUnclear: boolean;
  isFirstConfirmed: boolean;
  /** Another transaction spends one of its coins, in the mempool or in a block, so there is no fee of the first one left to raise. */
  isCoinTaken: boolean;
  isDone: boolean;
  /** Its block is so deep that it will not fall out of the chain. Only asked for what the browser could not store. */
  isBuried: boolean;
  /** The first transactions that were replaced, and for which the second one was made again. */
  replacedTxids: readonly string[];
  /** The second one that was made again went out, and no replacement since was one it cannot be made for. */
  isRemadeSent: boolean;
  /** The amount of an impossible inscription, as the node last saw it. */
  left: SetAsideCoin | null;
  /** Even at the lowest fee rate too little of it would arrive, as the last reading of its coin says. */
  isLeftTooSmall: boolean;
  /** The signed way back of the amount, once it was sent, also while nobody knows whether it went out. */
  backHex: string | null;
  /** What the entry said before the way back was sent, until the node had it once: a refusal offers the amount again. */
  offerBefore: Pick<Kept, 'txid' | 'isTxidFixed' | 'coins' | 'second' | 'contentId' | 'store'> | null;
  missingSince: number | null;
  asked: number;
  nextAt: number;
  lastError: string | null;
}

export class OpenSends {
  private entries: Kept[] = [];
  private shown: readonly OpenSend[] = [];
  private readonly listeners = new Set<(open: readonly OpenSend[]) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isAsking = false;
  private lastAskAt = 0;
  private count = 0;
  private told = '';
  private readonly adopted = new Map<Network, Promise<void>>();
  private readonly onVisibility = () => this.arrange();

  /** `node` answers for one network; an entry is only ever asked about on its own. */
  constructor(private readonly node: (network: Network) => OpenSendsNode) {}

  /** The entries to show, newest first. */
  get list(): readonly OpenSend[] {
    return this.shown;
  }

  /**
   * Whether only this page holds something that is still needed: a signed
   * second transaction or the key of its amount that the browser had no room
   * for. True until the browser has stored it, a block has the inscription or
   * the way back of its amount, or the person gave the pair up
   * (`losesOnlyCopy`), and again when that block falls out of the chain. It counts every entry, also a success its flow shows and
   * one that was closed, which `list` leaves out. A page asks before it is left
   * while this is true (`beforeunload`).
   */
  get isPageNeeded(): boolean {
    return this.entries.some(isOnlyHere);
  }

  /** Hears the list at once and after every change of it or of `isPageNeeded`. Returns the function that ends it. */
  subscribe(listener: (open: readonly OpenSend[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.shown);
    return () => void this.listeners.delete(listener);
  }

  /**
   * The person closes an entry. The one that holds the only copy of a signed
   * transaction stays, and the answer is `false`, unless `losesOnlyCopy` says
   * that the person was asked (`ONLY_COPY_QUESTION`). An amount to get back is
   * offered again by the next page: the wallet history holds its key. While
   * the browser has no room for that key, closing only hides the entry, and
   * `isPageNeeded` stays true.
   *
   * An inscribe that is still unclear goes on warning before the same content
   * is inscribed again (`openInscribes`).
   */
  close(id: string, { losesOnlyCopy = false }: { losesOnlyCopy?: boolean } = {}): boolean {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return true;
    if (onlyCopyOf(entry) !== null && !losesOnlyCopy) return false;
    entry.isClosed = true;
    if (entry.now === 'sent') entry.wasUnclear = false;
    this.changed();
    return true;
  }

  /**
   * The inscribes of this content that may have been sent without the person
   * knowing it. Not empty: inscribing it again can pay twice. One that began
   * unclear and then went out counts until the person closes it as sent; one
   * closed before that counts until the page is left. One from the wallet
   * history counts whatever its flow showed, which the history does not say.
   */
  openInscribes(contentId: string, network: Network): string[] {
    return this.entries.filter((e) => e.contentId === contentId && e.network === network && mayPayTwice(e)).map((e) => e.id);
  }

  /** The `feeWarning` of the entry with this first transaction, null without one. */
  feeWarningOf(commitTxid: string): string | null {
    const entry = this.entries.find((e) => e.txid === commitTxid);
    return entry ? feeWarningOf(entry) : null;
  }

  /** The pair that stands for an inscribe since its first transaction, `commitTxid`, was replaced. Null when it was not. */
  pairInsteadOf(commitTxid: string): { commitTxId: string; revealTxId: string; unsavedRevealHex: string | null } | null {
    const entry = this.entries.find((e) => e.replacedTxids.includes(commitTxid));
    if (!entry || entry.txid === null || entry.second === null) return null;
    return { commitTxId: entry.txid, revealTxId: entry.second.txid, unsavedRevealHex: entry.isStored ? null : entry.second.hex };
  }

  /**
   * What the way back of an `offered` amount would bring at this fee rate, to
   * which address, and what has to be confirmed first. It reads the coin, so a
   * page asks again when the fee rate changes, and after a while when
   * `blockedBy` is `unread`. Once it is `too-small`, `sentence` of the entry no
   * longer says that the amount can be had. Null when the entry has no amount
   * to get back.
   */
  async previewAmountBack(id: string, feeRatePerVbyte: number): Promise<AmountBackPreview | null> {
    const offered = this.offeredBack(id);
    return offered && (await this.offerOf(offered, feeRatePerVbyte)).preview;
  }

  private async offerOf({ entry, wayBack, left }: OfferedAmount, feeRatePerVbyte: number): Promise<AmountBackOffer> {
    const offer = await wayBack.offer(left, feeRatePerVbyte);
    if (offer.preview.blockedBy !== 'unread') {
      entry.isLeftTooSmall = offer.preview.blockedBy === 'too-small';
      this.changed();
    }
    return offer;
  }

  /**
   * The person clicked: sends the amount back to the wallet that paid. The coin
   * is read once more, which also decides the address again, and `consents`
   * has to cover what would go to the miner. A second click while the first one runs gets the same answer. Returns the id
   * of the transaction, rejects with an `AmountBackError`.
   */
  getAmountBack(id: string, feeRatePerVbyte: number, consents: readonly AssetConsent[] = []): Promise<string> {
    const running = this.goingBack.get(id);
    if (running) return running;
    const going = this.sendBack(id, feeRatePerVbyte, consents).finally(() => {
      this.goingBack.delete(id);
      // It can have been stored on the way to a failure.
      this.changed();
    });
    this.goingBack.set(id, going);
    return going;
  }
  private readonly goingBack = new Map<string, Promise<string>>();

  private offeredBack(id: string): OfferedAmount | null {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry || amountBackOf(entry) !== 'offered' || entry.left === null || entry.wayBack === null) return null;
    return { entry, wayBack: entry.wayBack, left: entry.left };
  }

  private async sendBack(id: string, feeRatePerVbyte: number, consents: readonly AssetConsent[]): Promise<string> {
    const offered = this.offeredBack(id);
    if (offered === null) {
      const why = `no amount to get back for ${id}`;
      const sent = this.entries.find((e) => e.id === id && e.backHex !== null);
      // An earlier click may have sent it. Otherwise nothing was.
      throw new AmountBackError(sent ? sentenceOf(sent) : previewFailure(why).userMessage, why);
    }
    const { entry, wayBack } = offered;
    await storeNow(entry);
    const { back, preview } = await this.offerOf(offered, feeRatePerVbyte);
    if (back === null) throw new AmountBackError(preview.blocked, preview.lastError);
    const refusal = amountBackRefusal(preview, consents);
    if (refusal !== null) throw new AmountBackError(refusal, 'what goes to the miner is not confirmed');
    const failed = (why: string, cause?: unknown) => new AmountBackError(describeTxFailure(why).userMessage, why, { cause });
    const { txid, isTxidFixed, coins, second, contentId, store } = entry;
    /** While the browser has no room the way back waits for it with the pair. */
    const storeBoth = store && txid !== null ? async () => { await store(); await wayBack.keep(txid, back); } : null;
    /** From here on the entry is about this transaction: the content was never inscribed. */
    const follow = (now: OpenSendState, offerBefore: Kept['offerBefore']) => {
      Object.assign(entry, sentTx(back.hex), { second: null, contentId: null, store: storeBoth, now, backHex: back.hex, offerBefore, wasUnclear: false, isShown: true, isClosed: false, isDone: false, isBuried: false, missingSince: null, asked: 0, nextAt: Date.now() + ASK_FIRST_MS });
      this.changed();
    };
    // The person gets their money also when the browser has no room for it: the page follows it then.
    const unsaved = txid === null ? null : await wayBack.keep(txid, back).then(() => null, errorMessage);
    const refused = await sendReveal(back, this.node(entry.network)).catch((err: unknown) => {
      follow('unclear', { txid, isTxidFixed, coins, second, contentId, store });
      throw failed(errorMessage(err), err);
    });
    if (refused !== null) {
      // No later page may tell that it is on its way.
      const kept = txid === null || unsaved !== null ? null : await wayBack.keep(txid, null).then(() => null, (err: unknown) => err);
      throw failed(refused, kept ?? undefined);
    }
    entry.lastError = unsaved;
    follow('sent', null);
    return back.txid;
  }

  /**
   * A flow reports what it sent or may have sent. `isShown: false` is for a
   * success the flow itself shows, until `show`. The same transaction again
   * takes the place of its entry. Returns the id.
   */
  add(send: NewOpenSend, { isShown = true }: { isShown?: boolean } = {}): string {
    return this.put(send, { isShown, isFromHistory: false }).id;
  }

  /** The flow that reported it no longer shows it. */
  show(id: string): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry || entry.isShown) return;
    entry.isShown = true;
    this.changed();
  }

  /**
   * Take over what the wallet history of an earlier page leaves open, once per
   * loaded page and network. An entry does not name its network: one whose
   * payer is no address of this network is not taken, one without a payer is. An
   * inscribe is taken until its block is deep enough for the history to settle
   * it, because the same content could be paid for again. It
   * resolves when the node was asked about each, so a page that waits for it
   * warns before it offers a second try. Never rejects: a history
   * that cannot be read is told by the page that shows it.
   *
   * With the stored key an inscribe is looked after as on the page that began
   * it. `coinReader` reads what is on an amount before it goes back; with null
   * the amount is offered and cannot be sent.
   */
  adopt(history: WalletHistoryStores | null, network: Network, coinReader: CoinReader | null): Promise<void> {
    if (history === null) return Promise.resolve();
    let adopted = this.adopted.get(network);
    if (!adopted) this.adopted.set(network, adopted = this.takeOver(history, network, coinReader));
    return adopted;
  }

  private async takeOver(history: WalletHistoryStores, network: Network, coinReader: CoinReader | null): Promise<void> {
    /** With their keys, which stay inside this call and the private fields of what it makes. */
    const keyed = await storedWithKeys(history);
    const stored = await loadWalletHistory(history).then((loaded) => loaded.entries, () => []);
    const open = stored.filter((e) => !isSettledEntry(e) && e.status !== 'not-sent' && (e.status !== 'confirmed' || (e.kind === 'inscribe' && e.contentId !== undefined))
      && (e.payer === null || scriptOnNetwork(e.payer, network) !== null));
    const taken = open.map((e) => ({ of: e, send: sendOf(e, network) }))
      .filter(({ send }) => !this.entries.some((e) => e.txid === send.txid && e.network === network));
    // All of them first: an entry can find the one that took its place.
    const put = taken.map(({ of, send }) => {
      const whole = keyed.find((e) => e.kind === 'inscribe' && of.kind === 'inscribe' && e.commit.txid === of.commit.txid);
      const entry = this.put(whole?.kind !== 'inscribe' ? send : {
        ...send, remaker: remakerOfEntry(whole, history.storage), wayBack: WayBack.ofEntry(whole, history.storage, network, coinReader),
      }, { isShown: false, isFromHistory: true });
      if (of.kind === 'inscribe' && of.amountBack) {
        const { txid, isTxidFixed, coins, second, contentId, store } = entry;
        Object.assign(entry, sentTx(of.amountBack.hex), { second: null, contentId: null, backHex: of.amountBack.hex, offerBefore: { txid, isTxidFixed, coins, second, contentId, store }, wasUnclear: false });
      }
      return { of, entry };
    });
    await coinByCoin(put, async ({ of, entry }) => {
      await this.ask(entry);
      if (await this.isBuried(entry)) this.entries = this.entries.filter((e) => e !== entry);
      // What the node knows is told by the history, and so is an export, which the person may never have sent.
      entry.isShown = entry.backHex !== null ? !entry.isDone
        : amountBackOf(entry) !== null || (entry.replacedTxids.length > 0 && entry.isShown) || (entry.now === 'unclear' && of.status !== 'exported' && of.status !== 'confirmed');
    });
    // Two pairs of one inscribe can have the same amount to get back.
    const seen = new Set<string>();
    this.entries = this.entries.filter(({ left, now }) => {
      if (left === null || now !== 'replaced') return true;
      const coin = `${left.txid}:${left.vout}`;
      return !seen.has(coin) && Boolean(seen.add(coin));
    });
    this.changed();
  }

  /** Whether the block of an entry is so deep that the history settles it. Not while that cannot be read. */
  private async isBuried({ isDone, contentId, second, network }: Kept): Promise<boolean> {
    if (!isDone || contentId === null || second === null) return false;
    const node = this.node(network);
    try {
      const height = await node.blockHeightOf(second.txid);
      return height !== null && await isDeep(height, node);
    } catch {
      return false;
    }
  }

  private put(send: NewOpenSend, how: { isShown: boolean; isFromHistory: boolean }): Kept {
    const before = send.txid === null ? undefined : this.entries.find((e) => e.txid === send.txid && e.network === send.network);
    const entry: Kept = {
      ...send, ...how,
      sentence: send.sentence ?? BROADCAST_OUTCOME_UNKNOWN_LEAD, failureCode: send.failureCode ?? null,
      second: send.second ?? null, isStored: send.isStored ?? false, store: send.store ?? null, contentId: send.contentId ?? null, remaker: send.remaker ?? null, wayBack: send.wayBack ?? null,
      id: before?.id ?? `open-${++this.count}`, now: send.state, isClosed: false, wasUnclear: send.state === 'unclear',
      isFirstConfirmed: false, isCoinTaken: false, isDone: false, isBuried: false, replacedTxids: [], isRemadeSent: false, left: null, isLeftTooSmall: false, backHex: null, offerBefore: null, missingSince: null, asked: 0, nextAt: Date.now() + ASK_FIRST_MS, lastError: null,
    };
    this.entries = [entry, ...this.entries.filter((e) => e !== before)];
    this.changed();
    return entry;
  }

  /** Drops what nobody needs any more, tells the listeners and sets the next question. */
  private changed(): void {
    this.entries = this.entries.filter((e) => {
      if (e.isFromHistory && amountBackOf(e) === null && (e.now === 'replaced' || (e.now === 'sent' && e.contentId === null))) return false;
      return !e.isClosed || isUnsaved(e) || (e.contentId !== null && e.now !== 'replaced' && (!e.isDone || e.wasUnclear));
    });
    const shown = this.entries.filter((e) => e.isShown && !e.isClosed).map(asShown);
    // A flow also follows what is not shown: whether its content is open and whether to warn about the fee.
    const all = JSON.stringify([shown, this.entries.map((e) => [e.id, mayPayTwice(e), feeWarningOf(e)]), this.isPageNeeded]);
    this.shown = shown;
    if (all !== this.told) {
      this.told = all;
      for (const listener of this.listeners) listener(shown);
    }
    this.arrange();
  }

  private arrange(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const waiting = this.entries.filter(isAskedAbout);
    const page = globalThis.document as Document | undefined;
    if (waiting.length === 0) {
      page?.removeEventListener('visibilitychange', this.onVisibility);
      return;
    }
    // Adding a listener that is there already does nothing.
    page?.addEventListener('visibilitychange', this.onVisibility);
    if (page?.visibilityState === 'hidden' || this.isAsking) return;
    const at = Math.max(this.lastAskAt + ASK_GAP_MS, Math.min(...waiting.map((e) => e.nextAt)));
    this.timer = setTimeout(() => void this.tick(), Math.max(0, at - Date.now()));
    // A script that has nothing else to do may end.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async tick(): Promise<void> {
    const [next] = this.entries.filter(isAskedAbout).sort((a, b) => a.nextAt - b.nextAt);
    if (!next) return;
    this.isAsking = true;
    try {
      await this.ask(next);
    } finally {
      this.isAsking = false;
      this.lastAskAt = Date.now();
      this.changed();
    }
  }

  /** One round of questions about an entry. Without a readable answer nothing changes. */
  private async ask(entry: Kept): Promise<void> {
    const before = entry.now;
    try {
      await storeNow(entry);
      if (entry.now !== 'replaced') await this.look(entry, this.node(entry.network));
      entry.lastError = null;
    } catch (err) {
      entry.lastError = errorMessage(err);
    }
    entry.asked = entry.now === before ? entry.asked + 1 : 0;
    entry.nextAt = Date.now() + Math.min(ASK_FIRST_MS * 2 ** entry.asked, ASK_MAX_MS);
  }

  private async look(entry: Kept, node: OpenSendsNode): Promise<void> {
    const { txid, second } = entry;
    if (txid === null) return;
    const last = await node.txStatus(second?.txid ?? txid);
    const first = second === null || last === 'confirmed' ? last : await node.txStatus(txid);
    entry.isFirstConfirmed = first === 'confirmed';
    // A block can fall out of the chain, and then the transaction is needed again.
    entry.isDone = last === 'confirmed';
    if (first !== 'missing') entry.isCoinTaken = false;
    if (last !== 'missing') {
      markSent(entry);
      if (entry.isDone && isUnsaved(entry)) {
        const height = await node.blockHeightOf(second?.txid ?? txid);
        entry.isBuried = height !== null && await isDeep(height, node);
      }
      return;
    }
    if (entry.backHex !== null && first === 'missing') {
      // The person confirmed this very transaction, and only the key of this inscribe could make another one.
      const refused = await sendReveal({ txid, hex: entry.backHex }, node);
      if (refused === null) return markSent(entry);
      if (entry.offerBefore === null) countsAsSent(entry);
      else {
        Object.assign(entry, entry.offerBefore, { now: entry.left === null ? 'unclear' : 'replaced', backHex: null, offerBefore: null });
        if (entry.isStored && entry.txid !== null) await entry.wayBack?.keep(entry.txid, null);
      }
      throw new Error(refused);
    }
    if (first === 'missing') {
      try {
        if (await this.remake(entry, node)) return;
      } catch (err) {
        // The node knows neither of the two, whatever else it could not answer.
        countsAsSent(entry);
        throw err;
      }
    }
    if (countsAsSent(entry)) return;
    if (first === 'missing') {
      const spenders = (await coinByCoin(entry.coins, (coin) => Promise.allSettled([node.spenderOf(coin)]))).flat();
      const others = entry.isTxidFixed ? spenders.flatMap((s) => (s.status === 'fulfilled' && s.value.by !== null && s.value.by !== txid ? [s.value] : [])) : [];
      const unread = spenders.find((s) => s.status === 'rejected');
      if (others.length > 0 || !unread) entry.isCoinTaken = others.length > 0;
      if (others.some((s) => s.height !== null)) {
        entry.left = await this.leftBy(entry, node);
        entry.now = 'replaced';
      }
      if (unread && entry.now !== 'replaced') throw unread.reason;
      return;
    }
    // The first one is out and the second is not: nothing asks the person for that.
    if (second === null || entry.isClosed) return;
    let failure: unknown = null;
    if (second.hex !== null) {
      try {
        const refused = await sendReveal(second, node);
        if (refused === null) return markSent(entry);
        failure = new Error(refused);
      } catch (err) {
        failure = err;
      }
    }
    // A coin of the wallet it needs beside the first one can be gone for good.
    const left = first === 'confirmed' ? await this.leftBy(entry, node) : null;
    if (left !== null) Object.assign(entry, { left, now: 'replaced' });
    else if (failure !== null) throw failure;
  }

  private async leftBy({ wayBack, txid, second, coins }: Kept, node: OpenSendsNode): Promise<SetAsideCoin | null> {
    if (wayBack === null || txid === null || second === null) return null;
    return wayBack.leftBy({ commit: { txid }, reveal: second, commitInputs: coins }, node);
  }

  /**
   * The first transaction of an inscribe is gone: when the one that spent its
   * coin pays the same amount to the same place, make the second one for it and
   * send it. The person has confirmed exactly that, so nothing asks again.
   * False when there is nothing to make it for.
   *
   * From then on the entry is about the new pair. It stays open while the node
   * refuses it, also once the new first one is in a block, because the amount
   * waits there for it.
   */
  private async remake(entry: Kept, node: OpenSendsNode): Promise<boolean> {
    const { remaker, wasUnclear } = entry;
    if (remaker === null || isGivenUp(entry)) return false;
    const spenders = await coinByCoin(entry.coins, (coin) => node.spenderOf(coin));
    const others = new Map(spenders.flatMap((s) => (s.by === null || s.by === entry.txid ? [] : [[s.by, s.height] as const])));
    for (const [by, height] of others) {
      if (entry.isFromHistory && this.entries.some((e) => e !== entry && e.txid === by && e.network === entry.network)) {
        // An earlier page made the second one again, and that pair is an entry of its own.
        this.entries = this.entries.filter((e) => e !== entry);
        return true;
      }
      const replacementHex = await node.txHex(by);
      if (txidOf(replacementHex) !== by) throw new Error(`the node answered ${by} with another transaction`);
      const pair = remaker.remakeFor(replacementHex);
      if (pair === null) continue;
      // It can be closed during every question.
      if (isGivenUp(entry)) return false;
      const isStored = await remaker.keep(pair).then(() => true, () => false);
      if (isGivenUp(entry)) return false;
      // One of them can come back and take the place of its own replacement.
      const replacedTxids = [...entry.replacedTxids, entry.txid].filter((txid): txid is string => txid !== null && txid !== by);
      Object.assign(entry, sentTx(pair.commit.hex), { second: pair.reveal, isStored, store: () => remaker.keep(pair), now: 'unclear', wasUnclear: true, missingSince: null, isFirstConfirmed: height !== null, isCoinTaken: false, replacedTxids, isShown: true, isClosed: false });
      const refused = await sendReveal(pair.reveal, node);
      if (refused !== null) throw new Error(refused);
      markSent(entry);
      entry.wasUnclear = wasUnclear;
      return true;
    }
    if (others.size > 0) entry.isRemadeSent = false;
    return false;
  }
}

/** The page's own list as it is stored. Empty when it cannot be read, which the page that shows it tells. */
async function storedWithKeys({ storage }: WalletHistoryStores): Promise<WalletHistoryEntry[]> {
  try {
    return readWalletHistory(await storage.load());
  } catch {
    return [];
  }
}

/** Stores what the browser could not keep before. Not for one the person gave up. */
async function storeNow(entry: Kept): Promise<void> {
  const { store } = entry;
  if (store === null || entry.isStored || isGivenUp(entry)) return;
  const isStored = await store().then(() => true, () => false);
  // A click can have put something else in its place meanwhile.
  if (entry.store === store) entry.isStored = isStored;
}

/** The node has it, for an inscribe the second transaction. */
function markSent(entry: Kept): void {
  entry.now = 'sent';
  entry.missingSince = null;
  entry.offerBefore = null;
  entry.isRemadeSent = entry.replacedTxids.length > 0;
}

/**
 * Whether an entry whose transaction the node does not know still counts as
 * sent: until the second such answer, `SENT_GONE_MS` after the first. Then it
 * is unclear and shown, because the success its flow showed does not hold.
 * That holds for a closed one too: the person closed a success.
 */
function countsAsSent(entry: Kept): boolean {
  if (entry.now !== 'sent') return false;
  entry.missingSince ??= Date.now();
  if (Date.now() - entry.missingSince < SENT_GONE_MS) return true;
  entry.now = 'unclear';
  entry.wasUnclear = true;
  entry.missingSince = null;
  entry.isShown = true;
  entry.isClosed = false;
  return false;
}

/** Closed while nobody knew whether it went out. Not the way back of an amount: that is the person's money, whatever they close. */
const isGivenUp = (e: Kept): boolean => e.isClosed && e.now === 'unclear' && e.backHex === null;

/**
 * What the browser could not store and somebody can need until its block is
 * deep. A replaced pair is needed only for its amount. The list goes on asking
 * and storing also once the entry is closed.
 */
const isUnsaved = (e: Kept): boolean =>
  !e.isStored && !e.isBuried && !isGivenUp(e) && (e.store !== null || (e.second !== null && e.second.hex !== null)) && (e.now !== 'replaced' || amountBackOf(e) !== null);

/** The same without what a block has (`isPageNeeded`). */
const isOnlyHere = (e: Kept): boolean => isUnsaved(e) && !e.isDone;

/** An entry nobody sees is asked about only for an inscribe, whose second transaction and repeat depend on it. */
const isAskedAbout = (e: Kept): boolean => (isUnsaved(e) && (e.now !== 'replaced' || e.store !== null)) || (e.txid !== null && !e.isDone && e.now !== 'replaced' && ((e.isShown && !e.isClosed) || e.second !== null));

const mayPayTwice = (e: Kept): boolean => e.now === 'unclear' || (e.now === 'sent' && e.wasUnclear);

const onlyCopyOf = (e: Kept): string | null => (e.isStored || e.now !== 'unclear' ? null : e.second?.hex ?? null);

const feeWarningOf = (e: Kept): string | null => {
  if (e.second === null || e.isFirstConfirmed || e.isCoinTaken || e.now === 'replaced') return null;
  return e.isRemadeSent && !isGivenUp(e) ? FEE_RAISED_KEEP_PAGE : KEEP_FIRST_FEE;
};

const amountBackOf = (e: Kept): OpenSend['amountBack'] => (e.backHex !== null ? 'sent' : e.left !== null && e.now === 'replaced' ? 'offered' : null);

function sentenceOf(e: Kept): string {
  if (e.backHex !== null) return e.now === 'unclear' ? BROADCAST_OUTCOME_UNKNOWN_LEAD : AMOUNT_BACK_SENT;
  if (amountBackOf(e) === 'offered' && !e.isLeftTooSmall) return OPEN_INSCRIBE_AMOUNT_LEFT;
  if (e.now === 'sent') return e.replacedTxids.length > 0 ? OPEN_INSCRIBE_REMADE : OPEN_SEND_SENT;
  if (e.now === 'replaced') return e.action === 'inscribe' ? OPEN_INSCRIBE_REPLACED : OPEN_SEND_REPLACED;
  return e.sentence;
}

const asShown = (e: Kept): OpenSend => ({
  id: e.id, action: e.action, state: e.now, sentence: sentenceOf(e),
  failureCode: e.failureCode, network: e.network, sendingAddress: e.sendingAddress, coins: [...e.coins], txid: e.txid, replacedTxids: [...e.replacedTxids],
  second: e.second && { txid: e.second.txid, onlyCopy: onlyCopyOf(e) },
  feeWarning: feeWarningOf(e), amountBack: amountBackOf(e), lastError: e.lastError,
});

/** An entry of the wallet history as an open one. */
function sendOf(entry: WalletHistoryEntry, network: Network): NewOpenSend {
  const from = { state: 'unclear' as const, network, sendingAddress: entry.payer, isStored: true, isTxidFixed: true };
  return entry.kind === 'cat-mint'
    ? { ...from, action: 'mint', coins: coinsOf(entry.tx), txid: entry.tx.txid }
    : { ...from, action: 'inscribe', coins: entry.commitInputs ?? coinsOf(entry.commit), txid: entry.commit.txid, second: entry.reveal, contentId: entry.contentId ?? null };
}
