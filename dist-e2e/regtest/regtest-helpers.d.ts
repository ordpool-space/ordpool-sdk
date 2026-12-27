import { esploraUrl } from '../stack-ports';
import type { RpcAddressInfo, RpcRawTransaction, RpcUnspent } from './rpc-types';
import * as btc from '@scure/btc-signer';
/** The base URLs of the regtest stack's HTTP services. */
export interface RegtestServiceUrls {
    /** The Esplora server the stack asks (`esploraServer`, `stack-ports.ts`). */
    esplora: string;
    /** cat21-ord (`--index-cat21`). */
    ord: string;
    /**
     * Stock ord (no `--index-cat21`), service `ord-stock` in
     * docker-compose.regtest.yml. The `inscribe-ord-indexing-roundtrip` spec
     * uses it to verify a real upstream ord recognises the SDK's inscriptions.
     */
    ordStock: string;
    /** The real ordpool backend (compose profile `ordpool-backend`). */
    ordpoolBackend: string;
    /** `regtest/fees-esplora-stub.mjs`. */
    feesStub: string;
    /** The SDK harness page (`playwright/fixtures-server.js`), no trailing slash. */
    harness: string;
    /** A consumer's static app server. */
    app: string;
    /** A consumer's own backend process. */
    appBackend: string;
}
/**
 * Where the regtest stack's services answer, read from `env`: the slot's host
 * ports (`E2E_*_HOST_PORT`, `stack-ports.ts`) on localhost, and for the chain
 * the `REGTEST_*_URL` overrides. Each address is worked out when it is read, so
 * loading this file needs no stack, and reading one that is not set throws.
 */
export declare function regtestServiceUrls(env?: NodeJS.ProcessEnv): RegtestServiceUrls;
export { esploraUrl };
/**
 * The `mempoolApiUrl` an SDK reader takes on regtest: the fees stub, which
 * answers esplora under /api like api.ordpool.space (it hands /api/* to
 * esplora), so a reader that builds its URL against the production form is
 * tested in it. The regtest jest config starts the stub (`mempool-api.global-setup`).
 */
export declare const mempoolApiUrl: () => string;
/** Base URL of the regtest cat21-ord (`--index-cat21`), as the specs and helpers reach it. */
export declare const ordUrl: () => string;
/** Base URL of the regtest stock ord. */
export declare const ordStockUrl: () => string;
/** The SDK harness page, as the wallet specs open it. */
export declare const harnessUrl: () => string;
export interface FundedAccount {
    address: string;
    wif: string;
}
export declare function getFundedAccount(): FundedAccount;
/** Run a bitcoin-cli command inside the bitcoind container. */
/**
 * Pipe a `bitcoin-cli` command into the regtest container. Args go
 * through execFileSync (no shell), so JSON payloads with braces and
 * colons don't need extra escaping.
 */
export declare function rpc(...args: string[]): string;
/**
 * `rpc()` plus `JSON.parse`, with the response TYPED at the boundary instead of
 * cast at every call site. The caller names the shape once; a drifting field is
 * then a compile error rather than an `unknown` nobody checked.
 *
 * Typed readers for the four shapes this family actually parses are below; use
 * those in preference to naming a shape inline.
 */
export declare function rpcJson<T>(...args: string[]): T;
/** `getrawtransaction <txid> true`, typed. */
export declare function rpcRawTransaction(txid: string): RpcRawTransaction;
/** `listunspent <minconf>` on the funded regtest wallet, typed. */
export declare function rpcListUnspent(minConf?: number): RpcUnspent[];
/** `getaddressinfo <address>` on the funded regtest wallet, typed. */
export declare function rpcAddressInfo(address: string): RpcAddressInfo;
/**
 * Blocks until bitcoind knows every transaction the Esplora server has accepted
 * (`waitForNodeMempool`). `postTx` and `mineBlocks` do it themselves; a spec that
 * sends another way calls it before it asks bitcoind about the transaction.
 * `ORDPOOL_E2E_LOSS_FILE` is the run's `lossFile`; without it every call waits for itself.
 */
export declare function waitForRelay(): void;
/**
 * Mine N blocks to a throwaway address. Returns the new tip height. What the
 * Esplora server has accepted by now is in the first of them.
 */
export declare function mineBlocks(n: number): number;
/**
 * Fund `address` with a freshly MINED coinbase output, then mature it.
 *
 * A normal `sendtoaddress` draws from whatever the shared wallet happens to
 * hold, and on a chain indexed with `--index-cat21` that coin's sats may have
 * passed through an `nLockTime=21` transaction. ord then reports the output as
 * inscribed, the wallet has no cardinal to spend, and `ord wallet send` refuses
 * with "wallet does not contain enough cardinal UTXOs" for a coin that esplora
 * shows as perfectly ordinary. Which UTXO the shared wallet picks varies per
 * run, so the failure is intermittent.
 *
 * Coinbase sats are newly issued and have passed through no transaction at all,
 * so they cannot carry a cat, an inscription or a rare sat. That makes this
 * deterministic where `sendtoaddress` is not.
 *
 * Costs 1 + `COINBASE_MATURITY` blocks, which is instant on regtest.
 */
export declare function fundWithFreshCoinbase(address: string): number;
/**
 * Mine a block that INCLUDES the given raw transactions, bypassing mempool
 * relay policy (the `generateblock` RPC). This is how a transaction relay
 * would reject — e.g. one carrying a sub-dust output — reaches the chain
 * out-of-band, exactly as a direct-to-miner submission (Slipstream / MARA)
 * would. Returns the new tip height.
 */
export declare function mineBlockWithRawTxs(rawTxHexes: string[]): number;
/**
 * Wait until esplora serves the block at `targetHeight`: the height, that
 * block's transactions, and what they spend and pay (`waitForEsploraBlock` says
 * why the height alone is not enough).
 */
export declare function waitForEsploraSync(targetHeight: number): Promise<void>;
/**
 * Mines `n` blocks and returns their tip once esplora and both ords have
 * indexed it. A content scan asks stock ord and cat21-ord about the same coin,
 * and one that is behind makes the coin count as not checked, so every helper
 * that hands out a coin mines its last block here. The stack must run both ords
 * (`--with-cat21-ord --with-ord-stock`).
 *
 * The height is enough for an ord: its updater writes a block's header, outputs,
 * inscriptions, sat ranges and runes in one database transaction, so `/status`
 * never reports a height whose outputs `/output` does not know. esplora has its
 * own wait for the block's transactions.
 */
export declare function mineIndexed(n?: number): Promise<number>;
/**
 * Wait for a UTXO matching `predicate` to appear at `address`.
 * `waitForEsploraSync` guarantees the block and its transactions;
 * esplora indexes them into per-address UTXO sets only after that. Any
 * spec that calls `getUtxos(addr)` immediately after
 * `mineBlocks(1)` + `waitForEsploraSync(tip)` is racing the
 * address-history pass.
 *
 * `description` is a short human-readable label of what the
 * predicate matches (e.g. `value=100_000_000`,
 * `txid=abc… value=100_000_000`). It surfaces in the timeout
 * error so the failure tells you which UTXO didn't show up.
 */
