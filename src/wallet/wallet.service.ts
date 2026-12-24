import {
  BehaviorSubject,
  catchError,
  concat,
  defer,
  distinctUntilChanged,
  from,
  map,
  Observable,
  of,
  shareReplay,
  Subject,
  switchMap,
  take,
  scan,
  startWith,
  takeWhile,
  tap,
  throwError,
  timer,
} from 'rxjs';

import {
  AddressNetworkGroup,
  getAddressNetwork,
  isAddressCompatibleWithNetwork,
} from '../cat21-script/address-format.js';
import { Network } from '../network.js';
import { StorageLike } from '../storage-like.js';
import { detectInstalledWallets, walletConnectors } from './connectors/index.js';
import { findSignerOrThrow } from './signers/index.js';
import { verifyBip322Signature } from './verify-bip322-signature.js';
import { WatchOnlyAddress, WatchOnlyScriptType } from './xpub/derive-watch-only.js';
import { AddressProbe, WatchOnlyScanResult, scanWatchOnly } from './xpub/scan-watch-only.js';
import { KnownOrdinalWallet, KnownOrdinalWalletType, SignMessageArgs, SignMessageResult, WalletConnector, WalletInfo, WalletReadiness, WindowLike } from './wallet.service.types.js';
import { KnownOrdinalWallets } from './known-ordinal-wallets.js';
import { toWalletRequestError } from './wallet-error.js';
import { walletNotConnected$ } from './wallet-not-connected.js';
import { WalletPlatform, walletsForPlatform } from './wallet-capabilities.js';


// Re-exports kept for backward compatibility: consumers import these from
// this module, though the implementations live in wallet.service.helper.
export { leatherOrdinalsAddressType, leatherPaymentAddressType } from './wallet.service.helper.js';

export const LAST_CONNECTED_WALLET = 'LAST_CONNECTED_WALLET';

/**
 * Guard that a parsed `LAST_CONNECTED_WALLET` payload has the fields
 * the constructor is about to dereference. Prevents both malformed
 * JSON (caught upstream by try/catch) and schema-drifted payloads
 * from wedging construction. Deliberately lax on optional fields —
 * only asserts the four the constructor + armAccountChangeSubscription
 * actually read. Extra fields pass through untouched; missing extras
 * become undefined and reveal themselves later on flow-specific paths
 * where a re-connect prompt is the right recovery.
 *
 * Exported for direct spec coverage — the constructor consumes it,
 * this helper is standalone.
 */
export function isValidPersistedWalletInfo(v: unknown): v is WalletInfo {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const isHex = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && /^[0-9a-f]+$/i.test(s);
  return (
    typeof o.type === 'string' &&
    o.type in KnownOrdinalWallets &&
    typeof o.ordinalsAddress === 'string' && o.ordinalsAddress.length > 0 &&
    typeof o.paymentAddress === 'string' && o.paymentAddress.length > 0 &&
    // Pubkey fields are read unconditionally by every mint / inscribe
    // path (`hex.decode(wallet.paymentPublicKey)` in the orchestrator's
    // simulation). Rehydrating a pre-schema payload without them
    // crashes with a bare `TypeError: Cannot read properties of
    // undefined` mid-simulation instead of forcing a clean reconnect
    // at load time. Require both, hex-shaped.
    isHex(o.paymentPublicKey) &&
    isHex(o.ordinalsPublicKey)
  );
}


/**
 * Cheap identity of the two wallet buckets for `distinctUntilChanged`:
 * only bucket membership (by wallet type) ever changes between
 * emissions, so this never touches the static per-wallet logo strings.
 */
function walletBucketKey(buckets: {
  installedWallets: KnownOrdinalWallet[];
  notInstalledWallets: KnownOrdinalWallet[];
}): string {
  return buckets.installedWallets.map((w) => w.type).join(',')
    + '||' + buckets.notInstalledWallets.map((w) => w.type).join(',');
}

/**
 * Stateful wallet-connection service (detect / connect / persist / account-
 * change / watch-only). Plain class: the consumer passes its storage
 * implementation + network to the constructor and owns the instance.
 * Reactivity is RxJS, so any consumer subscribes the same way.
 */
