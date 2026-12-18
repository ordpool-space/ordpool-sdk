import { readRuneBalances } from './rune-amount.js';
import { BehaviorSubject, Observable, catchError, firstValueFrom, forkJoin, from, mergeMap, of, shareReplay, tap } from 'rxjs';

import { CatOnOutpoint, ContentScanPort, UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { fetchJson } from './http-fetch.helper.js';
import type { CatId } from '../cat21-core/cat-id.js';
import { lookupCatNumber } from '../cat21-ord/cat-number.js';
import type { CatUtxoContent, CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { classifyUtxoContent } from './utxo-content.classify.js';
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

/**
 * Concurrency ceiling for `autoScan` HTTP fan-out. Each scan fires two
 * ord requests in parallel; six is the de-facto browser per-host
 * connection limit so we batch 5 outpoints (= 10 requests) at a time
 * to leave one slot for unrelated traffic.
 */
const AUTO_SCAN_CONCURRENCY = 5;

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
    throw new Error(`content of ${outpoint} is unknown: ${state.kind}`);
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

    const flight = forkJoin({
      ord: this.fetchOrd(outpoint),
      cat21Ord: this.fetchCat21Ord(outpoint),
    }).pipe(
      mergeMap(async ({ ord, cat21Ord }): Promise<UtxoScanState> => {
        const c = classifyUtxoContent(ord, cat21Ord, this.config.contentScan);
        if (c.clean) {
          return { kind: 'scanned-clean' };
        }
        // `clean` is false for different reasons and they are not the same
        // answer. A POSITIVE detection means we know the output carries
        // something, and that stands even when the full ord is lagging, because
        // cat21-ord reports cats independently. No detection at all means
        // `clean` was false only because the full ord has not indexed the
        // output: 200 with empty fields, which is "no answer" rather than "no
        // assets". The same holds when the rare-sat check was skipped for a
        // range count above `RARE_SAT_MAX_RANGES`: rarity unknown, not common.
        // Both go to scan-failed, which callers treat as unknown content.
        const detectedSomething =
          c.inscriptionIds.length > 0 || c.runes !== null || c.catIds.length > 0 || c.rareSat !== null;
        if (!detectedSomething) {
          return {
            kind: 'scan-failed',
            message: c.indexed
              ? `${outpoint} carries more sat ranges or rare sats than the rare-sat check covers, so its rarity is unknown`
              : `ord has not indexed ${outpoint} yet, so its content is unknown`,
          };
        }
        const content: UtxoContent = {
          outpoint,
          inscriptionIds: c.inscriptionIds,
          runes: c.runes,
          catIds: c.catIds,
          cats: await this.catsWithNumbers(c.catIds),
          catSat: c.catSat,
          rareSat: c.rareSat,
          rareSats: c.rareSats,
          incomplete: !c.indexed || !c.rarityChecked,
        };
        return { kind: 'scanned-with-assets', content };
      }),
      catchError((err: unknown): Observable<UtxoScanState> => {
        const message = err instanceof Error ? err.message : String(err);
        return of<UtxoScanState>({ kind: 'scan-failed', message });
      }),
      tap((state) => {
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
   * is at or below `AUTO_SCAN_MAX_VALUE_SAT`. Throttles HTTP fan-out
   * via `mergeMap` with `AUTO_SCAN_CONCURRENCY` so a wallet with 30
   * UTXOs doesn't try to open 60 simultaneous TCP connections (browser
   * per-host cap is 6, anything above queues anyway). Returns nothing
   * — the caller reads results off the `states$` stream.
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
      if (this.getState(outpoint).kind === 'not-scanned') {
        targets.push(outpoint);
      }
    }
    if (targets.length === 0) return;
    from(targets).pipe(
      mergeMap((outpoint) => this.scan(outpoint), AUTO_SCAN_CONCURRENCY),
    ).subscribe();
  }

  /**
   * Wipe both caches. Call this when the connected wallet changes —
   * UTXO outpoints from the previous wallet are no longer relevant
   * and would otherwise accumulate forever on a long-lived session
   * (the singleton's `states` Map is unbounded).
   */
  reset(): void {
    this.states.clear();
    this.inFlight.clear();
    this.statesSubject.next(new Map());
  }

  /**
   * Cat numbers by cat id. A cat's number never changes, so a number
   * once read stays cached for the scanner's lifetime, across `reset()` too.
   * A failed lookup is not cached, so the next scan asks again.
   */
  private readonly catNumbers = new Map<CatId, number>();

  /**
   * The cats with their numbers (`lookupCatNumber`), a failed lookup as
   * `number: null`.
   */
  private async catsWithNumbers(catIds: CatId[]): Promise<CatOnOutpoint[]> {
    return Promise.all(catIds.map(async (catId): Promise<CatOnOutpoint> => {
      const cached = this.catNumbers.get(catId);
      if (cached !== undefined) return { catId, number: cached };
      const number = await lookupCatNumber(this.config.cat21OrdApiUrl, catId);
      if (number !== null) this.catNumbers.set(catId, number);
      return { catId, number };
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
    incomplete: content.incomplete,
    runeBalances: readRuneBalances(content.runes),
  };
}
