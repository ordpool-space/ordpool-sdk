/**
 * Getting an inscription's commit and reveal into the mempool together.
 *
 * The commit pays into an address only the ephemeral key can spend; the reveal
 * spends it. A commit that lands without its reveal leaves the funds there. So
 * nothing is sent until both transactions are signed and the node has accepted
 * them as a package in a dry run.
 *
 * Bitcoin Core gives no atomicity to lean on. `submitpackage` keeps every
 * transaction that passes on its own ("If any transaction passes, it will be
 * accepted to mempool", `bitcoin-cli help submitpackage`, v30.2) and answers
 * with a normal RPC result, which electrs returns as HTTP 200 with
 * `package_msg: "transaction failed"`. Hence the order below:
 *
 *  1. `testmempoolaccept` over the pair. It validates both together and sends
 *     nothing; any refusal stops here with the funds untouched.
 *  2. The signed pair and the key of the commit output go into the wallet
 *     history (`transport.history`) in one write. Without them a commit is
 *     lost, and a closed tab forgets them, so what cannot be stored is not
 *     sent.
 *  3. `submitpackage`. Success is `package_msg === "success"`, never the HTTP
 *     status.
 *  4. If the commit may be in the mempool without the reveal (the mempool
 *     changed between 1 and 3, or an endpoint failed mid-request), the signed
 *     reveal is sent on its own. Only if that fails too does the caller get the
 *     recovery data, as an {@link InscribeRevealPendingError}.
 *
 * The commit can be out before step 1: an earlier attempt sent it, or a wallet
 * outside the browser did. The dry run then refuses it (and leaves the reveal
 * unvalidated) with one of `ALREADY_OUT`, or as missing or spent, which is also
 * what a coin spent by someone else gives, so the node is asked for the commit.
 * A commit that is out is finished by checking and sending the reveal alone,
 * also when the pair cannot be stored: sending is what saves it. When it cannot
 * be told, the pair is kept and nothing is claimed (`commit-outcome-unknown`).
 */