export declare function waitForUtxoMatching(address: string, predicate: (u: EsploraUtxo) => boolean, description: string): Promise<EsploraUtxo>;
/** Common case: poll for a UTXO of exactly `expectedSats`. */
export declare function waitForUtxoAt(address: string, expectedSats: number): Promise<EsploraUtxo>;
/**
 * Wait until esplora lists the output of `txid` worth `expectedSats` at
 * `address`: the coin a funding transaction just made, not any coin of that
 * value already there (a seeded coin of the same value would be taken for
 * it and spent twice).
 */
export declare function waitForUtxoOf(address: string, txid: string, expectedSats: number): Promise<EsploraUtxo>;
/**
 * Wait until esplora's address-history index lists `expectedTxid`
 * against `address` (in either the spending or receiving slot).
 * Use this when you need to assert on the SAME tx from multiple
 * addresses' perspectives (e.g. confirm a redirect inscription
 * landed at B and NOT at A) — once the recipient sees the txid,
 * the sender's view is reliably up-to-date from the same
 * esplora.
 */
export declare function waitForAddressTxIndexed(address: string, expectedTxid: string): Promise<void>;
/**
 * Wait until esplora no longer lists `txid` in the mempool of `address`.
 * After a block esplora answers with the new tip first and refreshes its
 * mempool next; in between it still lists the block's transactions there, so
 * `waitForEsploraSync` alone says nothing about this list.
 */
export declare function waitForLeftMempool(address: string, txid: string): Promise<void>;
export interface EsploraUtxo {
    txid: string;
    vout: number;
    value: number;
    status: {
        confirmed: boolean;
        block_height?: number;
        block_hash?: string;
        block_time?: number;
    };
}
export declare function getUtxos(address: string): Promise<EsploraUtxo[]>;
export declare function getTxHex(txid: string): Promise<string>;
/**
 * Pay `amountBtc` from the shared wallet to `paymentAddress` with the change at
 * vout 0, from one explicit input (the wallet's largest mature coin), and
 * broadcast it. Returns the txid; the payment is vout 1.
 *
 * ord hands a tx's input sats to its outputs in output order, so whatever sits
 * on the input's first sats stays in the change: a coinbase's block-first sat,
 * or an asset an earlier spec sent back to a wallet address (transfer and bid
 * specs do). `sendtoaddress` places the change at random and can hand those
 * sats to the payment.
 */
export declare function sendFromWalletChangeFirst(paymentAddress: string, amountBtc: number): string;
/** cat21-ord's keys of the cats on `outpoint` (`/output`'s `cats`). */
export declare function getCat21OrdOutputCats(outpoint: string): Promise<string[]>;
/**
 * Fund `paymentAddress` with `amountBtc` on COMMON (mid-block) sats, then wait
 * until esplora and BOTH ord instances have indexed the coin so the mint-time
 * funding-safety scan classifies it `clean` and the orchestrator auto-picks it.
 *
 * ord assigns a tx's input sats to its outputs FIFO by output order, and a
 * regtest coinbase's first sat is the block-first sat, which ord's `--index-sats`
 * rarity model reads as `uncommon`. A plain `sendtoaddress` randomizes the change
 * position, dropping that boundary sat onto the payment output about half the
 * time -> the coin classifies not-clean -> the funding-safety auto-pick excludes
 * it -> the mint has no clean coin to spend. `fundrawtransaction` with
 * `changePosition: 0` forces change to vout 0, so the boundary sat is absorbed by
 * change and the payment at vout 1 inherits later, common sats. A single explicit
 * input keeps exactly one boundary sat, which the vout-0 change fully absorbs.
 * Deterministic clean funding, regardless of which coinbase the wallet selects.
 */
export declare function fundCommonSats(paymentAddress: string, amountBtc: number): Promise<void>;
/** Sends a transaction through the Esplora server; its txid, once bitcoind knows it too. */
export declare function postTx(hexPayload: string): Promise<string>;
/**
 * Full Esplora-format transaction record. Includes the fields the
 * `ordpool-parser` Cat21ParserService consumes: `locktime`, `weight`,
 * `fee`, and `status.block_hash`.
 */
/**
 * One input of an esplora (esplora) transaction. NOT the `bitcoin-cli` shape:
 * esplora carries `prevout` / `scriptsig` / `witness` where the CLI carries
 * `scriptSig`, and the two are easy to confuse because both are called a vin.
 *
 * Captured from the live regtest esplora rather than transcribed. Partial by
 * design: an unread field is absent from the type rather than guessed at.
 */
export interface EsploraVin {
    txid: string;
    vout: number;
    sequence: number;
    is_coinbase: boolean;
    scriptsig: string;
    scriptsig_asm: string;
    witness: string[];
    /** `null` on a coinbase input, measured. */
    prevout: EsploraVout | null;
}
/**
 * One output of an esplora transaction.
 *
 * `value` is in SATS here, where `bitcoin-cli` reports BTC as a decimal on the
 * same-named field. And the script fields are LOWERCASE `scriptpubkey*`, not
 * the CLI's camelCase `scriptPubKey`: reading `scriptPubKey` off one of these
 * yields `undefined`, which typed as `unknown[]` compiled and silently
 * returned nothing.
 */
export interface EsploraVout {
    value: number;
    scriptpubkey: string;
    scriptpubkey_asm: string;
    scriptpubkey_type: string;
    /** Absent for a script type esplora cannot render as an address. */
    scriptpubkey_address?: string;
}
export interface EsploraTx {
    txid: string;
    version: number;
    locktime: number;
    vin: EsploraVin[];
    vout: EsploraVout[];
    size: number;
    weight: number;
    fee: number;
    status: {
        confirmed: boolean;
        block_height?: number;
        block_hash?: string;
        block_time?: number;
    };
}
/**
 * Wait until esplora has CONFIRMED `txid`, i.e. the per-tx status
 * endpoint returns `confirmed: true` AND a non-empty `block_hash`.
 *
 * It waits for one transaction by id, without the caller knowing
 * which block it landed in. `waitForEsploraSync` waits for a block
 * by height; a spec that has the txid rather than the height uses
 * this. Without such a wait a mint roundtrip's `getTx(txid)` call
 * intermittently returned `block_hash: undefined` (observed on
 * xverse-mint and leather-mint).
 *
 * Polls every 200ms by default. Returns the EsploraTx once the
 * confirmation is observable; throws if the deadline is reached.
 */
