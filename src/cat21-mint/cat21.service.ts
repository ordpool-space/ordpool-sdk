import { hex } from '@scure/base';
import { checkedUtxos } from '../cat21-core/dedupe-utxos.js';
import { coinByCoin } from '../cat21-core/slots.js';
import * as btc from '@scure/btc-signer';
import {
  catchError,
  EMPTY,
  firstValueFrom,
  forkJoin,
  from,
  interval,
  map,
  mergeMap,
  Observable,
  of,
  shareReplay,
  startWith,
  switchMap,
  tap,
  throwError,
} from 'rxjs';

import { hasTxid } from '../cat21-script/prepare-cat21-input.js';
import { Network, toScureNetwork } from '../network.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { roundRecommendedFees } from '../cat21-fee/fee-rate-display.js';
import { Cat21SdkConfig } from './cat21-sdk-config.js';
import { fetchJson, fetchText, postTxHex } from './http-fetch.helper.js';
import {
  createTransaction,
  getDummyKeypair,
  isSegWit,
  simulateMintTransaction,
} from './cat21.service.helper.js';
import {
  MempoolTx,
  PendingMintsReading,
  RecommendedFees,
  SimulateTransactionResult,
  TxnOutput,
} from './cat21.service.types.js';
import {
  gcFirstSeen,
  selectMatchingPendingMints,
} from './pending-mints.helper.js';
import { assertScanNetwork } from './content-scan-setting.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';
import { consentedMint } from '../cat21-core/mint.core.js';
import type { AssetConsent } from '../cat21-core/asset-consent.js';
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';

/**
 * How often `pendingMints$` polls electrs for each subscribed address
 * set. 30s is the documented cadence in PLAN-cat21-mint-port.md;
 * mempool turnover for CAT-21 mints is on the order of minutes so this
 * gives a quick-enough surface without hammering the upstream.
 */
const PENDING_MINTS_POLL_MS = 30_000;

/**
 * How often `recommendedFees$` polls the mempool fees endpoint. Same
 * 30s cadence — the user picks a fee once per mint, the value only
 * needs to be reasonably fresh.
 *
 * The endpoint is `/api/v1/fees/precise`, the same numbers mempool's
 * websocket pushes to ordpool.space's fee bar (`getPreciseRecommendedFee`).
 * `/api/v1/fees/recommended` rounds every tier up to a whole sat/vB with a
 * floor of 1, so a page on it shows "1 1 1 3" where ordpool.space shows
 * "0.2 0.68 1.44 2.72" for the same mempool. Each tier then goes through
 * `roundFeeRate`, the family's two-decimal display rule.
 */
const RECOMMENDED_FEES_POLL_MS = 30_000;

/** Throws unless every tier of the answer is a rate. */
function checkedFees(fees: RecommendedFees): RecommendedFees {
  const tiers = [fees.fastestFee, fees.halfHourFee, fees.hourFee, fees.economyFee, fees.minimumFee];
  if (!tiers.every((rate) => Number.isFinite(rate) && rate >= 0)) throw new Error('the fee rates are incomplete');
  return fees;
}

/**
 * The time limit of a request that is asked again every `pollMs`. It ends well
 * before the next turn: a poll drops the running request when its turn comes,
 * so a limit as long as the turn would leave a server that stopped answering
 * unreported.
 */
const polledReadLimit = (pollMs: number): { timeoutMs: number } => ({ timeoutMs: pollMs * 2 / 3 });


/**
 * Stateful `Observable`-returning client for the CAT-21 mint flow (utxo
 * lookups, raw-tx fetch, broadcast, mempool polling, PSBT build + sign). Plain
 * class: the consumer passes the SDK config + network to the constructor and
 * owns the instance. HTTP is native `fetch` (via `http-fetch.helper`); RxJS is
 * the reactivity surface, so any consumer (a frontend, a bot, a CLI) subscribes
 * the same way.
 */
export class Cat21Service {

