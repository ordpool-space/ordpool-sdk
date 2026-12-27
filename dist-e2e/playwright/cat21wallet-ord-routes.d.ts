import type { BrowserContext, Page } from '@playwright/test';
/**
 * The cat21-ord instance Cat21 Wallet reads: `https://ord.cat21.space`, a
 * constant in the wallet (`CAT21_ORD_DEFAULT_BASE_URL`,
 * `packages/services/src/infrastructure/api/cat21-ord/cat21-ord-api.utils.ts`).
 * The wallet has no setting that moves it.
 */
export declare const CAT21_WALLET_ORD_HOST: RegExp;
/**
 * The full ord instance Cat21 Wallet reads for inscriptions, runes and rare sats:
 * `https://ord.ordpool.space` (`ORDPOOL_ORD_DEFAULT_BASE_URL`, same file). Its
 * content scan asks both for every coin of a request, on regtest too
 * (`apps/extension/src/app/features/plain-send-coins/content-index-endpoints.ts`).
 */
export declare const CAT21_WALLET_FULL_ORD_HOST: RegExp;
/**
 * A mainnet address as the regtest address of the same output script, or
 * `null` for anything that is not a mainnet address.
 */
export declare function mainnetAddressOnRegtest(segment: string): string | null;
/**
 * The regtest URL that answers one of the wallet's requests to `ord.cat21.space`
 * or `ord.ordpool.space`: same path and query on `ordUrl`, with every mainnet
 * address in the path replaced by its regtest twin.
 *
 * The wallet runs on mainnet, so it asks for its mainnet addresses (the
 * dashboard's `GET /address/<address>` per account). The specs fund and mint
 * at the regtest addresses of the same keys, and a regtest ord refuses a
 * mainnet address (`require_network`), so the address is translated and the
 * answer is the regtest chain's own: the outputs, inscriptions and cat numbers
 * the specs created there. `/address` answers carry no address string, so the
 * body needs no translation back.
 */
export declare function cat21OrdRegtestUrl(url: URL, ordUrl: string): string;
/**
 * True when `installCat21WalletOrdRoutes` runs on `context`, which makes every
 * extension page in it a Cat21 Wallet page.
 */
export declare function hasCat21WalletOrdRoutes(context: BrowserContext): boolean;
/**
 * Answer Cat21 Wallet's ord reads from the two ords the regtest stack runs,
 * instead of production: `ord.cat21.space` from cat21-ord, `ord.ordpool.space`
 * from stock ord.
 *
 * Each request is forwarded to `ordUrl` or `ordStockUrl` (default: the regtest
 * helpers' functions of that name) with its mainnet addresses translated
 * (`cat21OrdRegtestUrl`), and the regtest ord's response is returned to the
 * wallet as it came. An ord that is not running fails the request rather than
 * falling back to production, so the stack has to run both
 * (`--with-cat21-ord --with-ord-stock`).
 *
 * Install right after the context launches, before onboarding: the dashboard
 * reads `/address` for every account as soon as the wallet is unlocked.
 */
export declare function installCat21WalletOrdRoutes(context: BrowserContext, opts?: {
    ordUrl?: string;
    ordStockUrl?: string;
}): Promise<void>;
/**
 * Cat21 Wallet's reads and writes on mainnet: every request to `https://api.ordpool.space/api/`.
 * What it makes there (b15f8ed11, from its code): address reads (`/address/:a`, `/txs` paged with
 * `?after_txid=`, `/utxo`), transaction reads (`/tx/:txid`, `/txs/outspends?txids=`), the
 * broadcast (`POST /tx`), and ordpool backend reads (`/v1/fees/precise`, `/v1/prices`,
 * `/v1/historical-price`).
 */
export declare const CAT21_WALLET_API_HOST: RegExp;
/**
 * The bitcoin API of the wallet's regtest network, a constant in the wallet (`bitcoinUrl` in
 * `packages/models/src/network/network.model.ts`). It is electrs' port in slot 0, so in every other
 * slot, and where rbitcoin serves the chain, the stack's Esplora server answers elsewhere.
 */