export declare function waitForTxConfirmed(txid: string): Promise<EsploraTx>;
export declare function getTx(txid: string): Promise<EsploraTx>;
/**
 * Throws unless every signed input in `tx` commits to all outputs
 * under SIGHASH_ALL semantics. Used by every cat21 mint roundtrip
 * spec — a SIGHASH_NONE / SINGLE / ANYONECANPAY signature on the
 * mint input would let a relay-or-miner-side counterparty swap the
 * outputs (and steal the cat sat) while keeping the lockTime=21
 * commitment intact.
 *
 * Encoding per BIP-341 / BIP-143 / Bitcoin legacy:
 *  - Taproot key-path (witness item 0 is the Schnorr sig):
 *      64 bytes → SIGHASH_DEFAULT (encodes identically to
 *                 SIGHASH_ALL on the wire — both commit to all
 *                 outputs; the explicit-default form is shorter)
 *      65 bytes → last byte is the sighash flag; must be 0x01
 *  - ECDSA SegWit (P2WPKH, witness item 0 is DER sig + sighash):
 *      last byte of the sig must be 0x01
 *  - Legacy P2PKH (scriptsig starts with a push of DER sig):
 *      last byte of the pushed sig must be 0x01
 */
/** cat21-ord's key for the cat minted in `mintTxid`, for a cat21-ord request. */
export declare function cat21OrdKeyOfMint(mintTxid: string): string;
/**
 * Poll ord's HTTP server until it answers `/status` with a 2xx — the
 * binary takes a moment to warm its index before binding. The compose
 * file has no healthcheck because the slim runtime image lacks wget/curl,
 * so the test bootstrap polls here.
 */
export declare function waitForOrdReady(): Promise<void>;
/**
 * Block until ord has indexed up to (at least) `targetHeight`. ord's
 * indexer is one step behind esplora/bitcoind, it sees the new block
 * via ZMQ or polling and runs its CAT-21 filter on every tx. Without
 * this gate the cat-state assertions race the indexer.
 */
export declare function waitForOrdSync(targetHeight: number): Promise<void>;
export interface OrdInscription {
    /** Address currently holding the inscription (the "owner"). */
    address: string;
    /**
     * Where the inscription sits, in `<txid>:<vout>:<offset>` form
     * (ord's `SatPoint` serialisation). The `<txid>:<vout>` prefix
     * IS the UTXO; the `<offset>` is the sat offset inside that UTXO
     * (always `0` for cats since they sit on the first sat of vout[0]).
     *
     * Note: ord's `/inscription/<id>` JSON has NO `output` field —
     * `satpoint` is the canonical location identifier. The HTML page
     * rendering shows an `output` field as `<txid>:<vout>` for human
     * readability; it's not in the API response.
     */
    satpoint: string;
    /** Sat number on which the inscription sits. */
    sat?: number | null;
    /** Sats locked in the inscription's UTXO. */
    value: number;
    /** ord's inscription number (= cat number under --index-cat21). */
    number: number;
    /** The inscription id, `<txid>i<index>`. */
    id: string;
}
/**
 * Fetch a cat's inscription record from ord. Returns the owner address,
 * current UTXO, and other ord-side state. Throws on any non-2xx — the
 * caller passes through after asserting on shape.
 */
export declare function getOrdInscription(inscriptionId: string): Promise<OrdInscription>;
/**
 * Wait until ord reports the cat at `inscriptionId` is owned by
 * `expectedAddress`. Polls every 300ms; throws on timeout with the
 * last-observed owner.
 *
 * Use this after each broadcast + confirm step in the multi-step spec
 * to assert the cat actually moved where the SDK said it would.
 */
export declare function waitForCatAtAddress(inscriptionId: string, expectedAddress: string): Promise<OrdInscription>;
/**
 * Invoke ord's CLI inside the regtest container. Returns stdout
 * trimmed. Errors bubble up via execFileSync's non-zero-exit throw.
 *
 * The container's `command:` runs `ord ... server ...`; this helper
 * spawns a SECOND ord process via `docker exec` for one-shot wallet
 * commands. Both processes read the same regtest bitcoind + index dir,
 * so wallet operations are immediately visible to the running server.
 */
export declare function ordCli(...args: string[]): string;
/**
 * Reference bid producer. Asks ord to construct a buyer-side
 * bid for `inscriptionId` at `amountSats`. Returns the PSBT in
 * base64 form, ready for byte-comparison against the SDK's
 * `buildCat21BidPsbt` output (modulo the `lockTime=21` we set —
 * ord uses `LockTime::ZERO`, we set `21` for the cherry-on-top bonus
 * mint).
 *
 * The ord wallet must be initialised (`ordCreateWallet`) and funded
 * before this is called.
 */
export interface OrdBidCreateOutput {
    psbt: string;
    inscription: string;
    seller_address: string;
}
export declare function ordCreateBid(inscriptionId: string, amountSats: number, feeRateSatPerVb: number, wallet: string): OrdBidCreateOutput;
/**
 * The seller side of a bid: `ord wallet offer accept`. ord runs every
 * check it runs before signing (no input specifies a sighash type, exactly one
 * input owned by the wallet carrying `inscriptionId`, buyer inputs finalised,
 * the wallet's balance change equals `amountSats`). `dry-run` stops there and
 * prints the txid it would broadcast; `broadcast` signs the seller input and
 * sends the transaction through the node. A refusal throws with ord's stderr.
 */
export declare function ordAcceptBid(inscriptionId: string, amountSats: number, psbtBase64: string, wallet: string, mode: 'dry-run' | 'broadcast'): {
    txid: string;
};
export interface OrdSendOutput {
    txid: string;
    psbt: string;
    fee: number;
}
/**
 * Reference `ord wallet send` (the stock transfer). `--dry-run` returns the
 * constructed PSBT without broadcasting, for byte-comparison against the SDK's
 * transfer. `postageSats` maps to ord's `--postage` (default 10000 when
 * omitted). The wallet must OWN the inscription being sent.
 */
export declare function ordWalletSend(recipientAddress: string, inscriptionId: string, feeRateSatPerVb: number, postageSats: number | undefined, wallet: string): OrdSendOutput;
/**
 * Block until ord's OWN wallet view shows a spendable cardinal of at least
 * `minSats`.
 *
 * `ordWalletCli` passes `--no-sync`, so every wallet subcommand reads whatever
 * ord has already indexed rather than asking the node. Waiting for esplora, or
 * even for ord's index tip, therefore does NOT establish that ord's WALLET can
 * see a freshly mined funding output: those are three different views and a
 * spec depends on the third. Waiting on the wrong one produces "wallet does not
 * contain enough cardinal UTXOs" intermittently, on a chain where the coin
 * demonstrably exists.
 *
 * Polls through the same `--no-sync` path the later command uses, so what this
 * observes is exactly what that command will see.
 */
export declare function waitForOrdWalletCardinal(walletName: string, minSats: number): Promise<void>;
export interface OrdAddressResponse {
    address: string;
}
/**
 * Create + restore (idempotent) an ord-side bitcoin wallet. ord stores
 * the wallet inside the regtest bitcoind via `wallet_process_psbt`-
 * shaped RPCs; this helper exists so the test setup can construct one
 * deterministically before mining funding blocks to it.
 *
 * Returns a fresh receive address from the wallet.
 */
/**
 * Whether an `execFileSync` failure carries any of `needles`, looking at the
 * child's stderr and stdout as well as the Error's own message. ord prints its
 * diagnostics to stderr, so `message` alone misses them.
 */