import { OUTPOINT_SPENT_SENTENCES } from '../cat21-core/cat-utxo-content.js';
import { rememberOwnSpend, startSending } from '../cat21-core/own-spends.js';
import { InscribeInputError, InscribeRevealPendingError, SignedInscribePair } from './inscribe-errors.js';
import { coinsOf } from '../history/check-history-entry.js';
import { historyEntryTxid, readWalletHistory, type InscribeHistoryEntry, type WalletHistoryEntry } from '../history/wallet-history.js';
import { recordWalletHistory, type WalletHistoryStores } from '../history/wallet-history-store.js';
import { esploraTxStatus, type TxChainStatus } from './inscribe-history.js';
import { COIN_GONE_REASONS, describeTxFailure, refusedBecause } from '../cat21-broadcast/tx-failure-message.js';
import { parseJson } from './json-body.js';
import { txidOf } from './wire-txid.js';
import { signsOutsideTheBrowser, type KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

/** One entry of Core's `testmempoolaccept`, as electrs `POST /txs/test` returns it. */
export interface PackageAcceptResult {
  txid: string;
  wtxid?: string;
  /**
   * `true` only when Core would accept this transaction. `null` when Core did
   * not finish validating it because another transaction in the package failed.
   */
  allowed: boolean | null;
  'reject-reason'?: string | null;
}

/**
 * Core's `submitpackage` result, as electrs `POST /txs/package` returns it.
 * Keyed by wtxid. Returned with HTTP 200 whether or not the package went in.
 */
export interface PackageSubmitResult {
  package_msg: string;
  'tx-results': Record<string, { txid: string; error?: string | null }>;
}

/** One endpoint's answer to a package submission. Returned, never thrown. */
export type PackageSubmitOutcome =
  | { endpoint: string; kind: 'result'; result: PackageSubmitResult }
  | { endpoint: string; kind: 'failed'; status: number; body: string };

/**
 * The node I/O a package broadcast needs. Esplora-compatible APIs (electrs)
 * expose all three; {@link esploraInscribeTransport} builds one from base URLs.
 */
export interface InscribeBroadcastTransport {
  /**
   * Where the consumer keeps its inscribes. The SDK stores every signed pair
   * here before it sends it; the consumer calls `refreshWalletHistory` on load.
   */
  readonly history: WalletHistoryStores;
  /** Core `testmempoolaccept` over the whole package. Validates; sends nothing. */
  testPackage(hexes: readonly string[]): Promise<readonly PackageAcceptResult[]>;
  /** Core `submitpackage`. One outcome per endpoint the transport talks to. */
  submitPackage(hexes: readonly string[]): Promise<readonly PackageSubmitOutcome[]>;
  /** Core `sendrawtransaction` for one tx: resolves to its txid or rejects with the node's reason. */
  sendTransaction(hex: string): Promise<string>;
  /** Where a transaction is. Rejects when no node gives a readable answer (`esploraTxStatus`). */
  txStatus(txid: string): Promise<TxChainStatus>;
}

/** The signed pair plus what a recovery needs if only the commit gets out. */
export interface SignedCommitAndReveal {
  commitHex: string;
  revealHex: string;
  commitTxId: string;
  revealTxId: string;
  commitAddress: string;
  /** How many inscriptions the reveal creates: `<revealTxId>i0` and up. */
  inscriptionCount: number;
  /** Where the inscriptions go. */
  recipients: readonly string[];
  /** The payment address of the wallet that signed the commit. */
  payer: string;
  /** The ordinals address of that wallet. */
  ordinalsAddress: string;
  /** The wallet that signed. One outside the browser may have sent the commit by itself, whatever the node answers this page. */
  walletType: KnownOrdinalWalletType;
  /** What is inscribed (`inscribeContentId`), kept with the pair so that a later page can warn before it is inscribed again. */
  contentId?: string;
  /** The private key of the commit output, 32 bytes as hex. It goes into the wallet history with the pair and nowhere else. */
  oneTimeKey: string;
}

/** What a signed pair is for, known before it is signed. */
export type SignedFor = Pick<SignedCommitAndReveal, 'inscriptionCount' | 'recipients' | 'payer' | 'ordinalsAddress' | 'walletType' | 'contentId' | 'oneTimeKey'>;

/** Said when the commit may have gone out by the wallet's own hand and the reveal is kept. */
const IF_SENT_YOURSELF = 'If you sent the first transaction from your wallet, keep this page open or come back in this browser, so the second one can follow.';

/** Reveal resends after a submission that may have left the commit alone. */
const REVEAL_RESENDS = 3;

/**
 * Core's reject reasons for a transaction the node has: in the mempool, in the
 * mempool with another signature, in a block (validation.cpp:829-866, v30.2).
 */
const ALREADY_OUT: readonly string[] = ['txn-already-in-mempool', 'txn-same-nonwitness-data-in-mempool', 'txn-already-known'];

/**
 * Core's reasons for a coin that is not there. A transaction in a block gives
 * them too once its outputs are spent or out of the node's coin cache
 * (validation.cpp:855-870), so on their own they do not say whose spend it was.
 */
const COIN_GONE = COIN_GONE_REASONS;

/** Whether the node has a transaction it refused with `reason`; null when that cannot be told. */
async function isOut(transport: InscribeBroadcastTransport, txid: string, reason: string | null | undefined): Promise<boolean | null> {
  if (!reason) return false;
  if (ALREADY_OUT.includes(reason)) return true;
  // The same words inside a longer text are a hint, not an answer.
  if (describeTxFailure(reason).code !== 'already-sent' && !COIN_GONE.some((gone) => reason.toLowerCase().includes(gone))) return false;
  return transport.txStatus(txid).then((status) => status !== 'missing' || null, () => null);
}

/**
 * Whether the pair the node refused in the dry run is out already, by what it
 * said about either transaction; null when that cannot be told. The reveal is
 * looked at only while the node says nothing about the commit: a node that
 * would take the commit, or refuses it for another reason, has no reveal of it.
 */
async function isPairOut(transport: InscribeBroadcastTransport, pair: SignedCommitAndReveal, checks: readonly PackageAcceptResult[]): Promise<boolean | null> {
  const [commit, reveal] = checks;
  if (commit?.['reject-reason'] || commit?.allowed === true) return isOut(transport, pair.commitTxId, commit['reject-reason']);
  return isOut(transport, pair.revealTxId, reveal?.['reject-reason']);
}

/**
 * Why the node refused the pair, as the end of a sentence. The commit's reason
 * goes first, because the reveal of a refused commit is refused for that alone.
 * A reveal that spends nothing but the commit cannot miss another coin.
 */
function pairRefusedBecause(pair: SignedCommitAndReveal, checks: readonly PackageAcceptResult[]): string {
  const [commit, reveal] = checks.map((c) => (c.allowed === true ? null : c['reject-reason']) ?? null);
  if (commit) return refusedBecause(commit);
  if (!reveal) return '';
  const spendsOnlyCommit = coinsOf({ txid: pair.revealTxId, hex: pair.revealHex }).every((coin) => coin.startsWith(`${pair.commitTxId}:`));
  return spendsOnlyCommit && describeTxFailure(reveal).code === 'inputs-missing-or-spent' ? '' : refusedBecause(reveal);
}

/**
 * Validate, store, then send, the commit and reveal of one inscribe. Resolves once
 * both are in a mempool, with whether the pair is stored: a commit that was out
 * already is followed by its reveal even when the browser cannot keep it. Throws an {@link InscribeInputError} when nothing was
 * sent by this page (`package-check-unavailable`, `package-rejected`, `pair-not-saved`,
 * `package-not-accepted`) or when that cannot be told (`commit-outcome-unknown`), and an {@link InscribeRevealPendingError} when the
 * commit may be out but the reveal could not be sent. `beforeSending`: see
 * `InscribeAndBroadcastArgs.beforeSending`; what it throws comes out unchanged.
 */
export async function broadcastCommitAndReveal(
  transport: InscribeBroadcastTransport,
  pair: SignedCommitAndReveal,
  beforeSending: (commitIsOut: boolean) => void = () => {},
): Promise<{ kept: boolean }> {
  const hexes = [pair.commitHex, pair.revealHex];
  const signedPair = signedPairOf(pair);
  const ids = Array.from({ length: pair.inscriptionCount }, (_, i) => `${pair.revealTxId}i${i}`);
  const entry: InscribeHistoryEntry = {
    v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [...new Set(pair.recipients)], payer: pair.payer, ordinalsAddress: pair.ordinalsAddress, ...signedPair,
    inscriptionIds: ids, commitInputs: coinsOf(signedPair.commit), status: 'pending', oneTimeKey: pair.oneTimeKey,
    ...(pair.contentId === undefined ? {} : { contentId: pair.contentId }),
  };
  const { storage } = transport.history;
  /** `otherwise` claims that nothing was sent, which no page can say of a wallet that can send by itself. */
  const told = (handedOut: string, otherwise: string) => (signsOutsideTheBrowser(pair.walletType) ? handedOut : otherwise);

  let checks: readonly PackageAcceptResult[];
  try {
    checks = await transport.testPackage(hexes);
  } catch (err) {
    throw new InscribeInputError(
      'package-check-unavailable',
      `testmempoolaccept unavailable: ${errText(err)}`,
      told(
        `The network could not be reached to check the transactions. ${IF_SENT_YOURSELF} If you did not, try again.`,
        'The network could not be reached to check the transactions. Nothing was sent and your funds were not touched; try again.',
      ),
      {},
      signedPair,
    );
  }
  const commitIsOut = await isPairOut(transport, pair, checks);
  if (commitIsOut === null) {
    const kept = await recordWalletHistory(storage, entry).then(() => true, () => false);
    throw new InscribeInputError(
      'commit-outcome-unknown',
      `testmempoolaccept: ${checks.flatMap((c) => c['reject-reason'] ?? []).join('; ')}, and the node does not say whether it has ${pair.commitTxId}${kept ? '' : '; the pair could not be stored'}`,
      (checks[0]?.['reject-reason'] ? 'The coin that pays for this is already spent. ' : 'A coin the second transaction needs is missing or already spent. ')
        + (kept ? IF_SENT_YOURSELF : 'If you sent the first transaction from your wallet, do not close this page before you have copied the second one: your browser could not keep it.')
        + ' If you did not, refresh your wallet and start again.',
      { checks, kept },
      signedPair,
    );
  }
  if (commitIsOut) {
    // Only the reveal is missing.
    beforeSending(true);
    rememberOwnSpend(pair.commitHex);
    const unsaved = await recordWalletHistory(storage, entry).then(() => '', (err: unknown) => `; the pair could not be stored: ${errText(err)}`);
    await finishRevealAfterCommit(transport, pair, unsaved);
    return { kept: unsaved === '' };
  }
  const { taken, end } = startSending(pair.commitHex, pair.revealHex);
  if (taken !== null) {
    throw new InscribeInputError('outpoint-spent', `${taken} is spent by another transaction sent from this page`, OUTPOINT_SPENT_SENTENCES.funding, { outpoint: taken }, signedPair);
  }
  try {
    const refused = checks.filter(c => c.allowed !== true);
    if (checks.length !== hexes.length || refused.length > 0) {
      const because = pairRefusedBecause(pair, checks);
      const reasons = refused.map(c => c['reject-reason']).filter(Boolean).join('; ') || 'not validated';
      throw new InscribeInputError(
        'package-rejected',
        `testmempoolaccept refused the package: ${reasons}`,
        told(
          `The node would not accept these transactions${because}. ${IF_SENT_YOURSELF} If you did not, start again.`,
          `The node would not accept these transactions${because}, so nothing was sent and your funds were not touched.`,
        ),
        { checks },
        signedPair,
      );
    }

    beforeSending(false);
    let exported: WalletHistoryEntry | undefined;
    try {
      exported = readWalletHistory(await storage.load()).find((e) => e.status === 'exported' && historyEntryTxid(e) === pair.commitTxId);
      await recordWalletHistory(storage, entry);
    } catch (err) {
      throw new InscribeInputError(
        'pair-not-saved',
        `the signed pair could not be stored: ${errText(err)}`,
        told(
          `Your browser could not save the signed transactions. ${IF_SENT_YOURSELF} If you did not, and you inscribed a lot in the last hour, wait until that has six confirmations, then try again. Do not clear the data of this site: it may hold transactions you still need.`,
          'Your browser could not save the second transaction, so nothing was sent. If you inscribed a lot in the last hour, wait until that has six confirmations. In a private window, use a normal one. Then try again. Do not clear the data of this site: it may hold transactions you still need.',
        ),
        { kept: false },
        signedPair,
      );
    }

    // A transport that throws instead of reporting may have sent the package
    // before failing, so the throw counts as an unanswered endpoint, never as
    // "nothing sent".
    const outcomes = await transport.submitPackage(hexes).catch((err: unknown): PackageSubmitOutcome[] =>
      [{ endpoint: '(transport)', kind: 'failed', status: -1, body: errText(err) }]);
    const state = packageState(outcomes, pair.commitTxId, pair.revealTxId);
    if (state === 'both' || state === 'commit-only') rememberOwnSpend(pair.commitHex);
    if (state === 'both') {
      rememberOwnSpend(pair.revealHex);
      return { kept: true };
    }
    if (state === 'none') {
      // The kept entry says so too, so no page keeps waiting for a pair that never went out.
      // An exported commit is also in the wallet that signed it, which may still send it, so that entry stays an export.
      const unmarked = await recordWalletHistory(storage, exported ?? { ...entry, status: 'not-sent' })
        .then(() => '', (err: unknown) => `; the stored pair still reads as pending: ${errText(err)}`);
      throw new InscribeInputError(
        'package-not-accepted',
        `submitpackage accepted neither transaction: ${describeOutcomes(outcomes)}${unmarked}`,
        told(
          `The transactions passed the check but were not accepted when sent. ${IF_SENT_YOURSELF} If you did not, try again.`,
          'The transactions passed the check but were not accepted when sent. Nothing went out and your funds were not touched; try again.',
        ),
        { outcomes },
        signedPair,
      );
    }

    await resendReveal(transport, pair, describeOutcomes(outcomes));
    return { kept: true };
  } finally {
    end();
  }
}

function signedPairOf(pair: SignedCommitAndReveal): SignedInscribePair {
  return {
    commit: { txid: pair.commitTxId, hex: pair.commitHex },
    reveal: { txid: pair.revealTxId, hex: pair.revealHex },
  };
}

/** The commit is already in the mempool: check the reveal alone, then send it. */
async function finishRevealAfterCommit(
  transport: InscribeBroadcastTransport,
  pair: SignedCommitAndReveal,
  unsaved: string,
): Promise<void> {
  let check: PackageAcceptResult | undefined;
  try {
    [check] = await transport.testPackage([pair.revealHex]);
  } catch (err) {
    throw new InscribeRevealPendingError({ ...pair, reason: `commit already in mempool; reveal check unavailable: ${errText(err)}${unsaved}`, kept: unsaved === '' });
  }
  if (await isOut(transport, pair.revealTxId, check?.['reject-reason'])) {
    rememberOwnSpend(pair.revealHex);
    return;
  }
  if (check?.allowed !== true) {
    throw new InscribeRevealPendingError({ ...pair, reason: `${check?.['reject-reason'] || 'reveal not validated'}${unsaved}`, kept: unsaved === '' });
  }
  return resendReveal(transport, pair, 'commit already in mempool', unsaved);
}

/** Send the signed reveal on its own, a few times, before handing out the recovery data. */
async function resendReveal(
  transport: InscribeBroadcastTransport,
  pair: SignedCommitAndReveal,
  reason: string,
  unsaved = '',
): Promise<void> {
  const { taken, end } = startSending(pair.revealHex);
  if (taken !== null) throw new InscribeRevealPendingError({ ...pair, reason: `${taken} is spent by another transaction sent from this page${unsaved}`, kept: unsaved === '' });
  let last = reason;
  try {
    for (let attempt = 0; attempt < REVEAL_RESENDS; attempt++) {
      try {
        await transport.sendTransaction(pair.revealHex);
        // A node takes the reveal only when it has the commit.
        rememberOwnSpend(pair.commitHex);
        rememberOwnSpend(pair.revealHex);
        return;
      } catch (err) {
        last = errText(err);
      }
    }
  } finally {
    end();
  }
  throw new InscribeRevealPendingError({ ...pair, reason: `${last}${unsaved}`, kept: unsaved === '' });
}

/**
 * Where a submission left the pair. `none` only when every endpoint answered
 * and each refused the commit, so a request that failed in flight (and may
 * have been processed) never counts as "nothing sent".
 */
export function packageState(
  outcomes: readonly PackageSubmitOutcome[],
  commitTxId: string,
  revealTxId: string,
): 'both' | 'commit-only' | 'none' | 'unknown' {
  let commitIn = false;
  let revealIn = false;
  let allAnsweredCommitRefused = outcomes.length > 0;
  for (const o of outcomes) {
    if (o.kind !== 'result') {
      allAnsweredCommitRefused = false;
      continue;
    }
    if (o.result.package_msg === 'success') return 'both';
    const entries = Object.values(o.result['tx-results'] ?? {});
    const commit = entries.find(e => e.txid === commitTxId);
    const reveal = entries.find(e => e.txid === revealTxId);
    if (commit && !commit.error) commitIn = true;
    if (reveal && !reveal.error) revealIn = true;
    // A commit the node has, or whose coin is gone, may have gone out by another way.
    if (!commit?.error || [...ALREADY_OUT, ...COIN_GONE].some((reason) => commit.error?.includes(reason))) allAnsweredCommitRefused = false;
  }
  if (commitIn && revealIn) return 'both';
  if (commitIn) return 'commit-only';
  if (allAnsweredCommitRefused) return 'none';
  return 'unknown';
}

/** Options for {@link esploraInscribeTransport}. */
export interface EsploraInscribeTransportOptions {
  /** See {@link InscribeBroadcastTransport.history}. */
  history: WalletHistoryStores;
  /** Per-request timeout in milliseconds. Default 15s. */
  timeoutMs?: number;
  /** For tests and environments without a global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * A transport over one or more Esplora-compatible base URLs (for example
 * `https://api.ordpool.space/api`). The dry run asks the endpoints in order
 * and uses the first answer; submission and resends go to all of them in
 * parallel, so the pair reaches more of the network at once.
 */
export function esploraInscribeTransport(
  endpoints: ReadonlyArray<string>,
  options: EsploraInscribeTransportOptions,
): InscribeBroadcastTransport {
  if (endpoints.length === 0) throw new Error('esploraInscribeTransport needs at least one endpoint');
  const bases = endpoints.map(e => e.replace(/\/+$/, ''));
  const post = poster(options);

  return {
    history: options.history,
    testPackage: esploraTestPackage(endpoints, options),

    async submitPackage(hexes) {
      return Promise.all(bases.map(async (base): Promise<PackageSubmitOutcome> => {
        try {
          const r = await post(`${base}/txs/package`, JSON.stringify(hexes), 'application/json');
          if (r.ok) {
            const parsed = parseJson(r.text) as PackageSubmitResult | undefined;
            if (typeof parsed?.package_msg === 'string') return { endpoint: base, kind: 'result', result: parsed };
          }
          return { endpoint: base, kind: 'failed', status: r.status, body: r.text.slice(0, 500) };
        } catch (err) {
          return { endpoint: base, kind: 'failed', status: -1, body: errText(err) };
        }
      }));
    },

    sendTransaction: esploraSendTransaction(endpoints, options),
    txStatus: esploraTxStatus(endpoints, options),
  };
}

/** POST a text and read the whole answer within the timeout. */
function poster(options: Pick<EsploraInscribeTransportOptions, 'timeoutMs' | 'fetchImpl'>) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return async (url: string, body: string, contentType: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
        signal: controller.signal,
      });
      return { status: res.status, ok: res.ok, text: await res.text() };
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Core's `testmempoolaccept` over Esplora-compatible base URLs
 * (`POST /txs/test`): what the node would say to these transactions now,
 * without sending them. The first readable answer counts; without one it
 * rejects.
 */
export function esploraTestPackage(
  endpoints: ReadonlyArray<string>,
  options: Pick<EsploraInscribeTransportOptions, 'timeoutMs' | 'fetchImpl'> = {},
): (hexes: readonly string[]) => Promise<PackageAcceptResult[]> {
  const bases = endpoints.map(e => e.replace(/\/+$/, ''));
  const post = poster(options);
  return async (hexes) => {
    const failures: string[] = [];
    for (const base of bases) {
      try {
        const r = await post(`${base}/txs/test`, JSON.stringify(hexes), 'application/json');
        const parsed = r.ok ? parseJson(r.text) : undefined;
        if (Array.isArray(parsed)) return parsed as PackageAcceptResult[];
        failures.push(`${base}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
      } catch (err) {
        failures.push(`${base}: ${errText(err)}`);
      }
    }
    throw new Error(failures.join(' | '));
  };
}

/**
 * Send one transaction to every endpoint; resolves to the txid once one takes
 * it, rejects with every reason otherwise. Only an answer that is the txid of
 * the sent transaction counts: a server in between can answer 200 with a page
 * of its own.
 */
export function esploraSendTransaction(
  endpoints: ReadonlyArray<string>,
  options: Pick<EsploraInscribeTransportOptions, 'timeoutMs' | 'fetchImpl'> = {},
): (hex: string) => Promise<string> {
  const bases = endpoints.map(e => e.replace(/\/+$/, ''));
  const post = poster(options);
  return async (hex) => {
    const txid = txidOf(hex);
    const results = await Promise.all(bases.map(async base => {
      try {
        const r = await post(`${base}/tx`, hex, 'text/plain');
        return r.ok && r.text.trim() === txid ? null : `${base}: HTTP ${r.status} ${r.ok ? 'without the txid of the sent transaction: ' : ''}${r.text.slice(0, 200)}`;
      } catch (err) {
        return `${base}: ${errText(err)}`;
      }
    }));
    if (results.includes(null)) return txid;
    throw new Error(results.join(' | '));
  };
}

function describeOutcomes(outcomes: readonly PackageSubmitOutcome[]): string {
  return outcomes.map(o => o.kind === 'result'
    ? `${o.endpoint}: ${o.result.package_msg} (${Object.values(o.result['tx-results'] ?? {})
      .map(e => `${e.txid.slice(0, 8)}${e.error ? ` ${e.error}` : ' ok'}`).join(', ')})`
    : `${o.endpoint}: HTTP ${o.status} ${o.body}`).join(' | ');
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