  private readonly network: Network;
  readonly mempoolApiUrl: string;
  /**
   * The fee rates, read again every 30 s. It never ends with an error; until
   * the first reading succeeds it has no value, so a page that needs one to
   * go on gives itself a start value.
   */
  readonly recommendedFees$: Observable<RecommendedFees>;

  private txHexCache: { [transactionId: string]: string } = {}; // Cache object

  /** Reads where cats and inscriptions sit on the funding coin of a mint (`createCat21Transaction`). */
  private readonly catUtxoContent: CatUtxoContentPort;

  /**
   * `ports.catUtxoContent` reads where cats and inscriptions sit on a mint's
   * funding coin; omitted, the SDK's own scanner reads both indexes of
   * `config` fresh on every mint.
   */
  constructor(config: Cat21SdkConfig, network: Network, ports: { catUtxoContent?: CatUtxoContentPort } = {}) {
    assertScanNetwork(config.contentScan, network, 'Cat21Service');
    this.network = network;
    this.catUtxoContent = ports.catUtxoContent ?? new UtxoContentScanner(config);
    this.mempoolApiUrl = config.mempoolApiUrl;
    // Assigned here (not as a field initializer) so `mempoolApiUrl` is set
    // first — field initializers would run before the constructor sets it.
    this.recommendedFees$ = interval(RECOMMENDED_FEES_POLL_MS).pipe(
      startWith(0),
      switchMap(() => fetchJson<RecommendedFees>(`${this.mempoolApiUrl}/api/v1/fees/precise`, polledReadLimit(RECOMMENDED_FEES_POLL_MS), 'default')
        // A reading that fails, or that lacks a tier, gives no value: the last one stays, and the next one is asked for as usual.
        .pipe(map((fees) => roundRecommendedFees(checkedFees(fees))), catchError(() => EMPTY))),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }

  /**
   * Get the list of unspent transaction outputs associated with the address/scripthash.
   * Available fields: txid, vout, value, and status (with the status of the funding tx).
   *
   * If the address is non-segwit, then we als fetch the transaction hex to be able
   * to construct the input later on
   *
   * @param address The Bitcoin address to query.
   * @returns An Observable of UTXO array.
   * @see https://github.com/Blockstream/esplora/blob/master/API.md#get-addressaddressutxo
   */
  public getUtxos(address: string): Observable<TxnOutput[]> {

    if (!address) {
      // Observable-error, NOT a synchronous throw: `switchMap` /
      // `combineLatest` catchError chains upstream only see errors
      // that come through the Observable, and orchestrator's
      // `utxos$` sticks in `loading-utxos` forever if this factory
      // throws before returning an Observable.
      return throwError(() => new Error('No wallet connected'));
    }

    const $utxos = fetchJson<TxnOutput[]>(`${this.mempoolApiUrl}/api/address/${address}/utxo`)
      .pipe(map(checkedUtxos));

    if (isSegWit(address)) {
      return $utxos;
    }

    return $utxos.pipe(mergeMap((utxos) => this.withPreviousTransactions(utxos)));
  }

  /**
   * The coins with the transactions they come from, each transaction read once
   * and a few at a time (`coinByCoin`). A coin whose transaction cannot be read
   * comes back without one: it is then listed as not checked (`readPayingCoins`)
   * and does not take the other coins with it.
   */
  private async withPreviousTransactions(utxos: TxnOutput[]): Promise<TxnOutput[]> {
    const read = new Map<string, string>();
    await coinByCoin([...new Set(utxos.map((utxo) => utxo.txid))], async (txid) => {
      const transactionHex = await firstValueFrom(this.getTransactionHex(txid)).catch(() => null);
      if (transactionHex === null) return;
      read.set(txid, transactionHex);
      // The coin is refused with these bytes; the next reading asks again.
      if (!hasTxid(transactionHex, txid)) delete this.txHexCache[txid];
    });
    return utxos.map((utxo) => {
      const transactionHex = read.get(utxo.txid);
      return transactionHex === undefined ? utxo : { ...utxo, transactionHex };
    });
  }

  /**
   * Returns a transaction serialized as hex (cached).
   * @param transactionId The Bitcoin transaction ID.
   * @returns An Observable of the transaction serialized as a hex string.
   * @see https://github.com/Blockstream/esplora/blob/master/API.md#get-txtxidhex
   */
  public getTransactionHex(transactionId: string): Observable<string> {

    const cachedHex = this.txHexCache[transactionId];
    if (cachedHex) {
      return of(cachedHex);
    }

    return fetchText(`${this.mempoolApiUrl}/api/tx/${transactionId}/hex`).pipe(
      tap((hex) => {
        this.txHexCache[transactionId] = hex;
      })
    );
  }

  /**
   * POST /tx
   * Broadcast a raw transaction to the network.
   * @param hexPayload The transaction should be provided as hex in the request body.
   * @returns The txid. An error says that nothing was sent, except a `BroadcastOutcomeUnknownError`: then the
   * transaction may be out, and it is looked up before anything is sent again.
   * @see https://github.com/Blockstream/esplora/blob/master/API.md#post-tx
   */
  postTransaction(hexPayload: string): Observable<string> {
    return postTxHex(`${this.mempoolApiUrl}/api/tx`, hexPayload);
  }

  /**
   * Constructs a fake CAT-21 mint transaction,
   * finalizes the txn and receives the vsize
   *
   * Throws an Error if paymentOutput has not enough funds!
   * - 'Insufficient funds for transaction' via the createTransaction
   * - 'Outputs spends more than inputs amount' when we finalize (second safety net)
   */
  simulateTransaction(
    walletType: KnownOrdinalWalletType,
    recipientAddress: string,

    paymentOutput: TxnOutput,
    paymentAddress: string,
    paymentPublicKey: Uint8Array,
    transactionFee: bigint
  ): SimulateTransactionResult {
    // Delegates to the framework-agnostic helper — one implementation shared
    // with the wallet + every other consumer (`simulateMintTransaction`).
    return simulateMintTransaction(
      walletType,
      recipientAddress,
      paymentOutput,
      paymentAddress,
      paymentPublicKey,
      transactionFee,
      this.network,
    );
  }

  /**
   * Parse a PSBT, dummy-sign input 0 with the well-known dummy key,
   * finalise, and return the scure Transaction. Used to measure a
   * candidate tx's vsize during fee resolution (`resolveCatTxFee`).
   *
   * The dummy key is the SDK's well-known fixed key (`getDummyKeypair`);
   * the signature is structurally valid, but its DER length (70 to 72)
   * depends on the message, so read the size through
   * `vsizeWithMaxSignatures`, not `tx.vsize`. Simulation only; never
   * broadcast.
   */
  dummySignAndFinalize(psbtBytes: Uint8Array): btc.Transaction {
    const tx = btc.Transaction.fromPSBT(psbtBytes);
    const { dummyPrivateKey } = getDummyKeypair(toScureNetwork(this.network));
    tx.signIdx(dummyPrivateKey, 0, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
    tx.finalize();
    return tx;
  }

  /**
   * Constructs a PSBT with a CAT-21 mint transaction,
   * prompts the user to sign it and broadcasts the transaction.
   *
   * Emits the broadcast `txId` and nothing else — the consumer already
   * has every other field it passed in (wallet, addresses) and the
   * network is known from the injected `bitcoinNetwork` token. Pending
   * mempool tracking after broadcast is the consumer's job (see
   * `pendingMints$`).
   */
  createCat21Transaction(
    walletType: KnownOrdinalWalletType,
    recipientAddress: string,

    paymentOutput: TxnOutput,
    paymentAddress: string,
    paymentPublicKey: Uint8Array,
    transactionFee: bigint,

    // Watch-only (xpub) signers bridge to user-mediated signing via this
    // export/paste callback; injected browser-wallet signers ignore it.
    // Required for a `xpub` wallet — psbtExportSigner throws without it.
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Observable<string>,

    // Confirmations that the new cat goes onto a sat of the funding coin that
    // already carries a cat or an inscription (`consentRequestsOf` on the
    // refusal). Omitted means none: such a funding coin is refused before
    // anything is signed.
    assetConsents?: ReadonlyArray<AssetConsent>,
  ): Observable<{ txId: string }> {

    // create the real transaction
    const { tx } = createTransaction(
      walletType,
      recipientAddress,

      paymentOutput,
      paymentPublicKey,
      paymentAddress,
      transactionFee,
      false, // no simulation
      this.network
    );

    // PSBT as Uint8Array
    const psbtBytes = tx.toPSBT(0);

    // What sits on the funding coin's first sat, the one the new cat goes
    // onto, is read and must be confirmed before the wallet is asked.
    const checked = from(consentedMint(
      { network: this.network, paymentAddress, assetConsents },
      paymentOutput,
      psbtBytes,
      this.catUtxoContent,
    ));
    const signer = findSignerOrThrow(walletType);
    const result = checked.pipe(switchMap(() => signer.signSingleFundingInput({
      psbtBytes,
      paymentAddress,
      // Enables the wallet-side-address shim so Unisat/Wizz/OKX see
      // their mainnet-view address in `toSignInputs` even when the app
      // carries a bcrt address on regtest. On mainnet the app address
      // already IS the mainnet address, so this is a no-op there. Same
      // wiring the inscribe orchestrator uses.
      paymentPublicKey: hex.encode(paymentPublicKey),
      network: this.network,
      broadcast: (txHex: string) => this.postTransaction(txHex),
      promptForSignedPsbt,
    })));

    return result;
  }

  /**
   * Stream of CAT-21 mints currently in the mempool whose first output
   * is addressed to one of the supplied addresses.
   *
   * Polls electrs every 30s for as long as anyone is subscribed. The
   * SDK does NOT auto-stop on wallet disconnect — the consumer
   * unsubscribes (e.g. by switching to a fresh observable when the
   * wallet changes, or destroying the component) to stop polling.
   *
   * Cross-device awareness: because the source of truth is the
   * mempool (not localStorage), a mint started from another device is
   * picked up by the next poll cycle.
   *
   * An address that could not be read makes the reading incomplete
   * (`complete: false`) and keeps the mints of its last reading, so a waiting
   * cat does not vanish from a page because a server did not answer.
   *
   * Empty `addresses` is one complete, empty reading: no polling, no
   * subscription overhead. Useful when a component renders before a
   * wallet is connected.
   *
   * Each call to this method returns a fresh observable with its own
   * polling chain. Multiple subscribers of the SAME returned
   * observable share the chain via `shareReplay({refCount:true})`.
   */
  pendingMints$(addresses: string[]): Observable<PendingMintsReading> {
    if (addresses.length === 0) return of({ mints: [], complete: true });

    const querySet = new Set(addresses);
    // First-seen timestamps, kept in the closure across poll cycles
    // so a tx that's been in the mempool for several intervals reports
    // when we first saw it — not when the latest poll fired.
    const firstSeen = new Map<string, string>();
    const lastRead = new Map<string, MempoolTx[]>();

    return interval(PENDING_MINTS_POLL_MS).pipe(
      startWith(0),
      switchMap(() => {
        const requests = addresses.map((addr) =>
          fetchJson<MempoolTx[]>(`${this.mempoolApiUrl}/api/address/${addr}/txs/mempool`, polledReadLimit(PENDING_MINTS_POLL_MS))
            .pipe(
              tap((txs) => lastRead.set(addr, txs)),
              map(() => true),
              catchError(() => of(false)),
            ),
        );
        return forkJoin(requests);
      }),
      map((read) => {
        const arrays = addresses.map((addr) => lastRead.get(addr) ?? []);
        const nowIso = new Date().toISOString();
        const mints = selectMatchingPendingMints(arrays, querySet, firstSeen, nowIso);

        // GC entries that left the mempool (mined) so the closure
        // doesn't accumulate stale txids across a long session.
        const currentIds = new Set<string>();
        for (const arr of arrays) for (const tx of arr) currentIds.add(tx.txid);
        gcFirstSeen(firstSeen, currentIds);

        return { mints, complete: read.every(Boolean) };
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }
}