export declare function ordCliErrorSays(e: unknown, ...needles: string[]): boolean;
/**
 * Create a cat-aware ord wallet and return its first receive address. Every
 * caller passes a name unique to its run (`<base>-${Date.now().toString(36)}`):
 * a create that answers "already exists" means another spec's wallet, with its
 * coins and inscriptions, and is an error, never reused.
 */
export declare function ordCreateWallet(name: string): string;
/** A further receive address of an existing cat-aware ord wallet. */
export declare function ordWalletReceive(name: string): string;
/**
 * Write arbitrary bytes to a file inside the cat21-ord container (via
 * base64 to survive any byte value / the shell). Used to feed `ord wallet
 * inscribe --file` a known content for byte-parity comparison.
 */
export declare function writeCat21OrdFile(containerPath: string, content: Uint8Array): void;
/**
 * Run ord's OWN `wallet inscribe` (the reference implementation). Returns
 * the commit + reveal txids. `--no-backup` avoids ord's recovery-key
 * import into bitcoind (which fails on the shared regtest wallet). The
 * envelope-construction code (`append_reveal_script`) is identical to
 * stock ord, so the reveal's envelope bytes are ord-canonical.
 */
export declare function ordWalletInscribe(walletName: string, containerFilePath: string, feeRateSatPerVb: number, extraArgs?: string[]): {
    commit: string;
    reveal: string;
};
/**
 * Assert the cat actually LANDED: output 0 of the confirmed tx pays the
 * recipient ordinals address with the fresh-cat postage. Ordinal theory
 * assigns the cat to the first sat of the first output, so a builder or
 * signer regression that swaps output order (change at vout 0) or routes
 * vout 0 to the payment address mints the cat onto the WRONG sat while
 * locktime/parser checks stay green. Chain-truth from esplora, not from
 * locally decoded bytes.
 */
export declare function assertCatLandsAtRecipient(tx: EsploraTx, recipientAddress: string, expectedPostageSats?: number): void;
export declare function assertAllInputsSighashAll(tx: EsploraTx): void;
/** Build an inscription id from txid + output index (`<txid>i<index>`). */
export declare function inscriptionId(txid: string, index?: number): string;
/**
 * Poll stock ord's HTTP server until it answers `/status` with a
 * 2xx. Same warm-up rationale as `waitForOrdReady`.
 */
export declare function waitForOrdStockReady(): Promise<void>;
/**
 * Block until stock ord has indexed up to (at least) `targetHeight`.
 * ord's indexer lags bitcoind by a few hundred ms; without this gate
 * the inscription-lookup assertions race the indexer.
 */
export declare function waitForOrdStockSync(targetHeight: number): Promise<void>;
export interface StockOrdInscription {
    /** Address currently holding the inscription. */
    address: string;
    /** UTXO carrying the inscription, `<txid>:<vout>` form. */
    output: string;
    /** Sats locked in the inscription's UTXO. */
    value: number;
    /** ord's inscription number (sequential per stock-ord index). */
    number: number;
    /** The inscription id, `<txid>i<index>`. */
    id: string;
    /** Content-type recorded in the envelope (e.g. 'text/plain;charset=utf-8'). */
    content_type?: string | null;
    /** Body length in bytes — useful for size assertions. */
    content_length?: number | null;
    /** Parent inscription ids (ord provenance). Present + non-empty on a child. */
    parents?: string[];
    /** Child inscription ids ord links to this inscription, in inscription order. */
    children?: string[];
    /** Charms on the inscription (e.g. 'vindicated', 'cursed'). */
    charms?: string[];
    /** Current satpoint `<txid>:<vout>:<offset>`. */
    satpoint?: string;
    /** The sat the inscription is on (ord runs with `--index-sats`). */
    sat?: number | null;
}
/**
 * Fetch an inscription record from stock ord. Throws on any non-2xx;
 * callers wrap in `waitForOrdStockInscription` if they need to poll.
 */
export declare function getStockOrdInscription(id: string): Promise<StockOrdInscription>;
/**
 * Inscription IDs currently located on an output, per stock ord's
 * `/output/<txid:vout>` JSON (empty when the output carries none). Used to
 * guarantee a funding UTXO sits on an un-inscribed sat before an inscription is
 * built on it: inscribing a sat that already carries one is a reinscription,
 * which stock ord curses (post-jubilee: the `vindicated` charm). Inscribe
 * specs deposit reveal outputs to addresses of the shared `ordpool-e2e`
 * wallet; {@link lockFundingWalletAssetCoins} keeps Core from spending them
 * as money, and {@link fundUninscribed} checks its new coin with this.
 */
export declare function getStockOrdOutputInscriptions(outpoint: string): Promise<string[]>;
/** Stock ord's `/output/<outpoint>` JSON, the fields the specs read. */
export interface StockOrdOutput {
    value: number;
    inscriptions: string[];
    /** `[start, end)` sat ranges in output order (ord runs with `--index-sats`). */
    sat_ranges: Array<[number, number]>;
    /** Rune balances, keyed by spaced name. `null` when ord has no rune index. */
    runes?: Record<string, {
        amount: number;
        divisibility: number;
        symbol: string;
    }> | null;
    /** The output's scriptPubKey, hex, as the chain itself holds it. */
    script_pubkey: string;
    address: string;
}
/** A regtest coin seeded so that it really carries a rune balance. */
export interface SeededRuneCoin {
    txid: string;
    vout: number;
    /** The coin's value in sats. */
    value: number;
    /** The rune's spaced name, as ord spells it. */
    runeName: string;
    /** Base units held on this coin, as ord's `/output` reports them (a NUMBER). */
    amount: number;
    divisibility: number;
    symbol: string;
    /** The transaction that etched it, for an etching-link assertion. */
    etchingTxid: string;
    address: string;
}
/**
 * Etch a rune on regtest and seed a coin carrying its premine.
 *
 * This is the half of the funding-safety guard that was previously impossible
 * to prove: cat21-ord never indexes runes, and the stock ord only does so with
 * `--index-runes`, which both composes now pass. Without it `/output.runes` is
 * always `null` and a rune row or rune refusal cannot be exercised at all.
 *
 * Etching is not a single call. ord commits the rune name, waits
 * `COMMIT_CONFIRMATIONS` (6) for that commitment to mature, then reveals, and
 * it blocks for the whole wait. So blocks have to be mined CONCURRENTLY, and
 * not too fast: ord refuses to act while its index is behind bitcoind, so an
 * aggressive miner makes the etch fail with "N blocks behind". `--no-backup`
 * is required too, because ord otherwise imports a recovery descriptor into
 * bitcoind and that import fails here.
 *
 * Every one of those was found by doing it rather than by reading about it.
 */
