/**
 * The coins that transactions sent from this page spend.
 *
 * An index lists a coin as free until it has read the transaction that spends
 * it. A page that paid with a coin a moment ago knows better, so it keeps that
 * coin out of every list it pays from. A second transaction then uses another
 * coin and stands beside the first one.
 *
 * One list per loaded page, shared by every orchestrator on it: a transfer
 * started after a mint must know the mint's coin. An outpoint exists on one
 * network and belongs to one address, so it needs no further key.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network, toScureNetwork } from '../network.js';
import { checkedUtxos } from './dedupe-utxos.js';
import { beingSent, byOutpoint, byTxid, isOwnSpend, type OwnSpend } from './own-spent-coins.js';
import { awaitsClick, type RetrySnapshotFields } from './awaits-click.js';

export { isOwnSpend };

/** How often the node is asked about one transaction, at most. */
export const OWN_SPEND_ASK_MS = 30_000;

/** A transaction counts as gone after two answers that the node does not know it, this far apart. */
export const OWN_SPEND_GONE_MS = 60_000;

/** After its confirmation, how long an index may take to read a transaction's outputs. */
const INDEX_CATCH_UP_MS = 5 * 60_000;

const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };

const outpointOf = (coin: { txid: string; vout: number }): string => `${coin.txid}:${coin.vout}`;

/**
 * Keep the coins of a transaction the node has accepted. It is out already, so
 * a hex that is no transaction keeps nothing and throws nothing: an error here
 * would tell the person that the sending failed.
 */
export function rememberOwnSpend(signedHex: string): void {
  const spend = readSpend(signedHex);
  if (spend === null || byTxid.has(spend.txid)) return;
  byTxid.set(spend.txid, spend);
  for (const coin of spend.spends) byOutpoint.set(coin, spend);
}

/** The takeover from the wallet history, null until the page has begun it. */
let takeover: Promise<void> | null = null;

/**
 * Take over from the wallet history, once per loaded page and before its first
 * list of coins. Later the history also holds what the page itself sent, and
 * an entry stands there before the node has answered: after an unclear answer
 * the coin has to stay in the list, so that a second try spends the same one.
 */
export function takeOverOnce(adopt: () => Promise<void>): Promise<void> {
  takeover ??= adopt();
  return takeover;
}

/**
 * Take over a transaction that the wallet history holds, sent before this page
 * was loaded. A coin that another transaction already holds stays with it.
 */
export function adoptOwnSpend(signedHex: string, { bringsChange }: { bringsChange: boolean }): void {
  const spend = readSpend(signedHex);
  if (spend === null || byTxid.has(spend.txid)) return;
  if (!bringsChange) spend.outputs = [];
  byTxid.set(spend.txid, spend);
  for (const coin of spend.spends) if (!byOutpoint.has(coin)) byOutpoint.set(coin, spend);
}

/**
 * Start sending signed transactions that belong together. `taken` is a coin
 * that another transaction of this page spends or is being sent with; then
 * nothing may be sent. Otherwise their coins are held until `end`, which has to
 * be called whatever the answer is, after `rememberOwnSpend` when it was yes.
 *
 * Check and hold are one step, so of two forms sending at the same moment one
 * is refused. The same transaction may go out again, and each attempt holds the
 * coins for itself. A hex that cannot be read is for the node to refuse.
 */
export function startSending(...signedHexes: string[]): { taken: string | null; end(): void } {
  const coins = new Map(signedHexes.flatMap((signedHex) => {
    const spend = readSpend(signedHex);
    return spend ? spend.spends.map((coin) => [coin, spend.txid] as const) : [];
  }));
  for (const [coin, txid] of coins) {
    const holders = [byOutpoint.get(coin)?.txid, ...[...beingSent].map((held) => held.get(coin))];
    if (holders.some((holder) => holder !== undefined && holder !== txid)) return { taken: coin, end: () => {} };
  }
  beingSent.add(coins);
  return { taken: null, end: () => void beingSent.delete(coins) };
}

function readSpend(signedHex: string): OwnSpend | null {
  try {
    const tx = btc.Transaction.fromRaw(hex.decode(signedHex), LENIENT);
    return {
      txid: txidOf(signedHex),
      spends: Array.from({ length: tx.inputsLength }, (_, i) => {
        const { txid, index } = tx.getInput(i);
        return `${hex.encode(txid!)}:${index}`; // why: an input read from a wire transaction always names its coin
      }),
      outputs: Array.from({ length: tx.outputsLength }, (_, i) => {
        const { script, amount } = tx.getOutput(i);
        return { script: hex.encode(script!), value: Number(amount) }; // why: an output read from a wire transaction always has a script
      }),
      askedAt: null, missingSince: null, isLost: false, confirmedAt: null,
    };
  } catch {
    return null;
  }
}