export class WalletService {

  private readonly storageService: StorageLike;
  readonly network: Network;

  walletConnectRequested$ = new Subject<boolean>();

  connectedWallet$ = new BehaviorSubject<WalletInfo | null>(null);

  /**
   * How long to wait for an extension to inject its provider before calling it
   * unreachable. Injection normally happens before the app's first paint; this
   * is the ceiling for a slow or waking service worker.
   */
  private static readonly PROVIDER_HYDRATION_TIMEOUT_MS = 3_000;
  private static readonly PROVIDER_POLL_MS = 100;

  /**
   * Detection cadence, and how long it keeps asking.
   *
   * An extension injects its inpage script whenever its service worker gets
   * round to it, which on a loaded machine can be after the app's first
   * second. A fixed number of polls therefore makes "is this wallet
   * installed" depend on machine speed: the same browser with the same
   * extensions answers differently under load, and the user is told their
   * wallet is not installed with a reload as the only recovery.
   *
   * So detection stops when the ANSWER settles, not after a count. Polling
   * ends once the detected set has been unchanged for SETTLE_MS, and the
   * ceiling only bounds the timer for a page nobody is looking at. Consumers
   * that outlive it call `rescanWallets()`.
   */
  private static readonly DETECTION_POLL_MS = 500;
  private static readonly DETECTION_SETTLE_MS = 1_500;
  private static readonly DETECTION_CEILING_MS = 15_000;