export declare function seedRuneCoin(options?: {
    address?: string;
    runeName?: string;
    walletName?: string;
    feeRate?: number;
    /**
     * The value of the coin the rune lands on, when `address` is given.
     *
     * ord's `wallet send` defaults to 10 000 sat postage. That matters for a
     * guard spec: best-fit selection takes the SMALLEST covering coin, so a
     * rune coin the caller cannot position is a coin an unguarded selection
     * would never have picked, and its survival proves nothing.
     */
    valueSats?: number;
    /**
     * How much of the rune to send to `address`, in ord's decimal notation
     * ("1000", "999.5"); the rune has divisibility 2 and a premine of 1000.00, so
     * at most "1000".
     * Default: the whole premine. The returned amount is read from the sent
     * coin, so a fractional send proves the decimal part end to end.
     */
    sendAmount?: string;
}): Promise<SeededRuneCoin>;
/** A regtest coin seeded so that it really carries an inscription. */
export interface SeededInscribedCoin {
    txid: string;
    vout: number;
    /** The coin's value in sats. Sized to be a real funding candidate. */
    value: number;
    /** The inscription it carries, as stock ord reports it. */
    inscriptionId: string;
    /** Where the coin sits. */
    address: string;
    /** Where the inscription sits, from stock ord: `<txid>:<vout>:0`, the coin's first sat, or `inscriptionAt`. */
    satpoint: string;
    /** The sat number of that first sat (stock ord runs with `--index-sats`). */
    sat: number;
}
/**
 * Seed a coin that really carries an inscription, for the spec that proves the
 * funding-safety guard REFUSES it.
 *
 * Two properties decide whether such a spec proves anything, and both are easy
 * to get wrong:
 *
 * 1. **It has to be big enough to be a funding candidate.** At ord's default
 *    546-sat postage the scan may never consider the coin at all, because it
 *    cannot cover the transaction being funded. The guard is then never asked
 *    the question, and a spec that "passes" has proven nothing. `postageSats`
 *    defaults to 2 000 000, comfortably above a mint's funding need, so the
 *    coin is a genuine candidate the scan is forced to rule on.
 * 2. **It goes to the PAYMENT address.** The funding scan reads UTXOs at the
 *    payment address, not the ordinals address. Seeding an inscription to the
 *    ordinals address produces a coin the scan never sees.
 *
 * The inscription is made through stock ord's own wallet, so stock ord indexes
 * it and `/output/<outpoint>` reports it under `inscriptions`. That is the
 * field cat21-ord does not have, which is why a guard spec must read the stock
 * ord and why pointing it at cat21-ord is the mutation that proves the guard
 * depends on it.
 *
 * Mines and waits for esplora and both ords ({@link mineIndexed}), so the coin
 * is scannable on return.
 *
 * **The coin usually carries a notable sat too, so never assert on a generic
 * "has content" signal.** Every coin on regtest descends from a coinbase, and
 * a coinbase output opens on its block's first sat, which ordinal theory calls
 * `uncommon`; both ords run with `--index-sats`, so both report it. A spec that
 * checks only "an asset was found" therefore passes whether the inscription was
 * detected or not, which is the shape that cannot fail and proves nothing.
 * Assert the INSCRIPTION ID specifically: it comes from the stock ord's
 * `inscriptions` field, the one cat21-ord does not have, so it is the only
 * assertion the mutation can move.
 *
 * Observed 2026-09-14: a consumer's guard spec went green against cat21-ord
 * because the generic asset badge fired on that rare sat; re-asserting on the
 * rendered inscription id made the same mutation go red.
 */
export declare function seedInscribedCoin(options: {
    address: string;
    /** Preferred name, matching every other seed helper. */
    valueSats?: number;
    /** Older name for the same thing. */
    postageSats?: number;
    walletName?: string;
    feeRate?: number;
    /**
     * The inscription at this offset of the coin instead of on its first
     * sat: it is inscribed on a 546-sat coin, then moved behind
     * `inscriptionAt` plain sats into one `valueSats` coin at `address`.
     * From 1 up to below `valueSats`.
     */
    inscriptionAt?: number;
}): Promise<SeededInscribedCoin>;
/** A regtest coin seeded so that it carries a notable sat. */
export interface SeededRareSatCoin {
    txid: string;
    vout: number;
    /** The coin's value in sats. */
    value: number;
    /** The notable sat it carries, at offset 0. */
    sat: number;
    /** ord's own rarity for that sat: `uncommon` on an ordinary regtest block. */
    rarity: string;
    /** Where the coin sits. */
    address: string;
}
/**
 * Seed a coin that really carries a notable sat, for a spec that needs a
 * rare-sat row to render against a scanned coin rather than against fabricated
 * state.
 *
 * A regtest coinbase's FIRST sat is a block-first sat, which ord's rarity model
 * reads as `uncommon`. So the coin is funded from one explicit coinbase input
 * with change forced AFTER the payment, which leaves the payment output holding
 * the input's earliest sats, the boundary sat among them, at offset 0.
 *
 * The rarity is read back from ord rather than asserted here, so a caller
 * checks a rendered row against ord's own verdict. Blocks are mined and
 * esplora and both ords are waited on ({@link mineIndexed}), so the coin is
 * scannable when this returns.
 *
 * @param address Where to seed it. Defaults to a fresh address of the regtest
 *                wallet; pass the wallet address under test to have the coin
 *                appear in that wallet's scan.
 */
export declare function seedRareSatCoin(options?: {
    address?: string;
    valueSats?: number;
    /**
     * The notable sat at this offset instead of the first: it is seeded on a
     * 546-sat coin and moved behind `rareAt` plain sats into one `valueSats`
     * coin at `address`, checked through stock ord at the exact satpoint.
     * From 1 up to below `valueSats`.
     */
    rareAt?: number;
}): Promise<SeededRareSatCoin>;
/**
 * Whether `sat` is a rare palindrome sat of the 1D, 2D or 3D form: its decimal
 * number reads the same both ways and uses at most three distinct digits.
 * Written here from the definition (docs/sat-palindrome-mapping.md, the Xverse
 * sattributes it cites), not from the SDK's detector, so a spec's expectation
 * does not come from the code it checks. Perfect palinception and paliblock
 * are not covered: a seed only needs one form to be present.
 */
export declare function isFewDigitPalindrome(sat: number): boolean;
/**
 * The first few-digit palindrome sat from `from` on and before `end`, or null
 * when there is none. A palindrome is given by its first half, so only halves
 * are tried: the next one can be hundreds of millions of sats away, too many to
 * look at one by one. It never has more digits than `from`, because 99...9 is
 * one itself.
 */
export declare function firstFewDigitPalindrome(from: number, end: number): number | null;
/** A coin seeded by `seedPalindromeCoin`, with the first few-digit palindrome sat in it. */
export interface SeededPalindromeCoin {
    txid: string;
    vout: number;
    value: number;
    sat: number;
    /** The height of the block whose coinbase the coin's sats come from. */
    coinbaseHeight: number;
}
/**
 * Seeds `address` with one coin of `valueSats` that holds a rare palindrome sat
 * and no block start, and returns the coin with the first such sat in it.
 *
 * A coinbase output carries its block's sats from the block's first one, so a
 * transaction spending it gives vout 0 the sats up to the first few-digit
 * palindrome at least 1,000 sats in (the block start, an uncommon sat, goes
 * there, back to the regtest wallet) and vout 1, the seeded coin, the next
 * `valueSats` from that palindrome on; change follows at vout 2. The earliest
 * unspent coinbase that holds such a palindrome is taken, because low sat
 * numbers are short and palindromes sit closest together there. Some blocks
 * hold none (block 259 of a fresh chain), and which coinbases are unspent
 * depends on what ran before, so those are passed over. The seed throws when
 * no coinbase holds one, rather than handing a spec a coin without one.
 * Esplora and stock ord are waited on, so the coin is scannable when this
 * returns.
 */