export declare const CAT21_WALLET_REGTEST_API_HOST: RegExp;
/** A regtest address as the mainnet address of the same output script, or `null` for anything else. */
export declare function regtestAddressOnMainnet(address: string): string | null;
/**
 * Where one of the wallet's requests to api.ordpool.space goes on the regtest stack, or `null` when
 * nothing there answers it (the route then aborts it):
 * - `/api/address/:a[/txs|/utxo][...]`: the regtest esplora, for the regtest twin of the address;
 * - `/api/tx` (the broadcast), `/api/tx/:txid[...]`, `/api/txs/outspends`: the regtest esplora as
 *   they are (txids are the same on every network);
 * - `/api/v1/fees/precise`, `/api/v1/prices`: `backendUrl`, the fees stub, when the lane runs one.
 * Everything else, `/api/v1/historical-price` included, has no regtest answer.
 */
export declare function walletApiRegtestUrl(url: URL, targets: {
    esploraUrl: string;
    backendUrl?: string;
}): string | null;
/**
 * Where one of the wallet's requests to its regtest bitcoin API goes on the stack, or `null` when
 * nothing there answers it: the fee rates (`/v1/fees/precise`) to `backendUrl`, the fees stub, when
 * the lane runs one; everything else to the regtest esplora as it is, its addresses are regtest ones.
 */
export declare function walletRegtestApiUrl(url: URL, targets: {
    esploraUrl: string;
    backendUrl?: string;
}): string | null;
/**
 * An esplora answer with every address in it (`address`, `scriptpubkey_address`) as its mainnet
 * twin, so the wallet finds its own mainnet addresses in what it reads.
 */
export declare function electrsAnswerOnMainnet(body: unknown): unknown;
/**
 * Answer Cat21 Wallet's requests to `api.ordpool.space/api/` from the regtest stack instead of
 * production (`walletApiRegtestUrl`): esplora for addresses, transactions and the broadcast, the
 * fees stub for fees and prices when the lane passes its `backendUrl`. An address esplora never saw
 * answers its own empty list. A JSON answer from esplora goes back with its addresses on mainnet
 * (`electrsAnswerOnMainnet`). A request nothing on the stack answers is aborted, never sent on.
 * The wallet's regtest network has a bitcoin API of its own (`CAT21_WALLET_REGTEST_API_HOST`), which
 * it asks about the coins of a regtest request; it is answered the same way, with regtest addresses.
 * The WebSocket (`wss://api.ordpool.space/api/v1/ws`) is not routed and stays blocked.
 *
 * Install right after the context launches, with `installCat21WalletOrdRoutes`.
 */
export declare function installCat21WalletApiRoutes(context: BrowserContext, opts?: {
    esploraUrl?: string;
    backendUrl?: string;
}): Promise<void>;
/**
 * Whether the browser cancelled `request` because its page navigated away or
 * closed (`net::ERR_ABORTED`): its page no longer waits for an answer, so there
 * is none to forward, and `route.fetch` rejects for it. Any other failure,
 * such as the regtest cat21-ord refusing the connection, is not this.
 */
export declare function wasCancelledByItsPage(request: {
    failure(): {
        errorText: string;
    } | null;
}): boolean;
/**
 * Close a Cat21 Wallet page without sending its pending cat21-ord reads to the
 * network.
 *
 * A page closed while `installCat21WalletOrdRoutes` forwards one of its reads
 * leaves that read paused in the browser; when the page's DevTools session
 * goes away the browser lets it continue to `ord.cat21.space`, where the
 * offline launch blocks it, and it shows in the net log as blocked. Navigating
 * the page away first makes the browser cancel those reads (`net::ERR_ABORTED`)
 * before anything is sent, and only then is the page closed.
 */
export declare function closeCat21WalletPage(page: Page): Promise<void>;
//# sourceMappingURL=cat21wallet-ord-routes.d.ts.map