/** The coins no transaction sent from this page spends. */
export function withoutOwnSpends<T extends { txid: string; vout: number }>(coins: ReadonlyArray<T>): T[] {
  return coins.filter((coin) => !isOwnSpend(outpointOf(coin)));
}

/**
 * Ask the node about a transaction, at most once in `OWN_SPEND_ASK_MS`. It is
 * lost when the node does not know it for the second time, `OWN_SPEND_GONE_MS`
 * after the first. An answer that cannot be read says nothing either way.
 */
async function ask(spend: OwnSpend, txStatus: (txid: string) => Promise<TxChainStatus>): Promise<void> {
  const now = Date.now();
  if (spend.askedAt !== null && now - spend.askedAt < OWN_SPEND_ASK_MS) return;
  spend.askedAt = now;
  const status = await txStatus(spend.txid).catch(() => null);
  if (status === null) return;
  if (status === 'missing') {
    spend.missingSince ??= now;
    spend.isLost = now - spend.missingSince >= OWN_SPEND_GONE_MS;
    return;
  }
  spend.missingSince = null;
  spend.isLost = false;
  spend.confirmedAt = status === 'confirmed' ? spend.confirmedAt ?? now : null;
}

/** Forget a lost transaction, and every kept one that spends an output of it: that one cannot be out either. */
function forget(lost: OwnSpend): void {
  byTxid.delete(lost.txid);
  for (const coin of lost.spends) if (byOutpoint.get(coin) === lost) byOutpoint.delete(coin);
  for (const spend of [...byTxid.values()]) {
    if (spend.spends.some((coin) => coin.startsWith(`${lost.txid}:`))) forget(spend);
  }
}

/**
 * The coins of the wallet's payment address, as one orchestrator holds them:
 * read from the server, and shown without those this page has spent since.
 */
export class PaymentCoins<T extends { txid: string; vout: number; value: number }> {
  private held: T[] = [];
  private turn = 0;
  private read = false;

  constructor(private readonly deps: {
    getUtxos(address: string): Promise<T[]>;
    txStatus(txid: string): Promise<TxChainStatus>;
    /** Takes over what was sent before the page was loaded (`adoptKeptSpends`). Never rejects. */
    adoptKept(): Promise<void>;
  }) {}

  get list(): T[] {
    return withoutOwnSpends(this.held);
  }

  /** Whether the server's list was read. An empty list that was read says the wallet has no coin. */
  get isRead(): boolean {
    return this.read;
  }

  /** The own transactions that spend a coin which the server still listed as free. */
  get doubted(): string[] {
    return [...new Set(this.held.flatMap((coin) => byOutpoint.get(outpointOf(coin))?.txid ?? []))];
  }

  /** Whether a transaction sent from this page spends one of the coins read. */
  get isOutdated(): boolean {
    return this.doubted.length > 0;
  }

  clear(): void {
    this.turn++;
    this.held = [];
    this.read = false;
  }

  /**
   * Read the list; `false` when a newer read or `clear` took over meanwhile.
   * A coin the server still calls free although this page spent it stays out,
   * unless the node lost the spending transaction (`ask`). Then only a list
   * read after that can say that the coin is free again. When the read fails,
   * what is held stays, and the caller decides whether to show it (`clear`).
   */
  async load(address: string): Promise<boolean> {
    const turn = ++this.turn;
    const isNewest = () => turn === this.turn;
    const lostBefore = new Set([...byTxid.values()].filter((spend) => spend.isLost));
    try {
      const [read] = await Promise.all([this.deps.getUtxos(address), this.deps.adoptKept()]);
      let coins = checkedUtxos(read);
      const doubted = new Set(coins.flatMap((coin) => byOutpoint.get(outpointOf(coin)) ?? []));
      for (const spend of doubted) if (!lostBefore.has(spend)) await ask(spend, this.deps.txStatus);
      const lost = [...doubted].filter((spend) => spend.isLost);
      if (lost.some((spend) => !lostBefore.has(spend))) coins = checkedUtxos(await this.deps.getUtxos(address));
      if (!isNewest()) return false;
      const listed = new Set(coins.map(outpointOf));
      for (const spend of lost) if (spend.spends.some((coin) => listed.has(coin))) forget(spend);
      this.held = coins;
      this.read = true;
      return true;
    } catch (err) {
      if (!isNewest()) return false;
      throw err;
    }
  }
}