export declare function seedPalindromeCoin(options: {
    address: string;
    valueSats: number;
}): Promise<SeededPalindromeCoin>;
/** ord's own verdict on a sat: `GET /sat/<sat>`, which carries its rarity. */
export declare function getStockOrdSat(sat: number): Promise<{
    rarity: string;
    number: number;
}>;
/**
 * Where a sat is, from stock ord's `/sat/<n>`: its satpoint and the address
 * holding it, with ord's rarity and number. Stock ord knows the satpoint of
 * a sat only when the sat is rare (its `SAT_TO_SATPOINT` table holds rare
 * sats only) or carries an ord inscription it indexed, through that
 * inscription (ord `src/subcommand/server.rs`, the `/sat` handler); for any
 * other sat, a cat's common sat included, both are null. For a read-back of
 * a rare or inscribed sat by its number; a cat's place comes from cat21-ord
 * (`getOrdInscription`, `waitForCat21OrdSatpoint`).
 */
export declare function getStockOrdSatPlace(sat: number): Promise<{
    satpoint: string | null;
    address: string | null;
    rarity: string;
    number: number;
    block: number;
}>;
/**
 * Wait until cat21-ord reports the cat `catKey` (its cat21-ord key) at
 * `expectedSatpoint`, the counterpart of `waitForOrdStockSatpoint` for cats.
 */
export declare function waitForCat21OrdSatpoint(catKey: string, expectedSatpoint: string): Promise<OrdInscription>;
export declare function getStockOrdOutput(outpoint: string): Promise<StockOrdOutput>;
/** A fresh receive address of an ord-stock wallet (`ord wallet receive`). */
export declare function ordStockWalletReceive(walletName: string): string;
/** `ord wallet outputs` in the ord-stock container. */
export declare function ordStockWalletOutputs(walletName: string): Array<{
    output: string;
    amount: number;
    inscriptions?: string[];
}>;
/** One output as ord's `POST /outputs` reports it; stock ord names `inscriptions` and `runes`, cat21-ord under `--index-cat21` names `cats`. */
export interface OrdBatchOutput {
    outpoint: string;
    indexed?: boolean;
    inscriptions?: string[] | null;
    cats?: string[] | null;
    runes?: Record<string, unknown> | null;
}
/**
 * Every outpoint's answer from one ord's `POST /outputs`, in request order,
 * asked in as many requests as the ord's batch limit needs. Throws on a status
 * other than 200.
 */
export declare function ordBatchOutputs(baseUrl: string, outpoints: string[]): Promise<OrdBatchOutput[]>;
/**
 * Locks, persistently, every confirmed coin of the shared funding wallet
 * that carries an inscription (stock ord), a cat (cat21-ord) or a rune, or
 * that either index has not indexed, so Bitcoin Core's coin selection
 * (`sendtoaddress`, `fundrawtransaction`, `walletcreatefundedpsbt`) never
 * spends one as plain money.
 *
 * Specs park assets on addresses of this wallet (an inscribed parent, a
 * seeded cat, a rune), and Core does not know what a sat carries. A send
 * that picks such a coin hands the asset to the recipient as payment: an
 * ord wallet funded that way locks the coin as non-cardinal and answers
 * "Insufficient funds", an inscription built on it is a reinscription.
 * A locked coin still signs as an explicit PSBT input; only automatic
 * selection skips it. Waits until both indexes reach the tip first.
 *
 * The regtest Jest setup runs it before every spec file; a helper that
 * funds from the wallet after something was parked in the same file runs
 * it again.
 */
export declare function lockFundingWalletAssetCoins(): Promise<void>;
/**
 * A fresh 1 BTC P2WPKH UTXO in the `ordpool-e2e` wallet whose first sat
 * carries nothing, for building SDK inscriptions that stock ord must index
 * as blessed. The coins carrying an asset are locked first
 * ({@link lockFundingWalletAssetCoins}), so the send spends plain money
 * only; the new coin is checked on stock ord and refused if it carries an
 * inscription. Sign the SDK commit with `walletprocesspsbt` on `ordpool-e2e`.
 */
export declare function fundUninscribed(): Promise<{
    fundingAddr: string;
    fundingPubkey: Uint8Array;
    utxo: {
        txid: string;
        vout: number;
        value: number;
    };
}>;
/**
 * Fetch the raw body bytes of an inscription from stock ord's
 * `/content/<id>` endpoint. ord returns the bytes verbatim with the
 * envelope's content-type as the response Content-Type header — same
 * shape every recursive-inscription consumer sees.
 */
export declare function getStockOrdContent(id: string): Promise<{
    bytes: Uint8Array;
    contentType: string | null;
}>;
/**
 * Poll stock ord until the inscription's satpoint becomes `expectedSatpoint`,
 * the `<txid>:<vout>:<offset>` it moved to. Stops at the global bound.
 */
export declare function waitForOrdStockSatpoint(id: string, expectedSatpoint: string): Promise<StockOrdInscription>;
/**
 * Poll until stock ord serves the inscription. ord indexes inscriptions
 * one or two blocks after the reveal lands; this helper hides the
 * polling boilerplate.
 */
export declare function waitForOrdStockInscription(id: string): Promise<StockOrdInscription>;
export declare function ordStockCli(...args: string[]): string;
/**
 * Same invocation, without blocking the event loop.
 *
 * `execFileSync` holds the loop for the whole command, so any caller that has
 * to keep doing something WHILE ord runs must use this one. The etching path
 * is the case that forces it: `ord wallet batch` does not return until the
 * commitment has six confirmations, and on regtest those blocks only exist if
 * something mines them meanwhile. Mine from a timer against the sync call and
 * the two deadlock: the call owns the loop, the timer never fires, the blocks
 * are never mined, the call waits forever.
 */
export declare function ordStockCliAsync(...args: string[]): Promise<string>;
/** `ord wallet …` on the stock-ord container, for a subcommand no dedicated helper covers. */
export declare function ordStockWalletCli(walletName: string, ...subcommandArgs: string[]): string;
/**
 * Create a stock-ord wallet and return its first receive address. The name is
 * unique to the run (`uniqueSeedWalletName` or `<base>-${Date.now().toString(36)}`):
 * "already exists" is another spec's wallet and an error, never reused.
 */
export declare function ordStockCreateWallet(name: string): string;
/**
 * Write `content` to `containerPath` inside the ord-stock container. The
 * bytes go over stdin, so any size works (an argv string is capped by the
 * OS's argument-length limit).
 */
export declare function writeOrdStockFile(containerPath: string, content: Uint8Array): void;
export declare function ordStockWalletInscribe(walletName: string, containerFilePath: string, feeRateSatPerVb: number, extraArgs?: string[]): {
    commit: string;
    reveal: string;
};
/**
 * `ord wallet batch --fee-rate <R> --batch <FILE>` in the ord-stock
 * container. `batchYaml` is the batchfile's text; file paths inside it are
 * container paths (write them with {@link writeOrdStockFile} first).
 */