  /**
   * Whether the connected wallet can be ACTED ON.
   *
   * This is a different question from whether one is connected, and conflating
   * them is what produces a dead first click. `connectedWallet$` answers
   * "whose wallet is this", and it emits from TWO places: a fresh connect,
   * where the extension has demonstrably answered, and `restoreFromStorage`
   * on page load, which emits a persisted identity synchronously from
   * localStorage. In the second case the app knows the user's addresses before
   * the extension has necessarily injected its provider into `window`. A
   * consumer that renders "connected" and acts on the next click reaches for a
   * provider that is not there yet.
   *
   * Waiting is the consumer's problem only if the contract leaves it there, so
   * it does not: this stream reports the state instead.
   *
   *   disconnected  nobody is connected
   *   hydrating     identity known, provider not present YET. Show the wallet,
   *                 disable actions that call it.
   *   ready         safe to act on
   *   unreachable   identity known and the provider never appeared. The
   *                 extension is disabled, removed, or broken. Bid a
   *                 reconnect; do not spin forever.
   *
   * Watch-only (`xpub`) is READY immediately and by definition: there is no
   * provider to wait for, because signing happens outside the browser via the
   * PSBT export/paste bridge. It is also not in `walletConnectors`, so anything
   * that reaches for its connector throws. A readiness check that forgets this
   * leaves every hardware-wallet user hydrating forever.
   *
   * Fails toward action, never silently: a provider that never arrives ends in
   * `unreachable` with a reason, not in a permanent `hydrating`.
   */
  readonly walletReadiness$: Observable<WalletReadiness> = this.connectedWallet$.pipe(
    switchMap((wallet): Observable<WalletReadiness> => {
      if (wallet === null) return of({ state: 'disconnected' as const });

      // No provider exists for watch-only, so there is nothing to wait for.
      if (wallet.type === KnownOrdinalWalletType.xpub) {
        return of({ state: 'ready' as const, wallet });
      }

      const connector = walletConnectors.find(c => c.providerId === wallet.type);
      if (connector === undefined) {
        return of({
          state: 'unreachable' as const,
          wallet,
          reason: `no connector ships for wallet type ${wallet.type}`,
        });
      }

      // Already injected (the usual case, and always true right after a fresh
      // connect) — no tick of `hydrating` that a consumer would have to debounce.
      if (connector.detect(this.win)) return of({ state: 'ready' as const, wallet });

      const deadline = Math.ceil(
        WalletService.PROVIDER_HYDRATION_TIMEOUT_MS / WalletService.PROVIDER_POLL_MS,
      );
      const poll = timer(WalletService.PROVIDER_POLL_MS, WalletService.PROVIDER_POLL_MS).pipe(
        take(deadline),
        map((tick): WalletReadiness =>
          connector.detect(this.win)
            ? { state: 'ready', wallet }
            : tick === deadline - 1
              ? {
                  state: 'unreachable',
                  wallet,
                  reason:
                    `${wallet.type} did not inject its provider within ` +
                    `${WalletService.PROVIDER_HYDRATION_TIMEOUT_MS} ms; the extension may be ` +
                    'disabled or removed',
                }
              : { state: 'hydrating', wallet },
        ),
        // Stop at the first terminal state, and emit it.
        takeWhile(r => r.state === 'hydrating', true),
      );

      return concat(of({ state: 'hydrating' as const, wallet }), poll);
    }),
    distinctUntilChanged((a, b) => a.state === b.state),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  /** Forces a fresh detection sweep; see DETECTION_POLL_MS. */
  private readonly rescanWallets$ = new Subject<void>();

  /**
   * Re-open the detection window. For a surface that outlives the initial
   * sweep and wants to offer the user something better than a page reload
   * after installing an extension.
   */
  rescanWallets(): void {
    this.rescanWallets$.next();
  }

  /**
   * The two wallet buckets, detected once per detection window and SHARED.
   *
   * Every subscriber must see the same answer, and a second subscriber must
   * not start a second sweep: detection is a property of the page, not of the
   * subscriber, and an independent sweep per consumer both costs a poll train
   * each and leaves `rescanWallets()` reaching only whoever was subscribed at
   * the time. `refCount` lets the sweep restart for a page that dropped every
   * subscriber and then picks the service up again.
   */
  wallets$ = this.rescanWallets$
    .pipe(
      startWith(undefined),
      switchMap(() =>
        timer(0, WalletService.DETECTION_POLL_MS).pipe(
          take(
            Math.ceil(
              WalletService.DETECTION_CEILING_MS / WalletService.DETECTION_POLL_MS,
            ),
          ),
          map(() => this.getInstalledWallets()),
          // Stop once the answer has held still for SETTLE_MS. `scan` carries
          // the previous bucket key and the run length, so a late injection
          // re-opens the count instead of arriving after the stream closed.
          // `scan` emits only after folding the first value in, so the seed's
          // key is the only part of it a downstream operator ever reads.
          scan(
            (acc, buckets) => ({
              ...buckets,
              key: walletBucketKey(buckets),
              stable: walletBucketKey(buckets) === acc.key ? acc.stable + 1 : 0,
            }),
            {
              installedWallets: [],
              notInstalledWallets: [],
              key: '',
              stable: -1,
            } as ReturnType<WalletService['getInstalledWallets']> & { key: string; stable: number },
          ),
          // Settling early is only safe once SOMETHING has been detected.
          // An empty set is exactly the answer a late injection changes, and
          // it is the answer that tells a user their wallet is not installed,
          // so an empty sweep keeps asking until the ceiling.
          takeWhile(
            (acc) =>
              acc.installedWallets.length === 0 ||
              acc.stable <
                WalletService.DETECTION_SETTLE_MS / WalletService.DETECTION_POLL_MS,
            true,
          ),
          map(({ installedWallets, notInstalledWallets }) => ({ installedWallets, notInstalledWallets })),
        ),
      ),
      // Drop wallets that cannot work on DESKTOP (Phantom, Binance): their
      // desktop binary does not inject the provider the SDK needs, so
      // offering them here — even as "install this" — would be a lie.
      //
      // Derived from the matrix rather than read off a `hiddenFromPicker`
      // flag. The flag said exactly "not reachable on Desktop", which the
      // matrix already states, and a spec existed solely to assert the two
      // never drifted. One source of truth needs no such spec.
      //
      // This stream is DESKTOP-ONLY by construction, which is why it can
      // filter at all. A picker must not: use `walletPickerRows`, which
      // lists every wallet on both platforms and marks the unreachable
      // ones `reachableHere: false` instead of hiding them.
      map(({ installedWallets, notInstalledWallets }) => {
        const onDesktop = new Set(
          walletsForPlatform(WalletPlatform.Desktop).map((e) => e.wallet),
        );
        return {
          installedWallets:    installedWallets.filter((w) => onDesktop.has(w.type)),
          notInstalledWallets: notInstalledWallets.filter((w) => onDesktop.has(w.type)),
        };
      }),
      // The only thing that ever changes between emissions is WHICH
      // wallets are detected in each bucket; every wallet's metadata
      // (label, ~1.5-19 KB base64 logo data-URI) is static. Compare the
      // cheap type-membership of both buckets rather than JSON-stringify
      // the buckets (which would serialise ~40 KB of logo strings per
      // check, up to 3x per subscription).
      distinctUntilChanged((prev, curr) => walletBucketKey(prev) === walletBucketKey(curr)),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

  // Static derivation from the network. Kept as a boolean field (read by
  // consumers that pick a mainnet-vs-testnet endpoint) and as a single-
  // emission Observable for legacy subscribers — neither ever changes after
  // construction; ordpool no longer routes a testnet UI. Assigned in the
  // constructor once `network` is known.
  readonly isMainnet: boolean;
  readonly isMainnet$: Observable<boolean>;

  /**
   * Coarse network group ('mainnet' | 'regtest' | 'testnet') the
   * consumer is configured against. Compared against the connected
   * wallet's address prefix to surface the "wrong network" red banner.
   */
  readonly expectedNetworkGroup: AddressNetworkGroup;

  /**
   * Emits `true` when the connected wallet's address prefix is
   * incompatible with the configured network. Consumers wire this
   * directly to a red-banner component. `false` when no wallet is
   * connected (nothing to compare against) AND when the prefix
   * matches the expected group.
   */
  readonly networkMismatch$: Observable<boolean>;

  /**
   * Last-seen unsubscribe handle returned by the active connector's
   * onAccountChange. Lives across reconnects; cleared on disconnect.
   */
  private accountChangeUnsubscribe: (() => void) | null = null;

  constructor(deps: { storage: StorageLike; network: Network }) {
    this.storageService = deps.storage;
    this.network = deps.network;

    this.isMainnet = this.network === Network.Mainnet;
    this.isMainnet$ = of(this.isMainnet);
    this.expectedNetworkGroup =
      this.network === Network.Mainnet ? 'mainnet'
        : this.network === Network.Regtest ? 'regtest'
          : 'testnet';
    this.networkMismatch$ = this.connectedWallet$.pipe(
      map((info) => {
        if (!info?.paymentAddress) return false;
        try {
          return !isAddressCompatibleWithNetwork(info.paymentAddress, this.expectedNetworkGroup);
        } catch {
          // Unrecognized prefix counts as a mismatch — better to warn
          // than to silently accept an unknown shape.
          return true;
        }
      }),
      distinctUntilChanged(),
    );

    walletNotConnected$.subscribe((type) => {
      if (this.connectedWallet$.getValue()?.type === type) this.disconnectWallet();
    });

    const raw = this.storageService.getValue(LAST_CONNECTED_WALLET);
    if (!raw) return;

    // JSON.parse throws on any malformed payload — truncation caused
    // by a browser storage-quota event, an out-of-app DevTools mis-
    // write, an older SDK format that predates the current shape, a
    // sync-corrupted transfer between browsers. Without the try/catch
    // the throw propagates out of the constructor, WalletService fails
    // to instantiate, and every component that
    // injects it fails to render — the app is bricked with a white
    // page and no visible way to recover. Discard the corrupt entry
    // and behave as a first-time visitor: the user reconnects, no
    // support ticket.
    let info: WalletInfo | null = null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isValidPersistedWalletInfo(parsed)) {
        info = parsed;
      } else {
        // eslint-disable-next-line no-console
        console.warn('[wallet.service] Discarding LAST_CONNECTED_WALLET with unrecognised shape:', parsed);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[wallet.service] Discarding malformed LAST_CONNECTED_WALLET:', err);
    }

    if (!info) {
      this.storageService.removeItem(LAST_CONNECTED_WALLET);
      return;
    }

    this.connectedWallet$.next(info);
    // Restore the event subscription so an account-switch fires
    // even if the user only refreshed the page.
    this.armAccountChangeSubscription(info.type);
  }

  private get win(): WindowLike | undefined {
    return typeof window === 'undefined' ? undefined : (window as unknown as WindowLike);
  }

  private findConnector(type: KnownOrdinalWalletType): WalletConnector {
    const connector = walletConnectors.find(c => c.providerId === type);
    if (!connector) {
      throw new Error(`Unknown wallet type: ${type as string}`);
    }
    return connector;
  }

  getInstalledWallets(): {
    installedWallets: KnownOrdinalWallet[];
    notInstalledWallets: KnownOrdinalWallet[];
  } {
    return detectInstalledWallets(this.win);
  }

  /**
   * Asks the wallet for its addresses. What it refuses with arrives as an
   * `Error`: a `WalletRequestError` with `declined` and `walletMessage` when
   * the wallet answered with a plain object.
   */
  connectWallet(key: KnownOrdinalWalletType): Observable<WalletInfo> {
    return this.findConnector(key).connect(this.network).pipe(
      catchError((err: unknown) => throwError(() => toWalletRequestError(err))),
      tap(walletInfo => this.storageService.setValue(LAST_CONNECTED_WALLET, JSON.stringify(walletInfo))),
      tap(walletInfo => this.connectedWallet$.next(walletInfo)),
      tap(walletInfo => this.armAccountChangeSubscription(walletInfo.type)),
    );
  }

  connectFakeWallet(walletInfo: WalletInfo): void {
    this.storageService.setValue(LAST_CONNECTED_WALLET, JSON.stringify(walletInfo));
    this.connectedWallet$.next(walletInfo);
  }

  /**
   * Connect a watch-only wallet from a pasted account extended public
   * key (xpub / ypub / zpub / tpub / …). No signing key enters the
   * browser: the SDK derives the wallet's identity from the public key,
   * and the user signs each operation's PSBT in their own wallet
   * (Sparrow, Coldcard, Ledger, …) via the
   * export/paste bridge (`promptForSignedPsbt` on the operation calls).
   *
   * Derives the receive window and auto-picks the active identity by
   * probing on-chain state, because a cat can sit at any derivation
   * index (the Genesis Cat is not necessarily at index 0). The `probe`
   * callback is consumer-wired to electrs (+ the cat index): the SDK
   * owns the derive + rank, the consumer owns the I/O, so all three
   * consumer sites share one identical derivation and auto-pick.
   *
   * v1 identity model is single-account Taproot (the same model OKX
   * proves in this codebase). `scriptType` is required only for a
   * script-type-ambiguous prefix (plain xpub/tpub — pass `p2tr` for a
   * taproot account); SLIP-132 prefixes (ypub/zpub/…) imply it.
   *
   * Emits the assembled `WalletInfo` and pushes it to
   * `connectedWallet$`, exactly like `connectWallet`, so every existing
   * consumer flow treats a watch-only wallet like any other connected
   * wallet. Account-change arming is a no-op (there is no injected
   * provider to subscribe to).
   */
  connectXpub(args: {
    extendedPublicKey: string;
    scriptType?: WatchOnlyScriptType;
    gapLimit?: number;
    probe: (address: string) => Promise<AddressProbe>;
    /**
     * Override the auto-picked identity from the scanned window. Use it to
     * show the user the scan, let them choose a different funding/ordinals
     * address, and connect with that choice in ONE call (no re-scan). The
     * addresses MUST come from `scan.scanned` (derived from the same account
     * key) so the identity is never an on-chain-lookup value. Omit for the
     * default auto-pick (cat-bearing / highest-funded).
     */
    pickIdentity?: (scan: WatchOnlyScanResult) => { ordinals: WatchOnlyAddress; payment: WatchOnlyAddress };
  }): Observable<WalletInfo> {
    return from(scanWatchOnly({
      extendedPublicKey: args.extendedPublicKey,
      network: this.network,
      scriptType: args.scriptType,
      gapLimit: args.gapLimit,
      probe: args.probe,
    })).pipe(
      switchMap((scan) => {
        const pick = args.pickIdentity
          ? args.pickIdentity(scan)
          : { ordinals: scan.ordinals, payment: scan.payment };
        return this.connectFromScan(scan, pick);
      }),
    );
  }

  /**
   * Connect a watch-only wallet from an ALREADY-COMPLETED scan and a chosen
   * identity: the second half of {@link connectXpub}, split out so a consumer
   * can run an INTERACTIVE review between scan and connect (scan, show the
   * auto-picked addresses, let the user override the funding/ordinals address,
   * then connect the confirmed pick) without re-scanning or re-implementing
   * the `WalletInfo` assembly — the exact place the ordinals/payment split
   * drifts if each consumer hand-rolls it.
   *
   * The chosen addresses MUST come from `scan.scanned` (derived from the same
   * account key), so a watch-only identity is never an on-chain-lookup value.
   * Emits an error if either address is absent from the scan.
   *
   * Assembles the `WalletInfo`, persists it, and pushes it to
   * `connectedWallet$`, exactly like `connectXpub` / `connectWallet`.
   */
  connectFromScan(
    scan: WatchOnlyScanResult,
    identity: { ordinals: WatchOnlyAddress; payment: WatchOnlyAddress },
  ): Observable<WalletInfo> {
    return defer(() => {
      const scanned = new Set(scan.scanned.map(s => s.address.address));
      if (!scanned.has(identity.ordinals.address) || !scanned.has(identity.payment.address)) {
        return throwError(() => new Error(
          'connectFromScan: chosen ordinals/payment addresses must come from scan.scanned',
        ));
      }
      const info: WalletInfo = {
        type: KnownOrdinalWalletType.xpub,
        ordinalsAddress: identity.ordinals.address,
        ordinalsPublicKey: identity.ordinals.publicKeyHex,
        paymentAddress: identity.payment.address,
        paymentPublicKey: identity.payment.publicKeyHex,
        // The watch-only signer (psbtExportSigner) ships, so mint flows that
        // gate on this proceed to the export/paste bridge.
        signingSupported: true,
      };
      this.storageService.setValue(LAST_CONNECTED_WALLET, JSON.stringify(info));
      this.connectedWallet$.next(info);
      this.armAccountChangeSubscription(info.type);
      return of(info);
    });
  }

  /** Forgets the wallet, also in the storage. Never opens a window: connecting again starts with a click. */
  disconnectWallet(): void {
    this.tearDownAccountChangeSubscription();
    this.storageService.removeItem(LAST_CONNECTED_WALLET);
    this.connectedWallet$.next(null);
  }

  /**
   * Sign a UTF-8 message with the connected wallet's ordinals key via
   * BIP-322. Consumers hand in `{address, message, network}` (usually
   * `address = wallet.ordinalsAddress`, `network = this.network`) and
   * get back the base64 signature. Dispatches to the appropriate
   * `WalletSigner.signMessage` under the hood; wallets whose
   * signMessage isn't wired yet emit a "not supported" error the
   * caller surfaces to the user.
   *
   * Address-drift protection (finding #11 fix, 2026-07-25). Some
   * wallets' `signMessage` API takes no address arg and just signs
   * under whatever the wallet's UI currently has selected (Unisat,
   * Leather, others). If the user account-switches between the
   * caller reading `wallet.ordinalsAddress` and the wallet actually
   * signing, the returned sig is a valid BIP-322 sig against a
   * different key — every downstream verify (backend session guard,
   * orderbook ask verify) fails with a confusing error even
   * though the wallet reported success.
   *
   * Two gates catch the drift:
   *
   *   1. Pre-dispatch: `input.address` MUST match the currently-
   *      cached `wallet.ordinalsAddress`. If not, throw before
   *      calling the signer — no wallet round-trip wasted.
   *
   *   2. Post-verify: after the signer returns, verify the sig
   *      against `input.address` using the SDK's BIP-322 primitive.
   *      Catches the case where the cache was right but the wallet
   *      itself signed with a different key (user switched inside
   *      the wallet UI mid-request). ~1 ms schnorr, cheap.
   *
   * Used by the CAT-21 orderbook flow to prove seller ownership,
   * by the session-token capability layer for orderbook mutations,
   * and by any future BIP-322 auth surface.
   */
  signMessage(input: SignMessageArgs): Observable<SignMessageResult> {
    const wallet = this.connectedWallet$.getValue();
    if (!wallet) {
      return new Observable<SignMessageResult>((observer) => {
        observer.error(new Error('No wallet connected'));
      });
    }
    if (wallet.ordinalsAddress !== input.address) {
      return new Observable<SignMessageResult>((observer) => {
        observer.error(new Error(
          `signMessage: caller-requested address ${input.address} does not match ` +
          `the connected wallet's ordinals address ${wallet.ordinalsAddress}. ` +
          `Reconnect the intended wallet and retry.`,
        ));
      });
    }
    return findSignerOrThrow(wallet.type).signMessage(input).pipe(
      map((result) => {
        const verify = verifyBip322Signature({
          address: input.address,
          message: input.message,
          signatureBase64: result.signature,
        });
        if (verify.ok === true) {
          return result;
        }
        throw new Error(
          `signMessage: returned signature does not verify against ${input.address} ` +
          `(reason: ${verify.reason}). The wallet may have signed under a different ` +
          `account than the one you connected; reconnect the intended account and retry.`,
        );
      }),
    );
  }

  /**
   * Subscribe to the connector's `onAccountChange` (if exposed). When
   * the wallet emits an account / network / disconnect event we
   * re-call `connect()` silently — most wallets return the current
   * account without a popup once the user has previously approved.
   * The fresh WalletInfo overwrites the cached one, so the UI
   * updates automatically through `connectedWallet$`. On failure we
   * disconnect (the wallet has lost the connection).
   */
  private armAccountChangeSubscription(type: KnownOrdinalWalletType): void {
    this.tearDownAccountChangeSubscription();
    // Soft lookup — a stale LAST_CONNECTED_WALLET pointing at a wallet
    // whose connector was retired (e.g. `binance` after it left the
    // roster) would otherwise throw synchronously in the constructor
    // and wedge construction on hard reload with no recovery path. If the
    // connector is gone, silently skip re-arming; the cached wallet
    // stays in place until the user explicitly disconnects.
    const connector = walletConnectors.find(c => c.providerId === type);
    if (!connector || !connector.onAccountChange) return;
    this.accountChangeUnsubscribe = connector.onAccountChange(() => {
      connector.connect(this.network).subscribe({
        next: (info) => {
          this.storageService.setValue(LAST_CONNECTED_WALLET, JSON.stringify(info));
          this.connectedWallet$.next(info);
        },
        // Don't disconnect on a transient reconnect error. Xverse fires
        // onAccountChange repeatedly on regtest (and on hot chain-changes
        // in general); each fire re-calls `connect()`, which triggers a
        // fresh sats-connect popup. If that popup doesn't complete before
        // the observable errors, disconnecting drops LAST_CONNECTED_WALLET
        // and next(null)s — then the next onAccountChange fires connect
        // again → next(wallet), causing downstream utxos$/simulations$ to
        // flap between idle/ready fast enough that consumer UIs never
        // settle their found-funds banner. Keep the cached wallet in
        // place; the user can explicitly Disconnect if they want.
        error: (err) => {
          console.warn('[wallet.service] onAccountChange reconnect failed; keeping cached wallet', err);
        },
      });
    });
  }

  private tearDownAccountChangeSubscription(): void {
    if (this.accountChangeUnsubscribe) {
      this.accountChangeUnsubscribe();
      this.accountChangeUnsubscribe = null;
    }
  }

  requestWalletConnect(): void {
    this.walletConnectRequested$.next(true);
  }
}
