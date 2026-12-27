import { NoAnswerError } from '../cat21-core/request-limit.js';
import { BACKGROUND_PAUSE_MS, backgroundChecks, catReads, checkCoins, coinChecks } from '../cat21-core/slots.js';
import { readRuneBalances } from './rune-amount.js';
import { BehaviorSubject, Observable, catchError, defer, firstValueFrom, forkJoin, mergeMap, of, shareReplay, tap } from 'rxjs';

import { CatOnOutpoint, ContentScanPort, UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { fetchJson } from './http-fetch.helper.js';
import type { CatId } from '../cat21-core/cat-id.js';
import { catSatIn, lookupCatRecord, sharedCatSat, type CatRecord } from '../cat21-ord/cat-number.js';
import type { CatUtxoContent, CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { classifyUtxoContent, scanOutcome } from './utxo-content.classify.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
  UtxoContent,
  UtxoScanState,
} from './utxo-content.types.js';

/**
 * UTXOs at or below this value are auto-scanned by callers that respect
 * the default policy (the mint-flow components do). Above the threshold
 * a UTXO is overwhelmingly likely to be a plain payment, so we leave it
 * `not-scanned` and let the user click "Scan anyway" if they want
 * certainty. The 50k figure: most ordinal-bearing UTXOs are 546-10k
 * sat; rare-sat UTXOs are typically dust-postaged too. A 50k+ UTXO is
 * a deliberate-payment shape.
 */
export const AUTO_SCAN_MAX_VALUE_SAT = 50_000;

/** `check`, subscribed to once `coinChecks` has a place. `signal` ends the waiting. */
function withPlace<T>(check: Observable<T>, signal: AbortSignal): Observable<T> {
  return new Observable<T>((subscriber) => {
    const stopWaiting = () => subscriber.error(signal.reason);
    signal.addEventListener('abort', stopWaiting);
    const leave = coinChecks.take(() => {
      signal.removeEventListener('abort', stopWaiting);
      subscriber.add(check.subscribe(subscriber));
    });
    return () => {
      signal.removeEventListener('abort', stopWaiting);
      leave();
    };
  });
}

/**
 * Per-outpoint asset scanner backed by our ord instance
 * (`ord.ordpool.space`, for inscriptions + runes) and cat21-ord
 * (`ord.cat21.space`, for CAT-21 cats). Results are cached for the
 * singleton's lifetime — a UTXO's content is immutable until the UTXO
 * is spent, and a spent UTXO doesn't appear in the payment-address
 * list anymore, so the cache never goes stale.
 *
 * The scanner does NOT decide which UTXOs to scan; the caller picks
 * via `scan(outpoint)`. The orchestrator exposes the auto-scan
 * convenience separately.
 */
export class UtxoContentScanner implements ContentScanPort, CatUtxoContentPort {
  constructor(private readonly config: Cat21SdkConfig) {}

  /**
   * `CatUtxoContentPort`: the cat UTXO a transfer or bid moves, read fresh
   * from both indexes on every call (no cache: this answer gates a spend).
   */
  inspectCatUtxo(outpoint: string): Promise<CatUtxoContent> {
    return inspectCatUtxoViaOrd(outpoint, {
      ordApiUrl: this.config.ordApiUrl,
      cat21OrdApiUrl: this.config.cat21OrdApiUrl,
      // `mempoolApiUrl` is the base without /api (https://api.ordpool.space),
      // as for every other reader of it (Cat21Service): esplora answers below /api.
      esploraApiUrl: `${this.config.mempoolApiUrl.replace(/\/+$/, '')}/api`,
      contentScan: this.config.contentScan,
    });
  }

  /** outpoint → latest state. */
  private readonly states = new Map<string, UtxoScanState>();

  private readonly statesSubject = new BehaviorSubject<ReadonlyMap<string, UtxoScanState>>(new Map());

  /**
   * Live snapshot of every outpoint's scan state. Subscribers receive
   * the full map on every change so they can re-derive any per-row
   * bucket in one pass — no per-outpoint observable factory needed.
   */
  readonly states$ = this.statesSubject.asObservable();

  /** In-flight per-outpoint subscriptions so concurrent `scan()` calls dedupe. */
  private readonly inFlight = new Map<string, Observable<UtxoScanState>>();

  /** Aborted by `reset()`: stops every scan started before it. */
  private scans = new AbortController();

  /**
   * Read the current state for one outpoint without subscribing.
   * Default: `not-scanned` for never-touched outpoints.
   */
  getState(outpoint: string): UtxoScanState {
    return this.states.get(outpoint) ?? { kind: 'not-scanned' };
  }

  /**
   * `ContentScanPort` adapter: resolve one outpoint to the orchestrators'
   * `'clean' | 'has-assets'` verdict, reusing this scanner's dedup + cache
   * (`scan()`), so the orchestrator's force-scan and the UI's per-row badges
   * hit the ord/cat21-ord endpoints once, not twice.
   *
   * FAIL-CLOSED: unknown content (`scan-failed`, still scanning) rejects, never
   * `'clean'`; an unverified coin must never be auto-spent. This is the whole
   * point of the force-scan funding-safety layer; hand-rolling the map per
   * consumer risks one wrong fail-open reopening the auto-spend footgun, which
   * is why it lives here (single source of truth).
   */
  async classify(outpoint: string): Promise<UtxoClassification> {
    const state = await firstValueFrom(this.scan(outpoint));
    if (state.kind === 'scanned-clean') {
      return { verdict: 'clean' };
    }
    if (state.kind === 'scanned-with-assets') {
      // Carry WHAT was found, not just that something was. A caller has to name
      // the assets before anyone can consent to losing them, and this adapter
      // already holds the answer — flattening it here forced every consumer to
      // ask the scanner a second time for the names, which is two sources for
      // one decision and a place for them to disagree.
      return { verdict: 'has-assets', assets: toAssetDetail(state.content) };
    }
    // scanning / not-scanned / scan-failed: the content is unknown, which is a
    // different fact from "carries assets". Rejecting makes `selectFunding`
    // bucket the coin as `failed`, so `recommendFunding` blocks it on every
    // wallet topology and `expertRequiredCause` reports `unknown-content`.
    const message = `content of ${outpoint} is unknown: ${state.kind}`;
    throw state.kind === 'scan-failed' && state.noAnswer ? new NoAnswerError(message) : new Error(message);
  }

  /**
   * Scan one outpoint. If already scanned, returns the cached state
   * synchronously via `of(...)`. If scan is in flight, returns the
   * existing observable so the network request runs once. Otherwise
   * fires both ord JSON queries in parallel, merges, caches, emits.
   *
   * The scan never throws — every failure mode is encoded into the
   * returned `UtxoScanState`.
   */
  scan(outpoint: string): Observable<UtxoScanState> {
    const cached = this.states.get(outpoint);
    // A settled verdict is served from cache, with ONE exception: `scan-failed`
    // is not a fact about the outpoint, it is a fact about the last attempt.
    // Caching it forever freezes a coin for the scanner's whole lifetime
    // because ord was briefly unreachable, or because ord had not yet indexed
    // the output when we happened to ask. Both resolve on their own, and the
    // next caller asking is exactly when to find out.
    //
    // The two content verdicts stay cached: an outpoint's contents do not
    // change once ord has processed the block that created it, so re-fetching
    // them is pure cost.
    if (cached && cached.kind !== 'not-scanned' && cached.kind !== 'scanning' && cached.kind !== 'scan-failed') {
      return of(cached);
    }
    const existing = this.inFlight.get(outpoint);
    if (existing) return existing;

    this.setState(outpoint, { kind: 'scanning' });

    const { signal } = this.scans;
    // `defer`: a request starts with the call that makes it, so it is made only once the check has its place.
    const check = defer(() => forkJoin({
      ord: this.fetchOrd(outpoint),
      cat21Ord: this.fetchCat21Ord(outpoint),
    })).pipe(
      mergeMap(async ({ ord, cat21Ord }): Promise<UtxoScanState> => {
        const c = await classifyUtxoContent(ord, cat21Ord, this.config.contentScan, signal);
        // The rule lives in `scanOutcome`, shared with `contentScanVerdictOf`.
        const outcome = scanOutcome(c, outpoint);
        if (outcome.kind === 'clean') {
          return { kind: 'scanned-clean' };
        }
        if (outcome.kind === 'unknown') {
          return { kind: 'scan-failed', message: outcome.message };
        }
        const cats = await this.catsOn(outpoint, c.catIds, signal);
        const content: UtxoContent = {
          outpoint,
          inscriptionIds: c.inscriptionIds,
          runes: c.runes,
          catIds: c.catIds,
          cats,
          catSat: sharedCatSat(cats),
          rareSat: c.rareSat,
          rareSats: c.rareSats,
          moreRareSats: c.moreRareSats,
          incomplete: outcome.incomplete,
        };
        return { kind: 'scanned-with-assets', content };
      }),
    );
    const flight: Observable<UtxoScanState> = withPlace(check, signal).pipe(
      catchError((err: unknown): Observable<UtxoScanState> => {
        const message = err instanceof Error ? err.message : String(err);
        return of<UtxoScanState>({ kind: 'scan-failed', message, ...(err instanceof NoAnswerError ? { noAnswer: true as const } : {}) });
      }),
      tap((state) => {
        // A scan `reset()` stopped belongs to the previous wallet: whoever
        // waits for it gets its answer, the shared state does not.
        if (signal.aborted) return;
        if (state.kind !== 'scan-failed' || !state.noAnswer) this.silentSince = null;
        this.setState(outpoint, state);
        this.inFlight.delete(outpoint);
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.inFlight.set(outpoint, flight);
    return flight;
  }

  /**
   * Convenience batch scanner. Scans every outpoint whose UTXO value
   * is at or below `AUTO_SCAN_MAX_VALUE_SAT`, a few at a time
   * (`backgroundChecks`), so a wallet with 30 UTXOs doesn't try to open 60
   * simultaneous TCP connections: each scan fires two ord requests, and
   * a browser opens six per host. While the index is silent the rest is
   * not asked about and stays `not-scanned`. A call within
   * `BACKGROUND_PAUSE_MS` after that does nothing, unless a scan was answered
   * meanwhile; a later call takes the rest up again. Call it when the coins or
   * the fee change, not with every change of `states$`, which this scan itself
   * causes. Returns nothing: the caller reads results off the `states$` stream.
   *
   * `minValueSat` skips coins too small to fund the action at all. Pass the
   * flow's `fundingRequirementSats`: a coin below it can never be selected, so
   * scanning it spends two HTTP round-trips against our own ord instances to
   * learn something no screen can act on. A wallet carrying a long tail of dust
   * is the common case, not the exotic one, and every one of those coins is
   * under the ceiling above rather than over it.
   *
   * Omitted, every coin under the ceiling is scanned, which is the correct
   * default for a caller that has no target yet (no fee rate typed).
   */
  autoScan(
    utxos: { txid: string; vout: number; value: number }[],
    minValueSat = 0,
  ): void {
    const targets: string[] = [];
    for (const u of utxos) {
      if (u.value > AUTO_SCAN_MAX_VALUE_SAT) continue;
      if (u.value < minValueSat) continue;
      const outpoint = `${u.txid}:${u.vout}`;
      if (this.getState(outpoint).kind === 'not-scanned' && !this.inBackground.has(outpoint)) {
        targets.push(outpoint);
      }
    }
    if (targets.length === 0 || this.isBackgroundPaused()) return;
    const { scans: { signal }, inBackground } = this;
    targets.forEach((outpoint) => inBackground.add(outpoint));
    let left = targets.length;
    // `checkCoins` never rejects, and `scan` tells its failure in the state.
    void checkCoins(targets, (outpoint) => backgroundChecks.run(async () => {
      // The queue ends with the wallet it was made for.
      if (signal.aborted) return;
      if (this.isBackgroundPaused()) throw new NoAnswerError(`${outpoint} was not asked about: the index does not answer`);
      left--;
      // Another caller took it up while it waited: that one's answer is in the state.
      if (this.getState(outpoint).kind !== 'not-scanned') return;
      const state = await firstValueFrom(this.scan(outpoint));
      if (state.kind === 'scan-failed' && state.noAnswer) throw new NoAnswerError(state.message);
    })).then(() => {
      targets.forEach((outpoint) => inBackground.delete(outpoint));
      if (left > 0 && !signal.aborted) this.silentSince = Date.now();
    });
  }

  /** The coins the running background scans have taken on, so a repeated call does not line them up again. */
  private inBackground = new Set<string>();

  /** When a scan in the background last ended on a silent index; `null` once any scan is answered. */
  private silentSince: number | null = null;

  private isBackgroundPaused(): boolean {
    return this.silentSince !== null && Date.now() - this.silentSince < BACKGROUND_PAUSE_MS;
  }

  /**
   * Wipe both caches. Call this when the connected wallet changes —
   * UTXO outpoints from the previous wallet are no longer relevant
   * and would otherwise accumulate forever on a long-lived session
   * (the singleton's `states` Map is unbounded). Scans still running are
   * stopped; their callers get `scan-failed`, never a verdict.
   */
  reset(): void {
    this.scans.abort(new Error('the scan was stopped by reset()'));
    this.scans = new AbortController();
    this.states.clear();
    this.inFlight.clear();
    this.inBackground = new Set();
    this.silentSince = null;
    this.statesSubject.next(new Map());
  }

  /**
   * Cat records by output and cat id. A cat in a given output keeps its number
   * and its sat there, so a record once read stays cached for the scanner's
   * lifetime, across `reset()` too; the same cat in another output is read
   * again. A failed lookup is not cached, so the next scan asks again.
   */
  private readonly catRecords = new Map<string, CatRecord>();

  /**
   * The cats on `outpoint` with their numbers and sats (`lookupCatRecord`,
   * `catSatIn`), a failed lookup as `number: null, sat: null`.
   */
  private async catsOn(outpoint: string, catIds: CatId[], signal: AbortSignal): Promise<CatOnOutpoint[]> {
    return Promise.all(catIds.map(async (catId): Promise<CatOnOutpoint> => {
      const key = `${outpoint}|${catId}`;
      const record = this.catRecords.get(key) ?? await catReads.run(() => lookupCatRecord(this.config.cat21OrdApiUrl, catId, { signal }), signal);
      if (record) this.catRecords.set(key, record);
      return { catId, number: record?.number ?? null, sat: catSatIn(outpoint, record) };
    }));
  }

  private fetchOrd(outpoint: string): Observable<OrdOutputResponse> {
    return fetchJson<OrdOutputResponse>(`${trimSlash(this.config.ordApiUrl)}/output/${outpoint}`);
  }

  private fetchCat21Ord(outpoint: string): Observable<Cat21OrdOutputResponse> {
    return fetchJson<Cat21OrdOutputResponse>(`${trimSlash(this.config.cat21OrdApiUrl)}/output/${outpoint}`);
  }

  private setState(outpoint: string, state: UtxoScanState): void {
    this.states.set(outpoint, state);
    this.statesSubject.next(new Map(this.states));
  }
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * Project a completed scan onto the port's asset shape, rune balances
 * included, so a line says how much of each rune the coin carries.
 */
export function toAssetDetail(content: UtxoContent): UtxoAssetDetail {
  return {
    inscriptionIds: content.inscriptionIds,
    runeNames: content.runes ? Object.keys(content.runes) : [],
    catIds: content.catIds,
    cats: content.cats,
    catSat: content.catSat,
    rareSat: content.rareSat,
    rareSats: content.rareSats,
    moreRareSats: content.moreRareSats,
    incomplete: content.incomplete,
    runeBalances: readRuneBalances(content.runes),
  };
}