export declare function ordStockWalletBatch(walletName: string, batchYaml: string, feeRateSatPerVb: number): {
    commit: string;
    reveal: string;
    inscriptions: Array<{
        id: string;
        location: string;
    }>;
};
/**
 * Create a stock-ord wallet and fund it by TRANSFER, mining one block.
 *
 * Mining coinbases straight to an ord wallet looks simpler and is wrong
 * twice over. It burns ~100 blocks per wallet to reach coinbase maturity, and
 * on regtest the subsidy halves every 150 blocks, so late in a long run a
 * fresh wallet receives coinbases worth a few satoshis and ord reports "not
 * enough cardinal UTXOs". The shared `ordpool-e2e` funder holds coins mined at
 * low height, so a transfer from it is worth the same whenever it happens.
 *
 * One funding UTXO is enough for a whole spec: each ord inscribe spends it
 * and returns change, and every caller mines a block after inscribing, so the
 * change is confirmed before the next inscribe needs it.
 */
export declare function fundOrdStockWallet(walletName: string, btc?: string): Promise<string>;
/**
 * Pay `outputs` (address -> BTC amount string) from ONE `ordpool-e2e` coin
 * that stock ord reports as carrying no inscription, then mine a block and
 * wait for esplora and both ords. The funder wallet also receives
 * inscriptions from other specs, and if Core's coin selection spent one of
 * those, the recipients would get an inscribed sat: an ord wallet then sees
 * its funding as ordinal and refuses it with "no cardinal utxos". Returns
 * the transaction id; output i pays the i-th entry of `outputs`.
 */
export declare function sendFromCleanFunderCoin(outputs: Record<string, string>): Promise<string>;
/**
 * A taproot account whose PUBLIC half is pasted into a watch-only connect
 * field and whose PRIVATE half stands in for the offline signer.
 *
 * This is the one wallet in the matrix with no extension and no popup: the
 * consumer exports an UNSIGNED PSBT to a textarea, something off-device signs
 * it, and the signed PSBT is pasted back. A spec therefore needs both halves
 * of the same account, which is what this hands out.
 */
export interface WatchOnlyTestAccount {
    /** Paste this into the connect field. A `tpub` on regtest/testnet. */
    accountExtendedPublicKey: string;
    /** Receive address at `m/<account>/0/<index>`, p2tr. Fund and assert on these. */
    addressAt(index: number): string;
    /**
     * The full p2tr payment at that index, for building an input by hand.
     *
     * Use `script` as the witnessUtxo script and `tapInternalKey` as the input's
     * tapInternalKey. Do NOT take the key by decoding the address: an address
     * decodes to the TWEAKED output key, and an input carrying that as its
     * tapInternalKey cannot be signed (`@scure/btc-signer` reports
     * "No taproot scripts signed"). The SDK's own builders already set this
     * correctly, so a PSBT exported by a consumer needs none of this.
     */
    p2trAt(index: number): ReturnType<typeof btc.p2tr>;
    /**
     * Sign an exported unsigned PSBT the way an offline wallet would, and return
     * base64 for the paste field.
     *
     * `receiveIndexPerInput[i]` is the receive index whose key owns input `i`;
     * it defaults to index 0 for every input, which is the common single-input
     * mint / commit shape. Signing only, never finalising: the consumer's export
     * signer finalises and broadcasts, and that is the step under test.
     */
    signExportedPsbt(unsignedPsbtBase64: string, receiveIndexPerInput?: number[]): string;
}
/**
 * Build a deterministic watch-only account for a spec.
 *
 * Deterministic by a fixed seed rather than by a BIP-39 mnemonic: deriving
 * from words needs `@scure/bip39`, which the SDK does not depend on, and a
 * test helper is not worth a new dependency in a signing library. Nothing
 * here needs to match any particular wallet's onboarding seed. Pass `seed`
 * for an isolated account when a spec must not share addresses with another.
 *
 * The default account path is `m/86'/1'/7'`, deliberately NOT the `…/0'` that
 * wallet onboarding uses, so a funded address here cannot collide with one a
 * wallet spec funds from the same fixed seed.
 */
export declare function makeWatchOnlyTestAccount(options?: {
    seed?: Uint8Array;
    accountPath?: string;
}): WatchOnlyTestAccount;
/** A real cat on chain, owned by the address the caller named. */
export interface SeededListedCat {
    txid: string;
    vout: number;
    /** The cat UTXO's real value. Bid and transfer must PRESERVE this. */
    value: number;
    /** The ordinals address holding it: the `O` a seller owns. */
    sellerOrdinalsAddress: string;
    /** cat21-ord's id for it, for a `waitForCatAtAddress` of your own. */
    inscriptionId: string;
    /**
     * The CAT NUMBER, as cat21-ord assigns it.
     *
     * Returned so a consumer driving a number-lookup page does not have to
     * discover it by reading `/cats` and assuming an ordering. Under
     * `--index-cat21` ord's inscription number IS the cat number, because the
     * index contains nothing else.
     */
    catNumber: number;
    /** Where the cat sits, from cat21-ord: always `<txid>:0:0`, the first sat of the mint's output 0. */
    satpoint: string;
    /** The cat's sat number (cat21-ord runs with `--index-sats`). */
    sat: number;
}
/**
 * Mint a real `nLockTime=21` cat to an address the CALLER chooses, and wait
 * until cat21-ord has indexed it there.
 *
 * For driving a bid page end to end. The point of choosing the owner is
 * that a seller's ORDINALS address `O` must be DISTINCT from the payment
 * address `P` a seller types in, so a spec can assert the page pays `P` and
 * never `O`. That is the 2026-07-18 regression: `make-bid` took
 * `resolvedSellerAddress` from an ord lookup, which returns the ordinals
 * address, and piped it in as the payment address, so every URL-driven accept
 * broke silently. A fixture that lets O and P coincide cannot catch it.
 *
 * `valueSats` defaults to 546, the mint postage. **Pass something else too.**
 * Bid and transfer PRESERVE the cat UTXO's value rather than normalising it,
 * so a 546-only test proves nothing about size handling, which is exactly how
 * a bid builder that hardcoded 546 stayed green until it was run at 9000.
 */