/** The script of an address, or null when it is none on this network. */
export function scriptOnNetwork(address: string, network: Network): string | null {
  try {
    return hex.encode(btc.OutScript.encode(btc.Address(toScureNetwork(network)).decode(address)));
  } catch {
    return null;
  }
}

/**
 * The transactions sent from this page that will bring the wallet a coin of at
 * least `requiredSats` (any coin while the price is not known) once they are in
 * a block and the indexes have read it. While there is one, a wallet without
 * another coin has to wait; it is not short of money. The first output is left
 * out: it carries the cat or the inscription, never the change. An address that
 * is none on this network receives nothing.
 */
export function ownChangeUnderway(paymentAddress: string, network: Network, requiredSats: number | null): string[] {
  if (byTxid.size === 0) return [];
  const script = scriptOnNetwork(paymentAddress, network);
  if (script === null) return [];
  return [...byTxid.values()].filter((spend) => !spend.isLost
    && (spend.confirmedAt === null || Date.now() - spend.confirmedAt < INDEX_CATCH_UP_MS)
    && spend.outputs.slice(1).some((o) => o.script === script && o.value >= (requiredSats ?? 1))).map((spend) => spend.txid);
}

/**
 * Follows the transactions a waiting person waits for, and calls `reload` once
 * one of them is in a block or lost, and before that while the list held still
 * names a coin this page has spent (`doubted`): the server answered from
 * before the transaction, so its change is missing from the list. It asks about one transaction every
 * `OWN_SPEND_ASK_MS`, in turn, and only while somebody listens to the
 * orchestrator and the page is visible. A page that comes back is served at
 * once, unless the last question is more recent than that.
 */
export class OwnSpendWatch {
  private waitingFor: string[] = [];
  private hasAudience = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextAt = 0;
  private turn = 0;
  private readonly onVisibility = () => this.arrange();

  constructor(private readonly deps: { network: Network; txStatus(txid: string): Promise<TxChainStatus>; doubted(): string[]; reload(): Promise<void> }) {}

  /**
   * Asks only while no coin covers: for the change of an own transaction the
   * person is told to wait for, and about the transactions that keep out a coin
   * the server calls free. One the node lost gives its coin back.
   */
  follow({ state, failureCode, canRetryAsIs, insufficientFunds: shortfall }: { state: string; failureCode: string | null; insufficientFunds: InsufficientFunds | null } & RetrySnapshotFields): void {
    if (shortfall === null || !awaitsClick({ state, failureCode, canRetryAsIs })) return this.waitFor([]);
    const change = shortfall.kind === 'waiting-for-block' ? ownChangeUnderway(shortfall.paymentAddress, this.deps.network, shortfall.requiredSats) : [];
    this.waitFor([...new Set([...change, ...this.deps.doubted()])]);
  }

  /** The transactions waited for now; empty when nobody has to wait. */
  private waitFor(txids: string[]): void {
    if (this.waitingFor.length === 0 && txids.length === 0) return;
    if (this.waitingFor.length === 0 && this.nextAt <= Date.now()) this.nextAt = Date.now() + OWN_SPEND_ASK_MS;
    this.waitingFor = txids;
    this.arrange();
  }

  /** Whether anybody listens to the orchestrator. */
  setAudience(hasAudience: boolean): void {
    this.hasAudience = hasAudience;
    this.arrange();
  }

  private arrange(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const page = globalThis.document as Document | undefined;
    if (this.waitingFor.length === 0 || !this.hasAudience) {
      page?.removeEventListener('visibilitychange', this.onVisibility);
      return;
    }
    // Adding a listener that is there already does nothing.
    page?.addEventListener('visibilitychange', this.onVisibility);
    if (page?.visibilityState === 'hidden') return;
    this.timer = setTimeout(() => void this.tick(), Math.max(0, this.nextAt - Date.now()));
  }

  private async tick(): Promise<void> {
    const txid = this.waitingFor[this.turn++ % this.waitingFor.length];
    this.nextAt = Date.now() + OWN_SPEND_ASK_MS;
    this.arrange();
    const spend = byTxid.get(txid);
    if (spend && spend.confirmedAt === null) {
      await ask(spend, this.deps.txStatus);
      // Counted from the question, so that the next one is never a moment too early for it.
      this.nextAt = Date.now() + OWN_SPEND_ASK_MS;
      this.arrange();
      if (spend.confirmedAt === null && !spend.isLost && this.deps.doubted().length === 0) return;
    }
    if (this.waitingFor.includes(txid)) await this.deps.reload();
  }
}

/** Empties the list between two tests. Not exported from the package. */
export function forgetOwnSpendsForTests(): void {
  byTxid.clear();
  beingSent.clear();
  byOutpoint.clear();
  takeover = null;
}