export declare function seedListedCat(options: {
    ordinalsAddress: string;
    valueSats?: number;
}): Promise<SeededListedCat>;
/** What `seedCatCoin` puts on the cat coin besides the cat. */
export interface CatCoinExtras {
    /** A rune on the cat's output (from a rune coin the mint spends; no runestone, so the rune goes to output 0). */
    rune?: boolean;
    /** An ord inscription on the cat's own sat, offset 0: the mint spends an inscribed coin first, so the cat lands on its sat. */
    inscriptionOnCatSat?: boolean;
    /** An ord inscription at this offset of the cat coin (above the dust floor and below `valueSats`), away from the cat. */
    inscriptionAt?: number;
    /**
     * The cat at this offset of the coin instead of on its first sat: the cat
     * is minted on a `valueSats - catOffset` coin, then moved behind
     * `catOffset` plain sats. Alone, with no other extra.
     */
    catOffset?: number;
    /**
     * A sat stock ord ranks above common at this offset of the coin; 0 is the
     * cat's own sat. The mint spends a rare sat coin first. Not together with
     * `inscriptionOnCatSat` or `inscriptionAt`.
     */
    rareSatAt?: number;
}
/** One asset of a seeded coin with where it sits, read back from its index. */
export interface SeededAssetPlace {
    /** The cat's cat21-ord key, or the ord inscription id. */
    id: string;
    /** `<txid>:<vout>:<offset>`. */
    satpoint: string;
    sat: number;
}
/** A cat coin seeded by `seedCatCoin`. */
export interface SeededCatCoin {
    txid: string;
    vout: number;
    /** The cat coin's value, equal to `valueSats`. */
    value: number;
    address: string;
    /** The cat, on the first sat (`<txid>:0:0`) or at `extras.catOffset`, with its cat number. */
    cat: SeededAssetPlace & {
        catNumber: number;
    };
    /** The ord inscriptions on the coin, each where it was asked for. Empty without one. */
    inscriptions: SeededAssetPlace[];
    /** The rune on the output, as stock ord spells it; null without `extras.rune`. */
    runeName: string | null;
    /** The rare sat at `extras.rareSatAt`, with ord's rarity; null without one. */
    rareSat: {
        sat: number;
        rarity: string;
        satpoint: string;
    } | null;
}
/**
 * Mint a real cat to `ordinalsAddress` on a coin that also carries what
 * `extras` asks for, each asset checked against its index (cat21-ord for the
 * cat, stock ord for inscriptions and runes) at the exact satpoint; anything
 * else throws, naming what the index reported.
 *
 * The mint spends, in this order: the coin that opens output 0 (an inscribed
 * coin for `inscriptionOnCatSat`, a rare sat coin for `rareSatAt`, else a clean one; worth `inscriptionAt` when
 * that is set, else `valueSats`), an inscribed coin for `inscriptionAt`, then
 * the fee coin (a rune coin for `rune`). Output 0 is `valueSats` to
 * `ordinalsAddress`; ord's first-in-first-out assignment puts the cat on its
 * first sat and every asset where named. The change goes back to the
 * throwaway key that owns the inputs.
 */
export declare function seedCatCoin(options: {
    ordinalsAddress: string;
    valueSats?: number;
    extras?: CatCoinExtras;
}): Promise<SeededCatCoin>;
/** A coin that exists in the mempool but is in no ord index yet. */
export interface SeededUnindexedCoin {
    txid: string;
    vout: number;
    value: number;
    address: string;
}
/**
 * A coin whose content no index can know, deterministically: it is sent but
 * not mined, and ord indexes only blocks. esplora lists it (unconfirmed), so
 * a wallet sees it; stock ord answers it as not indexed. It stays that way
 * until the next block is mined, so a spec uses it before mining anything
 * else (the regtest specs run one at a time).
 */
export declare function seedUnindexedCoin(options: {
    address: string;
    valueSats: number;
}): Promise<SeededUnindexedCoin>;
/** An asset class a user destroys by spending the coin that carries it. */
export type DirtyCoinAsset = 'inscription' | 'cat' | 'rune' | 'rareSat';
/** A coin carrying a real, indexed asset, seeded where a guard spec needs it. */
export interface SeededDirtyCoin {
    asset: DirtyCoinAsset;
    /** `<txid>:<vout>`. The thing a guard spec asserts was NOT spent. */
    outpoint: string;
    txid: string;
    vout: number;
    /** The coin's value, equal to the `valueSats` asked for. */
    value: number;
    /** Where it sits, equal to the `address` asked for. */
    address: string;
    /**
     * What ord names when it refuses the coin: an inscription id, a cat's
     * inscription id, a rune name, or a sat number as a string.
     */
    assetId: string;
    /**
     * Where the asset sits, `<txid>:<vout>:0`, for an inscription, a cat and a
     * rare sat (each on the coin's first sat, checked against the index); null
     * for a rune, which sits on the output, not on a sat.
     */
    satpoint: string | null;
    /** The sat the asset sits on; null for a rune. */
    sat: number | null;
}
/**
 * Seed a coin carrying a real asset, at an address and a value the caller
 * chooses, confirmed and indexed by the time this returns.
 *
 * One entry point for all four classes so a guard spec is a loop rather than
 * four bespoke setups, and so the classes cannot drift apart in the shape they
 * hand back.
 *
 * ## Why `valueSats` is required
 *
 * Because a guard spec proves nothing unless the dirty coin is the coin an
 * UNGUARDED selection would actually have taken. Selection picks the SMALLEST
 * covering candidate, so the dirty coin belongs slightly above the funding
 * requirement with a clean coin well above it. Seed it too large and it is
 * never a candidate; the spec then passes with the guard deleted.
 *
 * A default would make that mistake silently, which is exactly how the
 * inscription case sat at 2 000 000 sats and proved nothing. Requiring the
 * argument forces the caller to answer the question.
 *
 * ## Three ways a guard spec proves nothing
 *
 * All three have been found in this family's suites, so check for them:
 *
 *  1. Every coin in the pool is clean, so the guard is never engaged.
 *  2. The dirty coin is too large to be a best-fit candidate.
 *  3. The dirty coin is the ONLY coin, so there is no alternative to steer to.
 *     That proves the guard FLAGS; it does not prove selection AVOIDS.
 *
 * The shape that proves something: a dirty coin just over the requirement, a
 * clean coin well over it, and an assertion that {@link SeededDirtyCoin.outpoint}
 * is absent from the spent outpoints afterwards. Then break the guard and watch
 * that assertion fail.
 *
 * ## Indexing
 *
 * Cats come from `cat21-ord` (`--index-cat21`); inscriptions, runes and rare
 * sats come from the full ord (`--index-runes` and `--index-sats`). A stack
 * whose full ord lacks those flags reports a dirty coin as clean, and a guard
 * spec against it is green for the wrong reason.
 */
export declare function seedDirtyCoin(options: {
    asset: DirtyCoinAsset;
    address: string;
    valueSats: number;
    /**
     * Which ord-side wallet does the seeding. Defaults to a name unique to this
     * call, so two specs seeding the same asset class against one bitcoind get
     * their own wallet, funding and UTXO set.
     *
     * Pass an explicit name only to SHARE one deliberately. The hazard is not
     * creating a wallet twice (`ordStockCreateWallet` tolerates that), it is two
     * specs drawing from the same coins, and that is silent: the second caller
     * gets a coin and fails later on what the picker rendered.
     *
     * Only `inscription` and `rune` consult it: those seed through an ord stock
     * wallet. `cat` and `rareSat` build raw transactions against the bitcoind
     * wallet and have no ord wallet to collide over.
     */
    walletName?: string;
}): Promise<SeededDirtyCoin>;
//# sourceMappingURL=regtest-helpers.d.ts.map