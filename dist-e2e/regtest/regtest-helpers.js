"use strict";
// Small helpers shared across regtest E2E specs. Hits the local
// bitcoind RPC + esplora HTTP API directly, no framework, no DI.
//
// Expects the regtest stack to be up via `e2e/regtest-bootstrap.sh`
// and `REGTEST_FUNDED_ADDR` / `REGTEST_FUNDED_WIF` set in env.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.harnessUrl = exports.ordStockUrl = exports.ordUrl = exports.mempoolApiUrl = exports.esploraUrl = void 0;
exports.regtestServiceUrls = regtestServiceUrls;
exports.getFundedAccount = getFundedAccount;
exports.rpc = rpc;
exports.rpcJson = rpcJson;
exports.rpcRawTransaction = rpcRawTransaction;
exports.rpcListUnspent = rpcListUnspent;
exports.rpcAddressInfo = rpcAddressInfo;
exports.waitForRelay = waitForRelay;
exports.mineBlocks = mineBlocks;
exports.fundWithFreshCoinbase = fundWithFreshCoinbase;
exports.mineBlockWithRawTxs = mineBlockWithRawTxs;
exports.waitForEsploraSync = waitForEsploraSync;
exports.mineIndexed = mineIndexed;
exports.waitForUtxoMatching = waitForUtxoMatching;
exports.waitForUtxoAt = waitForUtxoAt;
exports.waitForUtxoOf = waitForUtxoOf;
exports.waitForAddressTxIndexed = waitForAddressTxIndexed;
exports.waitForLeftMempool = waitForLeftMempool;
exports.getUtxos = getUtxos;
exports.getTxHex = getTxHex;
exports.sendFromWalletChangeFirst = sendFromWalletChangeFirst;
exports.getCat21OrdOutputCats = getCat21OrdOutputCats;
exports.fundCommonSats = fundCommonSats;
exports.postTx = postTx;
exports.waitForTxConfirmed = waitForTxConfirmed;
exports.getTx = getTx;
exports.cat21OrdKeyOfMint = cat21OrdKeyOfMint;
exports.waitForOrdReady = waitForOrdReady;
exports.waitForOrdSync = waitForOrdSync;
exports.getOrdInscription = getOrdInscription;
exports.waitForCatAtAddress = waitForCatAtAddress;
exports.ordCli = ordCli;
exports.ordCreateBid = ordCreateBid;
exports.ordAcceptBid = ordAcceptBid;
exports.ordWalletSend = ordWalletSend;
exports.waitForOrdWalletCardinal = waitForOrdWalletCardinal;
exports.ordCliErrorSays = ordCliErrorSays;
exports.ordCreateWallet = ordCreateWallet;
exports.ordWalletReceive = ordWalletReceive;
exports.writeCat21OrdFile = writeCat21OrdFile;
exports.ordWalletInscribe = ordWalletInscribe;
exports.assertCatLandsAtRecipient = assertCatLandsAtRecipient;
exports.assertAllInputsSighashAll = assertAllInputsSighashAll;
exports.inscriptionId = inscriptionId;
exports.waitForOrdStockReady = waitForOrdStockReady;
exports.waitForOrdStockSync = waitForOrdStockSync;
exports.getStockOrdInscription = getStockOrdInscription;
exports.getStockOrdOutputInscriptions = getStockOrdOutputInscriptions;
exports.seedRuneCoin = seedRuneCoin;
exports.seedInscribedCoin = seedInscribedCoin;
exports.seedRareSatCoin = seedRareSatCoin;
exports.isFewDigitPalindrome = isFewDigitPalindrome;
exports.firstFewDigitPalindrome = firstFewDigitPalindrome;
exports.seedPalindromeCoin = seedPalindromeCoin;
exports.getStockOrdSat = getStockOrdSat;
exports.getStockOrdSatPlace = getStockOrdSatPlace;
exports.waitForCat21OrdSatpoint = waitForCat21OrdSatpoint;
exports.getStockOrdOutput = getStockOrdOutput;
exports.ordStockWalletReceive = ordStockWalletReceive;
exports.ordStockWalletOutputs = ordStockWalletOutputs;
exports.ordBatchOutputs = ordBatchOutputs;
exports.lockFundingWalletAssetCoins = lockFundingWalletAssetCoins;
exports.fundUninscribed = fundUninscribed;
exports.getStockOrdContent = getStockOrdContent;
exports.waitForOrdStockSatpoint = waitForOrdStockSatpoint;
exports.waitForOrdStockInscription = waitForOrdStockInscription;
exports.ordStockCli = ordStockCli;
exports.ordStockCliAsync = ordStockCliAsync;
exports.ordStockWalletCli = ordStockWalletCli;
exports.ordStockCreateWallet = ordStockCreateWallet;
exports.writeOrdStockFile = writeOrdStockFile;
exports.ordStockWalletInscribe = ordStockWalletInscribe;
exports.ordStockWalletBatch = ordStockWalletBatch;
exports.fundOrdStockWallet = fundOrdStockWallet;
exports.sendFromCleanFunderCoin = sendFromCleanFunderCoin;
exports.makeWatchOnlyTestAccount = makeWatchOnlyTestAccount;
exports.seedListedCat = seedListedCat;
exports.seedCatCoin = seedCatCoin;
exports.seedUnindexedCoin = seedUnindexedCoin;
exports.seedDirtyCoin = seedDirtyCoin;
const node_child_process_1 = require("node:child_process");
const e2e_timeout_1 = require("../e2e-timeout");
const esplora_synced_1 = require("./esplora-synced");
const node_mempool_1 = require("./node-mempool");
const regtest_wallet_1 = require("../regtest-wallet");
const stack_ports_1 = require("../stack-ports");
Object.defineProperty(exports, "esploraUrl", { enumerable: true, get: function () { return stack_ports_1.esploraUrl; } });
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const bip32_1 = require("@scure/bip32");
const cat_utxo_content_1 = require("ordpool-sdk/cat-utxo-content");
const base_1 = require("@scure/base");
const btc = __importStar(require("@scure/btc-signer"));
const execFileAsync = (0, node_util_1.promisify)(node_child_process_1.execFile);
/**
 * Where the regtest stack's services answer, read from `env`: the slot's host
 * ports (`E2E_*_HOST_PORT`, `stack-ports.ts`) on localhost, and for the chain
 * the `REGTEST_*_URL` overrides. Each address is worked out when it is read, so
 * loading this file needs no stack, and reading one that is not set throws.
 */
function regtestServiceUrls(env = process.env) {
    return {
        get esplora() { return (0, stack_ports_1.esploraUrl)(env); },
        get ord() { return (0, stack_ports_1.chainStack)(env).urls.ord; },
        get ordStock() { return (0, stack_ports_1.chainStack)(env).urls.ordStock; },
        get ordpoolBackend() { return (0, stack_ports_1.stackUrl)('ordpoolBackend', env); },
        get feesStub() { return (0, stack_ports_1.stackUrl)('feesStub', env); },
        get harness() { return (0, stack_ports_1.stackUrl)('harness', env); },
        get app() { return (0, stack_ports_1.stackUrl)('app', env); },
        get appBackend() { return (0, stack_ports_1.stackUrl)('appBackend', env); },
    };
}
/**
 * The `mempoolApiUrl` an SDK reader takes on regtest: the fees stub, which
 * answers esplora under /api like api.ordpool.space (it hands /api/* to
 * esplora), so a reader that builds its URL against the production form is
 * tested in it. The regtest jest config starts the stub (`mempool-api.global-setup`).
 */
const mempoolApiUrl = () => regtestServiceUrls().feesStub;
exports.mempoolApiUrl = mempoolApiUrl;
/** Base URL of the regtest cat21-ord (`--index-cat21`), as the specs and helpers reach it. */
const ordUrl = () => regtestServiceUrls().ord;
exports.ordUrl = ordUrl;
/** Base URL of the regtest stock ord. */
const ordStockUrl = () => regtestServiceUrls().ordStock;
exports.ordStockUrl = ordStockUrl;
/** The SDK harness page, as the wallet specs open it. */
const harnessUrl = () => `${regtestServiceUrls().harness}/`;
exports.harnessUrl = harnessUrl;
/**
 * Where the services answer INSIDE the compose network, for a command that
 * runs in a container (`docker exec ... ord --bitcoin-rpc-url`). Fixed: only
 * host ports move with the slot.
 */
const IN_CONTAINER_BITCOIND_RPC = 'bitcoind:18443';
/** The ord server, as an `ord` CLI in the same container reaches it. */
const IN_CONTAINER_ORD_URL = 'http://localhost:8080';
// The bitcoind WALLET these helpers spend from (`regtestWallet`, REGTEST_WALLET
// or `ordpool-e2e`), the name the bootstraps create it under.
const RPC_WALLET = (0, regtest_wallet_1.regtestWallet)();
/** `-rpcwallet=<name>` for a `bitcoin-cli` call, honouring REGTEST_WALLET. */
const RPC_WALLET_ARG = `-rpcwallet=${RPC_WALLET}`;
function getFundedAccount() {
    const address = process.env.REGTEST_FUNDED_ADDR;
    const wif = process.env.REGTEST_FUNDED_WIF;
    if (!address || !wif) {
        throw new Error('REGTEST_FUNDED_ADDR and REGTEST_FUNDED_WIF must be set — run e2e/regtest-bootstrap.sh first');
    }
    return { address, wif };
}
/** Run a bitcoin-cli command inside the bitcoind container. */
/**
 * Pipe a `bitcoin-cli` command into the regtest container. Args go
 * through execFileSync (no shell), so JSON payloads with braces and
 * colons don't need extra escaping.
 */
function rpc(...args) {
    return (0, node_child_process_1.execFileSync)('docker', ['exec', (0, stack_ports_1.chainStack)().containers.bitcoind, 'bitcoin-cli',
        '-regtest', '-rpcuser=ordpool', '-rpcpassword=ordpool', ...args], { encoding: 'utf8' }).trim();
}
/**
 * `rpc()` plus `JSON.parse`, with the response TYPED at the boundary instead of
 * cast at every call site. The caller names the shape once; a drifting field is
 * then a compile error rather than an `unknown` nobody checked.
 *
 * Typed readers for the four shapes this family actually parses are below; use
 * those in preference to naming a shape inline.
 */
function rpcJson(...args) {
    return JSON.parse(rpc(...args));
}
/** `getrawtransaction <txid> true`, typed. */
function rpcRawTransaction(txid) {
    return rpcJson('getrawtransaction', txid, 'true');
}
/** `listunspent <minconf>` on the funded regtest wallet, typed. */
function rpcListUnspent(minConf = 0) {
    return rpcJson(RPC_WALLET_ARG, 'listunspent', String(minConf));
}
/** `getaddressinfo <address>` on the funded regtest wallet, typed. */
function rpcAddressInfo(address) {
    return rpcJson(RPC_WALLET_ARG, 'getaddressinfo', address);
}
/**
 * What bitcoind says about transactions it was never given: whether it would
 * take them, and what it knows of its peers. It tells a transaction bitcoind
 * refuses from one that was never offered to it. A question that fails is
 * reported in its place, so the loss itself stays the error.
 */
function askAboutMissing(missing) {
    const ask = (name, answer) => {
        try {
            return `${name}: ${answer()}`;
        }
        catch (err) {
            return `${name}: could not be asked, ${err instanceof Error ? err.message : String(err)}`;
        }
    };
    return [
        ...missing.map((txid) => ask(`testmempoolaccept ${txid}`, () => {
            const hexOfTx = (0, node_child_process_1.execFileSync)('curl', ['-sS', '--fail', '--max-time', '10', `${(0, stack_ports_1.esploraUrl)()}/tx/${txid}/hex`], { encoding: 'utf8' }).trim();
            return rpc('testmempoolaccept', JSON.stringify([hexOfTx]));
        })),
        ask('getmempoolinfo', () => rpc('getmempoolinfo')),
        ask('getpeerinfo', () => rpc('getpeerinfo')),
    ].join('\n');
}
/**
 * Blocks until bitcoind knows every transaction the Esplora server has accepted
 * (`waitForNodeMempool`). `postTx` and `mineBlocks` do it themselves; a spec that
 * sends another way calls it before it asks bitcoind about the transaction.
 * `ORDPOOL_E2E_LOSS_FILE` is the run's `lossFile`; without it every call waits for itself.
 */
function waitForRelay() {
    (0, node_mempool_1.waitForNodeMempool)({
        accepted: () => (0, node_mempool_1.esploraMempoolTxids)((0, stack_ports_1.esploraUrl)()),
        known: () => rpcJson('getrawmempool'),
        timeoutMs: (0, e2e_timeout_1.e2eTimeoutMs)(),
        lossFile: process.env['ORDPOOL_E2E_LOSS_FILE'],
        explain: askAboutMissing,
    });
}
/**
 * Mine N blocks to a throwaway address. Returns the new tip height. What the
 * Esplora server has accepted by now is in the first of them.
 */
function mineBlocks(n) {
    waitForRelay();
    const address = rpc(RPC_WALLET_ARG, 'getnewaddress', '', 'legacy');
    rpc(RPC_WALLET_ARG, 'generatetoaddress', String(n), address);
    return Number(rpc('getblockcount'));
}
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
function fundWithFreshCoinbase(address) {
    rpc(RPC_WALLET_ARG, 'generatetoaddress', '1', address);
    // Coinbase outputs are unspendable until 100 further blocks confirm them.
    mineBlocks(100);
    return Number(rpc('getblockcount'));
}
/**
 * Mine a block that INCLUDES the given raw transactions, bypassing mempool
 * relay policy (the `generateblock` RPC). This is how a transaction relay
 * would reject — e.g. one carrying a sub-dust output — reaches the chain
 * out-of-band, exactly as a direct-to-miner submission (Slipstream / MARA)
 * would. Returns the new tip height.
 */
function mineBlockWithRawTxs(rawTxHexes) {
    const address = rpc(RPC_WALLET_ARG, 'getnewaddress', '', 'legacy');
    rpc('generateblock', address, JSON.stringify(rawTxHexes));
    return Number(rpc('getblockcount'));
}
/**
 * Wait until esplora serves the block at `targetHeight`: the height, that
 * block's transactions, and what they spend and pay (`waitForEsploraBlock` says
 * why the height alone is not enough).
 */
async function waitForEsploraSync(targetHeight) {
    await (0, esplora_synced_1.waitForEsploraBlock)({
        esploraUrl: (0, stack_ports_1.esploraUrl)(),
        height: targetHeight,
        blockHash: rpc('getblockhash', String(targetHeight)),
        timeoutMs: (0, e2e_timeout_1.e2eTimeoutMs)(),
    });
}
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
async function mineIndexed(n = 1) {
    const tip = mineBlocks(n);
    await waitForEsploraSync(tip);
    await Promise.all([waitForOrdStockSync(tip), waitForOrdSync(tip)]);
    return tip;
}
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
async function waitForUtxoMatching(address, predicate, description) {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let lastUtxos = [];
    while (Date.now() < deadline) {
        lastUtxos = await getUtxos(address);
        const hit = lastUtxos.find(predicate);
        if (hit)
            return hit;
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`UTXO matching "${description}" at ${address} didn't appear within ${timeoutMs}ms; got ${JSON.stringify(lastUtxos)}`);
}
/** Common case: poll for a UTXO of exactly `expectedSats`. */
async function waitForUtxoAt(address, expectedSats) {
    return waitForUtxoMatching(address, u => u.value === expectedSats, `value=${expectedSats}`);
}
/**
 * Wait until esplora lists the output of `txid` worth `expectedSats` at
 * `address`: the coin a funding transaction just made, not any coin of that
 * value already there (a seeded coin of the same value would be taken for
 * it and spent twice).
 */
async function waitForUtxoOf(address, txid, expectedSats) {
    return waitForUtxoMatching(address, (u) => u.txid === txid && u.value === expectedSats, `txid=${txid} value=${expectedSats}`);
}
/**
 * Wait until esplora's address-history index lists `expectedTxid`
 * against `address` (in either the spending or receiving slot).
 * Use this when you need to assert on the SAME tx from multiple
 * addresses' perspectives (e.g. confirm a redirect inscription
 * landed at B and NOT at A) — once the recipient sees the txid,
 * the sender's view is reliably up-to-date from the same
 * esplora.
 */
async function waitForAddressTxIndexed(address, expectedTxid) {
    await waitForUtxoMatching(address, u => u.txid === expectedTxid, `txid=${expectedTxid}`);
}
/**
 * Wait until esplora no longer lists `txid` in the mempool of `address`.
 * After a block esplora answers with the new tip first and refreshes its
 * mempool next; in between it still lists the block's transactions there, so
 * `waitForEsploraSync` alone says nothing about this list.
 */
async function waitForLeftMempool(address, txid) {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const res = await fetch(`${(0, stack_ports_1.esploraUrl)()}/address/${address}/txs/mempool`);
        if (!res.ok)
            throw new Error(`mempool of ${address}: ${res.status} ${await res.text()}`);
        if (!(await res.json()).some((tx) => tx.txid === txid))
            return;
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`${txid} is still in the mempool of ${address} after ${timeoutMs}ms`);
}
async function getUtxos(address) {
    const res = await fetch(`${(0, stack_ports_1.esploraUrl)()}/address/${address}/utxo`);
    if (!res.ok)
        throw new Error(`utxo fetch failed: ${res.status} ${await res.text()}`);
    const utxos = (await res.json());
    // One entry per outpoint. Around the moment a transaction confirms, esplora
    // can list the SAME outpoint twice, once confirmed and once not, so a spec
    // that sums this list sees double. Observed on regtest 2026-09-12: two
    // identical `<txid>:0` entries of 500 000 sats for an address that had
    // received 500 000 once. Both copies describe the same output, so keeping
    // either is correct; counting both is not.
    const byOutpoint = new Map();
    for (const u of utxos) {
        const key = `${u.txid}:${u.vout}`;
        if (!byOutpoint.has(key))
            byOutpoint.set(key, u);
    }
    return [...byOutpoint.values()];
}
async function getTxHex(txid) {
    const res = await fetch(`${(0, stack_ports_1.esploraUrl)()}/tx/${txid}/hex`);
    if (!res.ok)
        throw new Error(`tx hex fetch failed: ${res.status} ${await res.text()}`);
    return (await res.text()).trim();
}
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
function sendFromWalletChangeFirst(paymentAddress, amountBtc) {
    const unspent = JSON.parse(rpc(RPC_WALLET_ARG, 'listunspent', '100'));
    const coin = [...unspent].sort((a, b) => b.amount - a.amount)[0];
    if (!coin)
        throw new Error('sendFromWalletChangeFirst: no mature coin to fund from');
    const raw = rpc('createrawtransaction', JSON.stringify([{ txid: coin.txid, vout: coin.vout }]), JSON.stringify([{ [paymentAddress]: amountBtc }]));
    const funded = JSON.parse(rpc(RPC_WALLET_ARG, 'fundrawtransaction', raw, JSON.stringify({ changePosition: 0, add_inputs: false })));
    const signed = JSON.parse(rpc(RPC_WALLET_ARG, 'signrawtransactionwithwallet', funded.hex));
    return rpc(RPC_WALLET_ARG, 'sendrawtransaction', signed.hex).trim();
}
/** cat21-ord's keys of the cats on `outpoint` (`/output`'s `cats`). */
async function getCat21OrdOutputCats(outpoint) {
    const res = await fetch(`${(0, exports.ordUrl)()}/output/${outpoint}`, { headers: { Accept: 'application/json' } });
    if (!res.ok)
        throw new Error(`cat21-ord /output/${outpoint} returned ${res.status}: ${await res.text()}`);
    const body = (await res.json());
    return body.cats ?? [];
}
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
async function fundCommonSats(paymentAddress, amountBtc) {
    const txid = sendFromWalletChangeFirst(paymentAddress, amountBtc);
    await mineIndexed();
    await waitForUtxoOf(paymentAddress, txid, Math.round(amountBtc * 1e8));
}
/** Sends a transaction through the Esplora server; its txid, once bitcoind knows it too. */
async function postTx(hexPayload) {
    const res = await fetch(`${(0, stack_ports_1.esploraUrl)()}/tx`, {
        method: 'POST',
        body: hexPayload,
    });
    const body = (await res.text()).trim();
    if (!res.ok)
        throw new Error(`broadcast failed (${res.status}): ${body}`);
    waitForRelay();
    return body;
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
async function waitForTxConfirmed(txid) {
    (0, stack_ports_1.chainStack)(); // the retries below would hide that no stack is named
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let lastSeen;
    while (Date.now() < deadline) {
        const tx = await getTx(txid).catch(() => undefined);
        if (tx) {
            lastSeen = tx;
            if (tx.status.confirmed && tx.status.block_hash)
                return tx;
        }
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`tx ${txid} not confirmed within ${timeoutMs}ms; ` +
        `last status: ${lastSeen ? JSON.stringify(lastSeen.status) : 'not-found'}`);
}
async function getTx(txid) {
    const res = await fetch(`${(0, stack_ports_1.esploraUrl)()}/tx/${txid}`);
    if (!res.ok)
        throw new Error(`tx fetch failed: ${res.status} ${await res.text()}`);
    return res.json();
}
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
// ─── cat21-ord helpers ───────────────────────────────────────────────
//
// Used by the multi-step `cat21-flow-roundtrip` spec for two things:
//   1. Verifying the cat's current address after each step (the spec
//      asks ord which address owns inscription <minting_tx>i0).
//   2. Producing ord's reference bid PSBT for byte-comparison
//      against the SDK's `buildCat21BidPsbt` output.
//
// ord serves HTML by default; every query here sends
// `Accept: application/json` to get structured output. cat21-ord answers
// about a cat under its own key for it (`cat21OrdKeyOfCat`).
/** cat21-ord's key for the cat minted in `mintTxid`, for a cat21-ord request. */
function cat21OrdKeyOfMint(mintTxid) {
    return (0, cat_utxo_content_1.cat21OrdKeyOfCat)((0, cat_utxo_content_1.parseCatId)(mintTxid));
}
/**
 * Poll ord's HTTP server until it answers `/status` with a 2xx — the
 * binary takes a moment to warm its index before binding. The compose
 * file has no healthcheck because the slim runtime image lacks wget/curl,
 * so the test bootstrap polls here.
 */
async function waitForOrdReady() {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const ok = await fetch(`${(0, exports.ordUrl)()}/status`, { headers: { Accept: 'application/json' } }).then(r => r.ok).catch(() => false);
        if (ok)
            return;
        await new Promise(r => setTimeout(r, 500));
    }
    throw new Error(`ord didn't respond on /status within ${timeoutMs}ms`);
}
/**
 * Block until ord has indexed up to (at least) `targetHeight`. ord's
 * indexer is one step behind esplora/bitcoind, it sees the new block
 * via ZMQ or polling and runs its CAT-21 filter on every tx. Without
 * this gate the cat-state assertions race the indexer.
 */
async function waitForOrdSync(targetHeight) {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const status = await fetch(`${(0, exports.ordUrl)()}/status`, {
            headers: { Accept: 'application/json' },
        }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (status && typeof status.height === 'number' && status.height >= targetHeight)
            return;
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`ord didn't reach height ${targetHeight} within ${timeoutMs}ms`);
}
/**
 * Fetch a cat's inscription record from ord. Returns the owner address,
 * current UTXO, and other ord-side state. Throws on any non-2xx — the
 * caller passes through after asserting on shape.
 */
async function getOrdInscription(inscriptionId) {
    const res = await fetch(`${(0, exports.ordUrl)()}/inscription/${inscriptionId}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`ord /inscription/${inscriptionId} returned ${res.status}: ${await res.text()}`);
    }
    return res.json();
}
/**
 * Wait until ord reports the cat at `inscriptionId` is owned by
 * `expectedAddress`. Polls every 300ms; throws on timeout with the
 * last-observed owner.
 *
 * Use this after each broadcast + confirm step in the multi-step spec
 * to assert the cat actually moved where the SDK said it would.
 */
async function waitForCatAtAddress(inscriptionId, expectedAddress) {
    (0, stack_ports_1.chainStack)(); // the retries below would hide that no stack is named
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let lastSeen;
    while (Date.now() < deadline) {
        const insc = await getOrdInscription(inscriptionId).catch(() => undefined);
        if (insc) {
            lastSeen = insc;
            if (insc.address === expectedAddress)
                return insc;
        }
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`cat ${inscriptionId} not at ${expectedAddress} within ${timeoutMs}ms; ` +
        `last owner: ${lastSeen?.address ?? 'unknown'}`);
}
/**
 * Invoke ord's CLI inside the regtest container. Returns stdout
 * trimmed. Errors bubble up via execFileSync's non-zero-exit throw.
 *
 * The container's `command:` runs `ord ... server ...`; this helper
 * spawns a SECOND ord process via `docker exec` for one-shot wallet
 * commands. Both processes read the same regtest bitcoind + index dir,
 * so wallet operations are immediately visible to the running server.
 */
function ordCli(...args) {
    return (0, node_child_process_1.execFileSync)('docker', [
        'exec', (0, stack_ports_1.chainStack)().containers.ord,
        'ord',
        '--regtest',
        '--index-cat21',
        '--index-sats',
        '--index-addresses',
        `--bitcoin-rpc-url=${IN_CONTAINER_BITCOIND_RPC}`,
        '--bitcoin-rpc-username=ordpool',
        '--bitcoin-rpc-password=ordpool',
        '--data-dir=/data',
        ...args,
    ], { encoding: 'utf8' }).trim();
}
/**
 * `ord wallet …` requires `--name <NAME>` + `--server-url <URL>` on the
 * wallet subcommand (NOT global). Inside the container the running
 * ord-server is reachable at localhost:8080.
 *
 * `--no-sync`: ord's wallet constructor refuses to run when the ord
 * server is even a few blocks behind bitcoind ("`ord server` N blocks
 * behind `bitcoind`"). Jest runs the regtest spec FILES in parallel
 * workers against ONE shared bitcoind, so a sibling spec mining blocks
 * makes the tip a moving target while this wallet command runs — the
 * guard then fires on address derivation or tx construction that don't
 * depend on the exact tip. Every caller that needs the server actually
 * caught up gates it explicitly with `waitForOrdSync` /
 * `waitForOrdStockSync` before READING an inscription, so dropping the
 * constructor's tip check here is safe: the wallet still uses whatever
 * the server has already indexed.
 */
function ordWalletCli(walletName, ...subcommandArgs) {
    return ordCli('wallet', '--no-sync', '--name', walletName, '--server-url', IN_CONTAINER_ORD_URL, ...subcommandArgs);
}
function ordCreateBid(inscriptionId, amountSats, feeRateSatPerVb, wallet) {
    const stdout = ordWalletCli(wallet, 'offer', 'create', '--inscription', inscriptionId, '--amount', `${amountSats}sat`, '--fee-rate', String(feeRateSatPerVb));
    return JSON.parse(stdout);
}
/**
 * The seller side of a bid: `ord wallet offer accept`. ord runs every
 * check it runs before signing (no input specifies a sighash type, exactly one
 * input owned by the wallet carrying `inscriptionId`, buyer inputs finalised,
 * the wallet's balance change equals `amountSats`). `dry-run` stops there and
 * prints the txid it would broadcast; `broadcast` signs the seller input and
 * sends the transaction through the node. A refusal throws with ord's stderr.
 */
function ordAcceptBid(inscriptionId, amountSats, psbtBase64, wallet, mode) {
    const stdout = ordWalletCli(wallet, 'offer', 'accept', '--inscription', inscriptionId, '--amount', `${amountSats}sat`, '--psbt', psbtBase64, ...(mode === 'dry-run' ? ['--dry-run'] : []));
    return JSON.parse(stdout);
}
/**
 * Reference `ord wallet send` (the stock transfer). `--dry-run` returns the
 * constructed PSBT without broadcasting, for byte-comparison against the SDK's
 * transfer. `postageSats` maps to ord's `--postage` (default 10000 when
 * omitted). The wallet must OWN the inscription being sent.
 */
function ordWalletSend(recipientAddress, inscriptionId, feeRateSatPerVb, postageSats, wallet) {
    const args = ['send', '--dry-run', '--fee-rate', String(feeRateSatPerVb)];
    if (postageSats !== undefined)
        args.push('--postage', `${postageSats}sat`);
    args.push(recipientAddress, inscriptionId);
    return JSON.parse(ordWalletCli(wallet, ...args));
}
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
async function waitForOrdWalletCardinal(walletName, minSats) {
    (0, stack_ports_1.chainStack)(); // the retries below would hide that no stack is named
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let lastSeen = '<never read>';
    while (Date.now() < deadline) {
        try {
            const outputs = JSON.parse(ordWalletCli(walletName, 'outputs'));
            // Name what ord thinks is on each output. "(inscribed)" alone cannot
            // distinguish a cat (cat21-ord indexes nLockTime=21 txs as fake
            // inscriptions, so a funding coin whose sats passed through one is
            // labelled inscribed) from a real inscription, and those have different
            // causes and different fixes.
            lastSeen = outputs
                .map(o => `${o.output}=${o.amount}${o.inscriptions?.length ? ` inscribed[${o.inscriptions.join('|')}]` : ''}`)
                .join(', ') || '<empty>';
            const cardinal = outputs.find(o => o.amount >= minSats && !(o.inscriptions && o.inscriptions.length));
            if (cardinal)
                return;
        }
        catch (e) {
            lastSeen = `<outputs failed: ${e.message.split('\n')[0]}>`;
        }
        await new Promise(r => setTimeout(r, 500));
    }
    throw new Error(`ord wallet "${walletName}" never showed a cardinal of >= ${minSats} sats within ${timeoutMs}ms. ` +
        `Its --no-sync view held: ${lastSeen}\n` +
        'If the funding coin itself is listed as inscribed, this is NOT a sync race: ord genuinely ' +
        'has no cardinal to spend, which is the same fact `ord wallet send` reports as "not enough ' +
        'cardinal UTXOs". On a chain indexed with --index-cat21 that happens when the coin\'s sats ' +
        'passed through an nLockTime=21 transaction, so the fix is to fund from sats that cannot ' +
        'have, not to wait longer.');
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
function ordCliErrorSays(e, ...needles) {
    const err = e;
    const text = [err.message, err.stderr, err.stdout]
        .map(part => (part == null ? '' : String(part)))
        .join('\n');
    return needles.some(n => text.includes(n));
}
/**
 * Create a cat-aware ord wallet and return its first receive address. Every
 * caller passes a name unique to its run (`<base>-${Date.now().toString(36)}`):
 * a create that answers "already exists" means another spec's wallet, with its
 * coins and inscriptions, and is an error, never reused.
 */
function ordCreateWallet(name) {
    ordWalletCli(name, 'create');
    return ordWalletReceive(name);
}
/** A further receive address of an existing cat-aware ord wallet. */
function ordWalletReceive(name) {
    const stdout = ordWalletCli(name, 'receive');
    const parsed = JSON.parse(stdout);
    if (parsed.address)
        return parsed.address;
    if (parsed.addresses && parsed.addresses.length > 0)
        return parsed.addresses[0];
    throw new Error(`unexpected ord wallet receive shape: ${stdout}`);
}
/**
 * Write arbitrary bytes to a file inside the cat21-ord container (via
 * base64 to survive any byte value / the shell). Used to feed `ord wallet
 * inscribe --file` a known content for byte-parity comparison.
 */
function writeCat21OrdFile(containerPath, content) {
    const b64 = Buffer.from(content).toString('base64');
    (0, node_child_process_1.execFileSync)('docker', ['exec', (0, stack_ports_1.chainStack)().containers.ord, 'sh', '-c', `printf %s '${b64}' | base64 -d > '${containerPath}'`], { encoding: 'utf8' });
}
/**
 * Run ord's OWN `wallet inscribe` (the reference implementation). Returns
 * the commit + reveal txids. `--no-backup` avoids ord's recovery-key
 * import into bitcoind (which fails on the shared regtest wallet). The
 * envelope-construction code (`append_reveal_script`) is identical to
 * stock ord, so the reveal's envelope bytes are ord-canonical.
 */
function ordWalletInscribe(walletName, containerFilePath, feeRateSatPerVb, extraArgs = []) {
    const stdout = ordWalletCli(walletName, 'inscribe', '--no-backup', '--fee-rate', String(feeRateSatPerVb), '--file', containerFilePath, ...extraArgs);
    const parsed = JSON.parse(stdout);
    return { commit: parsed.commit, reveal: parsed.reveal };
}
/**
 * Assert the cat actually LANDED: output 0 of the confirmed tx pays the
 * recipient ordinals address with the fresh-cat postage. Ordinal theory
 * assigns the cat to the first sat of the first output, so a builder or
 * signer regression that swaps output order (change at vout 0) or routes
 * vout 0 to the payment address mints the cat onto the WRONG sat while
 * locktime/parser checks stay green. Chain-truth from esplora, not from
 * locally decoded bytes.
 */
function assertCatLandsAtRecipient(tx, recipientAddress, expectedPostageSats = 546) {
    const vout0 = tx.vout[0];
    if (vout0?.scriptpubkey_address !== recipientAddress) {
        throw new Error(`Cat did NOT land at the recipient: vout[0] pays ${vout0?.scriptpubkey_address ?? '(none)'}, ` +
            `expected ${recipientAddress}`);
    }
    if (vout0.value !== expectedPostageSats) {
        throw new Error(`Cat output has wrong postage: vout[0].value = ${vout0.value}, expected ${expectedPostageSats}`);
    }
}
function assertAllInputsSighashAll(tx) {
    for (let i = 0; i < tx.vin.length; i++) {
        const input = tx.vin[i];
        if (input.is_coinbase)
            continue;
        const witness = input.witness ?? [];
        if (witness.length > 0) {
            const sigHex = witness[0];
            const isTaproot = input.prevout?.scriptpubkey_type === 'v1_p2tr';
            if (isTaproot) {
                if (sigHex.length === 128)
                    continue;
                if (sigHex.length === 130) {
                    const flag = sigHex.slice(-2);
                    if (flag === '01')
                        continue;
                    throw new Error(`Input ${i}: Taproot sighash flag 0x${flag} (expected 0x01 = SIGHASH_ALL)`);
                }
                throw new Error(`Input ${i}: Taproot sig wrong length ${sigHex.length / 2} bytes (expected 64 or 65)`);
            }
            const flag = sigHex.slice(-2);
            if (flag !== '01')
                throw new Error(`Input ${i}: SegWit sighash flag 0x${flag} (expected 0x01 = SIGHASH_ALL)`);
        }
        else if (input.scriptsig) {
            const ss = input.scriptsig;
            const pushLen = parseInt(ss.slice(0, 2), 16);
            const sigEnd = (1 + pushLen) * 2;
            const sigHex = ss.slice(2, sigEnd);
            const flag = sigHex.slice(-2);
            if (flag !== '01')
                throw new Error(`Input ${i}: Legacy sighash flag 0x${flag} (expected 0x01 = SIGHASH_ALL)`);
        }
    }
}
// ─── stock-ord helpers (no --index-cat21) ────────────────────────────
//
// Used by `inscribe-ord-indexing-roundtrip.spec.ts` to verify that
// a real upstream-style ord recognises the SDK's inscriptions. The
// cat21-ord container above runs with --index-cat21 which filters
// out regular inscriptions; stock ord indexes them like upstream.
/** Build an inscription id from txid + output index (`<txid>i<index>`). */
function inscriptionId(txid, index = 0) {
    return `${txid}i${index}`;
}
/**
 * Poll stock ord's HTTP server until it answers `/status` with a
 * 2xx. Same warm-up rationale as `waitForOrdReady`.
 */
async function waitForOrdStockReady() {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const ok = await fetch(`${(0, exports.ordStockUrl)()}/status`).then(r => r.ok).catch(() => false);
        if (ok)
            return;
        await new Promise(r => setTimeout(r, 500));
    }
    throw new Error(`stock ord didn't respond on /status within ${timeoutMs}ms (is the ord-stock profile up?)`);
}
/**
 * Block until stock ord has indexed up to (at least) `targetHeight`.
 * ord's indexer lags bitcoind by a few hundred ms; without this gate
 * the inscription-lookup assertions race the indexer.
 */
async function waitForOrdStockSync(targetHeight) {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const status = await fetch(`${(0, exports.ordStockUrl)()}/status`, {
            headers: { Accept: 'application/json' },
        }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (status && typeof status.height === 'number' && status.height >= targetHeight)
            return;
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`stock ord didn't reach height ${targetHeight} within ${timeoutMs}ms`);
}
/**
 * Fetch an inscription record from stock ord. Throws on any non-2xx;
 * callers wrap in `waitForOrdStockInscription` if they need to poll.
 */
async function getStockOrdInscription(id) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/inscription/${id}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`stock ord /inscription/${id} returned ${res.status}: ${await res.text()}`);
    }
    return res.json();
}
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
async function getStockOrdOutputInscriptions(outpoint) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/output/${outpoint}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`stock ord /output/${outpoint} returned ${res.status}: ${await res.text()}`);
    }
    const body = (await res.json());
    return body.inscriptions ?? [];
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
async function seedRuneCoin(options = {}) {
    const runeName = options.runeName ?? uniqueRuneName();
    const walletName = options.walletName ?? uniqueSeedWalletName('rune-etcher');
    const feeRate = options.feeRate ?? 2;
    ordStockCreateWallet(walletName);
    const ordAddress = JSON.parse(ordStockWalletCli(walletName, 'receive'));
    const fundTo = ordAddress.address ?? ordAddress.addresses?.[0];
    if (!fundTo)
        throw new Error('seedRuneCoin: ord wallet gave no receive address');
    await sendFromCleanFunderCoin({ [fundTo]: '5.0' });
    writeOrdStockFile('/tmp/rune-payload.txt', new TextEncoder().encode(`rune etch ${runeName}`));
    const batch = [
        'mode: separate-outputs',
        'postage: 10000',
        'inscriptions:',
        '  - file: /tmp/rune-payload.txt',
        'etching:',
        `  rune: ${runeName}`,
        '  divisibility: 2',
        '  premine: 1000.00',
        '  supply: 1000.00',
        '  symbol: "@"',
        '  turbo: true',
        '',
    ].join('\n');
    writeOrdStockFile('/tmp/rune-batch.yaml', new TextEncoder().encode(batch));
    // Mine through the commitment's maturity while ord runs, slowly enough that
    // ord's indexer keeps pace.
    //
    // The etch MUST be the async CLI. `ord wallet batch` does not return until
    // the commitment has six confirmations, and on regtest nothing produces
    // those blocks unless this loop does. Against the SYNCHRONOUS call the two
    // deadlock outright: execFileSync owns the event loop, so this timer never
    // fires, the blocks are never mined, the commitment never matures, and the
    // call waits forever.
    let mining = true;
    const miner = (async () => {
        await new Promise((r) => setTimeout(r, 8_000));
        while (mining) {
            try {
                mineBlocks(1);
            }
            catch { /* the etch may already be done */ }
            await new Promise((r) => setTimeout(r, 6_000));
        }
    })();
    let result;
    try {
        result = JSON.parse(await ordStockWalletCliAsync(walletName, 'batch', '--fee-rate', String(feeRate), '--no-backup', '--batch', '/tmp/rune-batch.yaml'));
    }
    finally {
        mining = false;
        await miner;
    }
    const location = result.rune?.location;
    if (!location)
        throw new Error(`seedRuneCoin: ord reported no rune location: ${JSON.stringify(result)}`);
    const [txid, voutText] = location.split(':');
    const vout = Number(voutText);
    await mineIndexed(2);
    const output = await getStockOrdOutput(`${txid}:${vout}`);
    const entry = output.runes?.[runeName];
    if (!entry) {
        throw new Error(`seedRuneCoin: stock ord reports no rune on ${txid}:${vout} (${JSON.stringify(output.runes)}). ` +
            'Is --index-runes on? Without it /output.runes is always null and no rune spec can prove anything.');
    }
    const etching = await fetch(`${(0, exports.ordStockUrl)()}/rune/${encodeURIComponent(runeName)}`, {
        headers: { Accept: 'application/json' },
    }).then((r) => r.json());
    let seeded = { txid, vout, value: output.value, address: output.address };
    let heldAmount = entry.amount;
    if (options.address !== undefined) {
        // The funding scan reads the PAYMENT address, so a rune left at ord's own
        // address is a coin the scan never sees.
        const sendArgs = ['send', '--fee-rate', String(feeRate)];
        if (options.valueSats !== undefined)
            sendArgs.push('--postage', `${options.valueSats}sat`);
        sendArgs.push(options.address, `${options.sendAmount ?? '1000'}:${runeName}`);
        const sent = ordStockWalletCli(walletName, ...sendArgs);
        const sentTxid = JSON.parse(sent).txid;
        await mineIndexed();
        const moved = await findRuneOutput(sentTxid, runeName, options.address);
        if (options.valueSats !== undefined && moved.value !== options.valueSats) {
            throw new Error(`seedRuneCoin: the rune landed on a ${moved.value}-sat coin, not the ${options.valueSats} asked for. ` +
                'A guard spec positions this coin by value, so a different one silently changes what is proven.');
        }
        seeded = { txid: sentTxid, vout: moved.vout, value: moved.value, address: moved.address };
        heldAmount = moved.amount;
    }
    return {
        ...seeded,
        runeName,
        amount: heldAmount,
        divisibility: entry.divisibility,
        symbol: entry.symbol,
        etchingTxid: etching.entry?.etching ?? '',
    };
}
/**
 * The output of `txid` that actually carries `runeName`, at `address`.
 *
 * A rune send is not a plain payment: ord emits an OP_RETURN runestone plus
 * recipient and change outputs, and the edict inside the runestone decides
 * which output receives the rune. The index is ord's to choose, so assuming
 * one silently hands back a coin carrying no rune, which then reads as a
 * perfectly clean coin to anything that inspects it. Ask ord instead.
 */
async function findRuneOutput(txid, runeName, address) {
    const raw = JSON.parse(rpc('getrawtransaction', txid, 'true'));
    const seen = [];
    for (let vout = 0; vout < raw.vout.length; vout++) {
        const output = await getStockOrdOutput(`${txid}:${vout}`);
        const held = output.runes?.[runeName];
        if (!held)
            continue;
        seen.push(`${vout}@${output.address}`);
        if (output.address === address)
            return { vout, value: output.value, address: output.address, amount: held.amount };
    }
    throw new Error(`findRuneOutput: no output of ${txid} carries ${runeName} at ${address}. ` +
        `Outputs holding the rune: ${seen.length ? seen.join(', ') : 'none'}.`);
}
/**
 * The rune coin carries a notable sat too, for the same reason the inscribed
 * one does, so assert the RUNE specifically and never a generic "has content"
 * signal. When asserting rendered text, note that a rune pile's symbol is
 * preceded by a NON-BREAKING space (U+00A0), because ord's `Display for Pile`
 * emits one and `formatRunePile` matches it. `toContain('1000 @')` written with
 * an ordinary space does not match, and the failure prints as
 * Expected "1000 @" / Received "1000 @" with nothing visibly different.
 */
/** A fresh spaced rune name; ord refuses a name already etched on this chain. */
function uniqueRuneName() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let n = Date.now();
    let suffix = '';
    while (suffix.length < 8) {
        suffix = alphabet[n % 26] + suffix;
        n = Math.floor(n / 26);
    }
    return `ORDPOOL\u2022${suffix}`;
}
/**
 * A seeding wallet name that cannot collide with another call in the same
 * container.
 *
 * Two specs seeding the same asset class share a wallet, its funding and its
 * UTXO set, so each one's coin selection depends on what the other left
 * behind. The failure does not look like a collision: the second caller gets
 * a coin, `ordStockCreateWallet` tolerates the existing wallet, and the spec
 * fails much later on an assertion about what the picker rendered.
 *
 * Sharing is still available by passing an explicit `walletName`, which is the
 * right way round: a caller that wants two seeds in one wallet says so, and a
 * caller that says nothing cannot be surprised by another spec's leftovers.
 */
let seedWalletSeq = 0;
function uniqueSeedWalletName(base) {
    // The counter restarts in every spec file (a fresh module per file, the
    // same pid), so the time keeps names apart across files in one run.
    seedWalletSeq += 1;
    return `${base}-${process.pid}-${Date.now().toString(36)}-${seedWalletSeq}`;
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
async function seedInscribedCoin(options) {
    if (options.inscriptionAt !== undefined)
        return seedInscriptionAtOffset(options);
    // The 2 000 000 default is deliberately large for callers that just need an
    // inscribed coin to exist. It is the WRONG value for a funding-guard spec:
    // best-fit selection takes the SMALLEST covering coin, so a coin this size is
    // never a candidate and the spec passes with the guard deleted. Guard specs
    // pass `valueSats` explicitly, which `seedDirtyCoin` requires.
    const postageSats = options.valueSats ?? options.postageSats ?? 2_000_000;
    const walletName = options.walletName ?? uniqueSeedWalletName('seed-inscribed');
    const feeRate = options.feeRate ?? 2;
    // Fund ord's own wallet with room for the postage plus fees.
    const needBtc = ((postageSats + 1_000_000) / 1e8).toFixed(8);
    await fundOrdStockWallet(walletName, needBtc);
    const body = `seeded inscription for the funding-safety guard ${Date.now()}`;
    const path = `/tmp/seed-inscribed-${Date.now()}.txt`;
    writeOrdStockFile(path, new TextEncoder().encode(body));
    const { reveal } = ordStockWalletInscribe(walletName, path, feeRate, [
        '--postage', `${postageSats}sat`,
        '--destination', options.address,
    ]);
    await mineIndexed();
    const inscriptionId = `${reveal}i0`;
    await waitForOrdStockInscription(inscriptionId);
    // Read the coin back from ord rather than assuming the reveal's shape, and
    // refuse to hand back a coin ord does not actually report as inscribed:
    // a guard spec seeded with a clean coin would pass while proving nothing.
    const outpoint = `${reveal}:0`;
    const output = await getStockOrdOutput(outpoint);
    if (!output.inscriptions?.includes(inscriptionId)) {
        throw new Error(`seedInscribedCoin: stock ord does not report ${inscriptionId} on ${outpoint}; ` +
            `it reports ${JSON.stringify(output.inscriptions)}. The coin would not exercise the guard.`);
    }
    if (output.value !== postageSats) {
        throw new Error(`seedInscribedCoin: ${outpoint} holds ${output.value} sats, not the ${postageSats} asked for. ` +
            'A guard spec positions this coin by value, so a different one silently changes what is proven.');
    }
    // The inscription must sit on the coin's first sat: a spec about the sat a
    // new inscription or cat lands on (offset 0 of a funding coin) proves
    // nothing on a coin whose inscription sits elsewhere.
    const { satpoint, sat } = await firstSatOf('seedInscribedCoin', outpoint, inscriptionId, await getStockOrdInscription(inscriptionId));
    return { txid: reveal, vout: 0, value: output.value, inscriptionId, address: output.address, satpoint, sat };
}
/** `seedInscribedCoin` with `inscriptionAt`, checked through stock ord at the exact satpoint. */
async function seedInscriptionAtOffset(options) {
    const offset = options.inscriptionAt;
    const valueSats = options.valueSats ?? options.postageSats ?? 2_000_000;
    if (!Number.isInteger(offset) || offset < 1 || offset >= valueSats) {
        throw new Error(`seedInscribedCoin: inscriptionAt must be a whole number from 1 up to below valueSats ${valueSats}; got ${offset}`);
    }
    const mover = moveKey('seedInscribedCoin');
    const inscribed = await seedInscribedCoin({ address: mover.address, valueSats: 546, walletName: options.walletName, feeRate: options.feeRate });
    const txid = await mover.moveBehind(inscribed, offset, options.address, valueSats);
    const outpoint = `${txid}:0`;
    const answer = await getStockOrdInscription(inscribed.inscriptionId);
    const output = await getStockOrdOutput(outpoint);
    if (answer.satpoint !== `${outpoint}:${offset}` || typeof answer.sat !== 'number') {
        throw new Error(`seedInscribedCoin: ${inscribed.inscriptionId} sits at ${String(answer.satpoint)}, expected ${outpoint}:${offset}`);
    }
    if (JSON.stringify(output.inscriptions ?? []) !== JSON.stringify([inscribed.inscriptionId]) || output.value !== valueSats) {
        throw new Error(`seedInscribedCoin: ${outpoint} reports ${JSON.stringify({ inscriptions: output.inscriptions, value: output.value })}, expected only ${inscribed.inscriptionId} on ${valueSats} sats`);
    }
    return { txid, vout: 0, value: valueSats, inscriptionId: inscribed.inscriptionId, address: output.address, satpoint: answer.satpoint, sat: answer.sat };
}
/**
 * The satpoint and sat an index reports for an asset, checked to be the first
 * sat of `outpoint`. Throws otherwise, naming what the index said.
 */
async function firstSatOf(seed, outpoint, assetId, answer) {
    const satpoint = typeof answer.satpoint === 'string' ? answer.satpoint : null;
    const sat = typeof answer.sat === 'number' ? answer.sat : null;
    if (satpoint !== `${outpoint}:0` || sat === null) {
        throw new Error(`${seed}: ${assetId} sits at satpoint ${String(satpoint)} (sat ${String(sat)}), not on the first sat of ${outpoint}`);
    }
    return { satpoint, sat };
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
async function seedRareSatCoin(options = {}) {
    if (options.rareAt !== undefined)
        return seedRareSatAtOffset(options);
    const address = options.address ?? rpc(RPC_WALLET_ARG, 'getnewaddress').trim();
    // The notable sat is the FIRST sat of vout 0, and FIFO puts it there whatever
    // that output is worth, so the value is free to be whatever the caller needs.
    // It matters because a guard spec has to seed the coin where an unguarded
    // best-fit selection would actually pick it, and best-fit takes the SMALLEST
    // covering coin: a rare-sat coin seeded at half a bitcoin is never a
    // candidate, so its survival proves nothing.
    const valueSats = options.valueSats ?? 50_000_000;
    // It has to be a real COINBASE output, not merely the biggest coin. Only a
    // coinbase begins at a block's first sat; a change output from an earlier
    // seed begins mid-block, and funding from one yields a common sat. Repeated
    // seeding exhausts the pristine coinbases, so the type is checked rather
    // than assumed from the size.
    const unspent = JSON.parse(rpc(RPC_WALLET_ARG, 'listunspent', '100'));
    const byValue = [...unspent].sort((a, b) => b.amount - a.amount);
    let coinbase;
    for (const candidate of byValue) {
        if (candidate.vout !== 0)
            continue; // a coinbase pays its subsidy to vout 0
        const tx = JSON.parse(rpc('getrawtransaction', candidate.txid, '1'));
        if (tx.vin[0]?.coinbase !== undefined) {
            coinbase = candidate;
            break;
        }
    }
    if (!coinbase) {
        throw new Error('seedRareSatCoin: no unspent mature COINBASE output to seed from. ' +
            'Mine more blocks, or the chain has had its block-first sats spent.');
    }
    const raw = rpc('createrawtransaction', JSON.stringify([{ txid: coinbase.txid, vout: coinbase.vout }]), JSON.stringify([{ [address]: Number((valueSats / 1e8).toFixed(8)) }]));
    // changePosition 1 keeps the payment at vout 0, so it inherits the input's
    // first sats. Change after it takes the rest.
    const funded = JSON.parse(rpc(RPC_WALLET_ARG, 'fundrawtransaction', raw, JSON.stringify({ changePosition: 1 })));
    const signed = JSON.parse(rpc(RPC_WALLET_ARG, 'signrawtransactionwithwallet', funded.hex));
    const txid = rpc('sendrawtransaction', signed.hex).trim();
    await mineIndexed();
    const output = await getStockOrdOutput(`${txid}:0`);
    const sat = output.sat_ranges[0][0];
    const { rarity } = await getStockOrdSat(sat);
    if (rarity === 'common') {
        throw new Error(`seedRareSatCoin: the seeded coin's first sat ${sat} is common, not notable. ` +
            'The chosen input was not a coinbase, or its first sats were already spent.');
    }
    if (output.value !== valueSats) {
        throw new Error(`seedRareSatCoin: ${txid}:0 holds ${output.value} sats, not the ${valueSats} asked for. ` +
            'A guard spec positions this coin by value, so a different one silently changes what is proven.');
    }
    return { txid, vout: 0, value: output.value, sat, rarity, address: output.address };
}
/**
 * Whether `sat` is a rare palindrome sat of the 1D, 2D or 3D form: its decimal
 * number reads the same both ways and uses at most three distinct digits.
 * Written here from the definition (docs/sat-palindrome-mapping.md, the Xverse
 * sattributes it cites), not from the SDK's detector, so a spec's expectation
 * does not come from the code it checks. Perfect palinception and paliblock
 * are not covered: a seed only needs one form to be present.
 */
function isFewDigitPalindrome(sat) {
    const digits = String(sat);
    return digits === [...digits].reverse().join('') && new Set(digits).size <= 3;
}
/**
 * The first few-digit palindrome sat from `from` on and before `end`, or null
 * when there is none. A palindrome is given by its first half, so only halves
 * are tried: the next one can be hundreds of millions of sats away, too many to
 * look at one by one. It never has more digits than `from`, because 99...9 is
 * one itself.
 */
function firstFewDigitPalindrome(from, end) {
    const { length } = String(from);
    for (let half = Number(String(from).slice(0, Math.ceil(length / 2)));; half++) {
        const digits = String(half);
        const sat = Number(digits + [...digits].reverse().join('').slice(length % 2));
        if (sat >= end)
            return null;
        if (sat >= from && isFewDigitPalindrome(sat))
            return sat;
    }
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
async function seedPalindromeCoin(options) {
    const { address, valueSats } = options;
    const unspent = JSON.parse(rpc(RPC_WALLET_ARG, 'listunspent', '100'));
    // Oldest first, so the first coinbase met is the earliest one: asking the node about every coin takes
    // longer with every block the suite mines.
    const oldestFirst = [...unspent].sort((a, b) => b.confirmations - a.confirmations);
    // The coinbase's sats start at its block's first sat. The first palindrome
    // behind a dust-safe lead decides how many sats go back to the wallet
    // first, so the seeded coin starts on it whichever block it is.
    const LEAD = 1_000;
    let coinbase;
    for (const candidate of oldestFirst) {
        if (candidate.vout !== 0)
            continue; // a coinbase pays its subsidy to vout 0
        const tx = JSON.parse(rpc('getrawtransaction', candidate.txid, '1'));
        if (tx.vin[0]?.coinbase === undefined || !tx.blockhash)
            continue;
        const [[first, end]] = (await getStockOrdOutput(`${candidate.txid}:${candidate.vout}`)).sat_ranges;
        const sat = firstFewDigitPalindrome(first + LEAD, end - valueSats + 1);
        if (sat === null)
            continue;
        const { height } = JSON.parse(rpc('getblockheader', tx.blockhash));
        coinbase = { txid: candidate.txid, vout: candidate.vout, height, skip: sat - first };
        break;
    }
    if (!coinbase)
        throw new Error('seedPalindromeCoin: no unspent mature coinbase output holds a palindrome of at most three distinct digits');
    const back = rpc(RPC_WALLET_ARG, 'getnewaddress').trim();
    const raw = rpc('createrawtransaction', JSON.stringify([{ txid: coinbase.txid, vout: coinbase.vout }]), JSON.stringify([{ [back]: Number((coinbase.skip / 1e8).toFixed(8)) }, { [address]: Number((valueSats / 1e8).toFixed(8)) }]));
    // changePosition 2 keeps vout 0 and vout 1 first in line for the input's sats.
    const funded = JSON.parse(rpc(RPC_WALLET_ARG, 'fundrawtransaction', raw, JSON.stringify({ changePosition: 2 })));
    const signed = JSON.parse(rpc(RPC_WALLET_ARG, 'signrawtransactionwithwallet', funded.hex));
    const txid = rpc('sendrawtransaction', signed.hex).trim();
    await mineIndexed();
    const output = await getStockOrdOutput(`${txid}:1`);
    if (output.value !== valueSats) {
        throw new Error(`seedPalindromeCoin: ${txid}:1 holds ${output.value} sats, not the ${valueSats} asked for`);
    }
    for (const [start, end] of output.sat_ranges) {
        for (let sat = start; sat < end; sat++) {
            if (isFewDigitPalindrome(sat))
                return { txid, vout: 1, value: output.value, sat, coinbaseHeight: coinbase.height };
        }
    }
    throw new Error(`seedPalindromeCoin: ${txid}:1 (sats ${JSON.stringify(output.sat_ranges)}, from the coinbase of block ${coinbase.height}) ` +
        'holds no palindrome of at most three distinct digits');
}
/** ord's own verdict on a sat: `GET /sat/<sat>`, which carries its rarity. */
async function getStockOrdSat(sat) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/sat/${sat}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`stock ord /sat/${sat} returned ${res.status}: ${await res.text()}`);
    }
    return (await res.json());
}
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
async function getStockOrdSatPlace(sat) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/sat/${sat}`, { headers: { Accept: 'application/json' } });
    if (!res.ok)
        throw new Error(`stock ord /sat/${sat} returned ${res.status}: ${await res.text()}`);
    const body = (await res.json());
    return {
        satpoint: typeof body.satpoint === 'string' ? body.satpoint : null,
        address: typeof body.address === 'string' ? body.address : null,
        rarity: body.rarity,
        number: body.number,
        block: body.block,
    };
}
/**
 * Wait until cat21-ord reports the cat `catKey` (its cat21-ord key) at
 * `expectedSatpoint`, the counterpart of `waitForOrdStockSatpoint` for cats.
 */
async function waitForCat21OrdSatpoint(catKey, expectedSatpoint) {
    const deadline = Date.now() + (0, e2e_timeout_1.e2eTimeoutMs)();
    let last = '<never read>';
    while (Date.now() < deadline) {
        const cat = await getOrdInscription(catKey);
        last = cat.satpoint ?? '';
        if (cat.satpoint === expectedSatpoint)
            return cat;
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`waitForCat21OrdSatpoint: ${catKey} still at ${last}, expected ${expectedSatpoint}`);
}
async function getStockOrdOutput(outpoint) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/output/${outpoint}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
        throw new Error(`stock ord /output/${outpoint} returned ${res.status}: ${await res.text()}`);
    }
    return res.json();
}
/** A fresh receive address of an ord-stock wallet (`ord wallet receive`). */
function ordStockWalletReceive(walletName) {
    const parsed = JSON.parse(ordStockWalletCli(walletName, 'receive'));
    const address = parsed.address ?? parsed.addresses?.[0];
    if (address === undefined)
        throw new Error(`unexpected ord wallet receive shape for ${walletName}`);
    return address;
}
/** `ord wallet outputs` in the ord-stock container. */
function ordStockWalletOutputs(walletName) {
    return JSON.parse(ordStockWalletCli(walletName, 'outputs'));
}
/** The most outpoints cat21-ord takes in one `POST /outputs`; it answers 400 to more. */
const ORD_BATCH_LIMIT = 1_000;
/**
 * Every outpoint's answer from one ord's `POST /outputs`, in request order,
 * asked in as many requests as the ord's batch limit needs. Throws on a status
 * other than 200.
 */
async function ordBatchOutputs(baseUrl, outpoints) {
    const answers = [];
    for (let i = 0; i < outpoints.length; i += ORD_BATCH_LIMIT) {
        const res = await fetch(`${baseUrl}/outputs`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(outpoints.slice(i, i + ORD_BATCH_LIMIT)),
        });
        if (!res.ok)
            throw new Error(`${baseUrl}/outputs returned ${res.status}: ${await res.text()}`);
        answers.push(...(await res.json()));
    }
    return answers;
}
/** True when ord reports anything on the output, or has not indexed it. */
function carriesAnything(o) {
    if (!o || o.indexed === false)
        return true;
    return (o.inscriptions?.length ?? 0) > 0 || (o.cats?.length ?? 0) > 0 || Object.keys(o.runes ?? {}).length > 0;
}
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
async function lockFundingWalletAssetCoins() {
    const tip = Number(rpc('getblockcount'));
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    const locked = new Set(rpcJson(RPC_WALLET_ARG, 'listlockunspent').map((u) => `${u.txid}:${u.vout}`));
    const outpoints = rpcListUnspent(1).map((u) => `${u.txid}:${u.vout}`).filter((o) => !locked.has(o));
    if (outpoints.length === 0)
        return;
    const [stock, cat21] = await Promise.all([ordBatchOutputs((0, exports.ordStockUrl)(), outpoints), ordBatchOutputs((0, exports.ordUrl)(), outpoints)]);
    const toLock = outpoints.filter((_, i) => carriesAnything(stock[i]) || carriesAnything(cat21[i]));
    if (toLock.length === 0)
        return;
    const transactions = toLock.map((o) => {
        const [txid, vout] = o.split(':');
        return { txid, vout: Number(vout) };
    });
    rpc(RPC_WALLET_ARG, '-named', 'lockunspent', 'unlock=false', `transactions=${JSON.stringify(transactions)}`, 'persistent=true');
}
/**
 * A fresh 1 BTC P2WPKH UTXO in the `ordpool-e2e` wallet whose first sat
 * carries nothing, for building SDK inscriptions that stock ord must index
 * as blessed. The coins carrying an asset are locked first
 * ({@link lockFundingWalletAssetCoins}), so the send spends plain money
 * only; the new coin is checked on stock ord and refused if it carries an
 * inscription. Sign the SDK commit with `walletprocesspsbt` on `ordpool-e2e`.
 */
async function fundUninscribed() {
    await lockFundingWalletAssetCoins();
    const fundingAddr = rpc(RPC_WALLET_ARG, 'getnewaddress', '', 'bech32');
    const fundingPubkey = new Uint8Array(Buffer.from(JSON.parse(rpc(RPC_WALLET_ARG, 'getaddressinfo', fundingAddr)).pubkey, 'hex'));
    rpc(RPC_WALLET_ARG, 'sendtoaddress', fundingAddr, '1.0');
    await mineIndexed();
    const utxo = await waitForUtxoAt(fundingAddr, 100_000_000);
    const onIt = await getStockOrdOutputInscriptions(`${utxo.txid}:${utxo.vout}`);
    if (onIt.length > 0) {
        throw new Error(`fundUninscribed: ${utxo.txid}:${utxo.vout} carries ${onIt.join(', ')} although every asset coin of the funding wallet was locked`);
    }
    return { fundingAddr, fundingPubkey, utxo: { txid: utxo.txid, vout: utxo.vout, value: utxo.value } };
}
/**
 * Fetch the raw body bytes of an inscription from stock ord's
 * `/content/<id>` endpoint. ord returns the bytes verbatim with the
 * envelope's content-type as the response Content-Type header — same
 * shape every recursive-inscription consumer sees.
 */
async function getStockOrdContent(id) {
    const res = await fetch(`${(0, exports.ordStockUrl)()}/content/${id}`);
    if (!res.ok) {
        throw new Error(`stock ord /content/${id} returned ${res.status}: ${await res.text()}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    return { bytes: buf, contentType: res.headers.get('content-type') };
}
/**
 * Poll stock ord until the inscription's satpoint becomes `expectedSatpoint`,
 * the `<txid>:<vout>:<offset>` it moved to. Stops at the global bound.
 */
async function waitForOrdStockSatpoint(id, expectedSatpoint) {
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let last = '<never read>';
    while (Date.now() < deadline) {
        const insc = await getStockOrdInscription(id);
        last = insc.satpoint ?? '';
        if (insc.satpoint === expectedSatpoint)
            return insc;
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`stock ord: ${id} still at ${last} after ${timeoutMs}ms, expected ${expectedSatpoint}`);
}
/**
 * Poll until stock ord serves the inscription. ord indexes inscriptions
 * one or two blocks after the reveal lands; this helper hides the
 * polling boilerplate.
 */
async function waitForOrdStockInscription(id) {
    (0, stack_ports_1.chainStack)(); // the retries below would hide that no stack is named
    const timeoutMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            return await getStockOrdInscription(id);
        }
        catch (e) {
            lastError = e;
        }
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`stock ord did not surface inscription ${id} within ${timeoutMs}ms; ` +
        `last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}
// ---------------------------------------------------------------------------
// Stock ord: the reference implementation for byte-parity.
//
// `ordCli` above execs into the cat21-ord container, which runs with
// `--index-cat21` and therefore indexes ONLY cats, never regular
// inscriptions. That is fine for building an envelope from nothing, and it is
// fatal the moment an inscription REFERENCES another: ord's `wallet
// inscribe` checks every `--gallery`, `--parent` and `--delegate` id against
// its server's index and refuses with "referenced inscriptions do not exist"
// when the server has never indexed them.
//
// So anything that references another inscription has to be built by the
// stock-ord container, which indexes everything. These mirror the cat21-ord
// helpers exactly, minus `--index-cat21`.
// ---------------------------------------------------------------------------
/** The `docker exec` argv for one stock-ord CLI invocation. */
function ordStockCliArgs(args) {
    return [
        'exec', (0, stack_ports_1.chainStack)().containers.ordStock,
        'ord',
        '--regtest',
        '--index-sats',
        '--index-addresses',
        `--bitcoin-rpc-url=${IN_CONTAINER_BITCOIND_RPC}`,
        '--bitcoin-rpc-username=ordpool',
        '--bitcoin-rpc-password=ordpool',
        '--data-dir=/data',
        ...args,
    ];
}
function ordStockCli(...args) {
    return (0, node_child_process_1.execFileSync)('docker', ordStockCliArgs(args), { encoding: 'utf8' }).trim();
}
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
async function ordStockCliAsync(...args) {
    const { stdout } = await execFileAsync('docker', ordStockCliArgs(args), {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
}
/** The wallet-subcommand argv shared by the sync and async forms. */
function ordStockWalletArgs(walletName, subcommandArgs) {
    return [
        'wallet',
        '--no-sync',
        '--name', walletName,
        '--server-url', IN_CONTAINER_ORD_URL,
        ...subcommandArgs,
    ];
}
/** `ord wallet …` on the stock-ord container, for a subcommand no dedicated helper covers. */
function ordStockWalletCli(walletName, ...subcommandArgs) {
    return ordStockCli(...ordStockWalletArgs(walletName, subcommandArgs));
}
/** Non-blocking `ord wallet …`, for commands that need blocks mined while they run. */
function ordStockWalletCliAsync(walletName, ...subcommandArgs) {
    return ordStockCliAsync(...ordStockWalletArgs(walletName, subcommandArgs));
}
/**
 * Create a stock-ord wallet and return its first receive address. The name is
 * unique to the run (`uniqueSeedWalletName` or `<base>-${Date.now().toString(36)}`):
 * "already exists" is another spec's wallet and an error, never reused.
 */
function ordStockCreateWallet(name) {
    ordStockWalletCli(name, 'create');
    const stdout = ordStockWalletCli(name, 'receive');
    const parsed = JSON.parse(stdout);
    if (parsed.address)
        return parsed.address;
    if (parsed.addresses && parsed.addresses.length > 0)
        return parsed.addresses[0];
    throw new Error(`unexpected ord wallet receive shape: ${stdout}`);
}
/**
 * Write `content` to `containerPath` inside the ord-stock container. The
 * bytes go over stdin, so any size works (an argv string is capped by the
 * OS's argument-length limit).
 */
function writeOrdStockFile(containerPath, content) {
    (0, node_child_process_1.execFileSync)('docker', ['exec', '-i', (0, stack_ports_1.chainStack)().containers.ordStock, 'sh', '-c', `cat > '${containerPath}'`], { input: content });
}
function ordStockWalletInscribe(walletName, containerFilePath, feeRateSatPerVb, extraArgs = []) {
    const stdout = ordStockWalletCli(walletName, 'inscribe', '--no-backup', '--fee-rate', String(feeRateSatPerVb), '--file', containerFilePath, ...extraArgs);
    const parsed = JSON.parse(stdout);
    return { commit: parsed.commit, reveal: parsed.reveal };
}
/**
 * `ord wallet batch --fee-rate <R> --batch <FILE>` in the ord-stock
 * container. `batchYaml` is the batchfile's text; file paths inside it are
 * container paths (write them with {@link writeOrdStockFile} first).
 */
function ordStockWalletBatch(walletName, batchYaml, feeRateSatPerVb) {
    const path = `/tmp/batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.yaml`;
    writeOrdStockFile(path, new TextEncoder().encode(batchYaml));
    const stdout = ordStockWalletCli(walletName, 'batch', '--no-backup', '--fee-rate', String(feeRateSatPerVb), '--batch', path);
    return JSON.parse(stdout);
}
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
async function fundOrdStockWallet(walletName, btc = '2.0') {
    const addr = ordStockCreateWallet(walletName);
    const wantSats = Math.round(Number(btc) * 1e8);
    await sendFromCleanFunderCoin({ [addr]: btc });
    const balance = JSON.parse(ordStockWalletCli(walletName, 'balance'));
    if ((balance.cardinal ?? 0) < wantSats) {
        throw new Error(`fundOrdStockWallet: sent ${btc} BTC to ${walletName}, but ord reports ${JSON.stringify(balance)}`);
    }
    return addr;
}
/**
 * Pay `outputs` (address -> BTC amount string) from ONE `ordpool-e2e` coin
 * that stock ord reports as carrying no inscription, then mine a block and
 * wait for esplora and both ords. The funder wallet also receives
 * inscriptions from other specs, and if Core's coin selection spent one of
 * those, the recipients would get an inscribed sat: an ord wallet then sees
 * its funding as ordinal and refuses it with "no cardinal utxos". Returns
 * the transaction id; output i pays the i-th entry of `outputs`.
 */
async function sendFromCleanFunderCoin(outputs) {
    const wantSats = Object.values(outputs).reduce((sum, btc) => sum + Math.round(Number(btc) * 1e8), 0);
    await waitForOrdStockSync(Number(rpc('getblockcount')));
    const unspent = JSON.parse(rpc(RPC_WALLET_ARG, 'listunspent', '1'));
    const candidates = unspent
        .filter(u => u.spendable && Math.round(u.amount * 1e8) > wantSats)
        .sort((a, b) => b.amount - a.amount);
    let input;
    for (const u of candidates) {
        if ((await getStockOrdOutputInscriptions(`${u.txid}:${u.vout}`)).length === 0) {
            input = { txid: u.txid, vout: u.vout };
            break;
        }
    }
    if (input === undefined) {
        throw new Error(`sendFromCleanFunderCoin: ordpool-e2e holds no confirmed inscription-free UTXO above ${wantSats} sats`);
    }
    // change_position after the payments keeps output i = the i-th payment.
    const sent = JSON.parse(rpc(RPC_WALLET_ARG, 'send', JSON.stringify(Object.entries(outputs).map(([address, btc]) => ({ [address]: btc }))), 'null', 'unset', 'null', JSON.stringify({ inputs: [input], add_inputs: false, change_position: Object.keys(outputs).length })));
    await mineIndexed();
    return sent.txid;
}
// ---------------------------------------------------------------------------
// Watch-only (xpub) test account
// ---------------------------------------------------------------------------
/**
 * Regtest address parameters. Spelled out here because this file compiles into
 * `dist-e2e` under `rootDir: e2e` and so cannot import the SDK's own
 * `toScureNetwork`; the spec asserts the two agree address for address.
 */
const REGTEST_SCURE_NETWORK = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
/** BIP-32 version bytes for testnet/regtest extended keys (tpub / tprv). */
const WATCH_ONLY_TESTNET_VERSIONS = { private: 0x04358394, public: 0x043587cf };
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
function makeWatchOnlyTestAccount(options = {}) {
    const seed = options.seed ?? new Uint8Array(32).fill(0x2a);
    const accountPath = options.accountPath ?? "m/86'/1'/7'";
    const account = bip32_1.HDKey.fromMasterSeed(seed, WATCH_ONLY_TESTNET_VERSIONS).derive(accountPath);
    const p2trAt = (index) => {
        const child = account.deriveChild(0).deriveChild(index);
        if (child.publicKey === null) {
            throw new Error(`makeWatchOnlyTestAccount: no public key at receive index ${index}`);
        }
        // x-only key: drop the compressed-form parity byte. This is the UNTWEAKED
        // internal key, which is what a taproot input must carry; the address
        // encodes the tweaked output key instead.
        return btc.p2tr(child.publicKey.slice(1, 33), undefined, REGTEST_SCURE_NETWORK, true);
    };
    const privateKeyAt = (index) => {
        const child = account.deriveChild(0).deriveChild(index);
        if (child.privateKey === null) {
            throw new Error(`makeWatchOnlyTestAccount: no private key at receive index ${index}`);
        }
        return child.privateKey;
    };
    return {
        accountExtendedPublicKey: account.publicExtendedKey,
        addressAt(index) {
            const address = p2trAt(index).address;
            if (address === undefined) {
                throw new Error(`makeWatchOnlyTestAccount: p2tr gave no address at index ${index}`);
            }
            return address;
        },
        p2trAt,
        signExportedPsbt(unsignedPsbtBase64, receiveIndexPerInput) {
            const tx = btc.Transaction.fromPSBT(base_1.base64.decode(unsignedPsbtBase64));
            for (let i = 0; i < tx.inputsLength; i++) {
                tx.signIdx(privateKeyAt(receiveIndexPerInput?.[i] ?? 0), i);
            }
            return base_1.base64.encode(tx.toPSBT());
        },
    };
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
async function seedListedCat(options) {
    return seedCat(options);
}
async function seedCat(options) {
    const valueSats = options.valueSats ?? 546;
    const fundingSats = Math.max(1_000_000, valueSats * 4);
    // Throwaway key that owns only the funding coin, so the cat's provenance is
    // a plain mint and nothing else in the suite can spend it out from under us.
    const seed = (0, node_crypto_1.randomBytes)(32);
    const key = bip32_1.HDKey.fromMasterSeed(seed, WATCH_ONLY_TESTNET_VERSIONS);
    if (key.privateKey === null || key.publicKey === null) {
        throw new Error('seedListedCat: no key material');
    }
    const payment = btc.p2wpkh(key.publicKey, REGTEST_SCURE_NETWORK);
    const fundingAddress = payment.address;
    if (fundingAddress === undefined)
        throw new Error('seedListedCat: no funding address');
    // Change first: an asset on the wallet coin's first sats stays in the
    // wallet's change, so the funding coin, and the cat minted on its first sat,
    // carries nothing else.
    const fundingTxid = sendFromWalletChangeFirst(fundingAddress, Number((fundingSats / 1e8).toFixed(8)));
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    const funding = await waitForUtxoOf(fundingAddress, fundingTxid, fundingSats);
    // lockTime 21 IS the mint: cat21-ord indexes any such output as a cat.
    // Sequence 0xfffffffe is the non-RBF value every third-party wallet gets,
    // so an accelerate UI can never replace a mint and drop the lockTime.
    const tx = new btc.Transaction({ lockTime: 21 });
    tx.addInput({
        txid: funding.txid,
        index: funding.vout,
        sequence: 0xfffffffe,
        witnessUtxo: { script: payment.script, amount: BigInt(funding.value) },
    });
    tx.addOutputAddress(options.ordinalsAddress, BigInt(valueSats), REGTEST_SCURE_NETWORK);
    const changeSats = funding.value - valueSats - 1_000;
    if (changeSats < 546)
        throw new Error(`seedListedCat: funding too small for ${valueSats} sats`);
    tx.addOutputAddress(fundingAddress, BigInt(changeSats), REGTEST_SCURE_NETWORK);
    tx.signIdx(key.privateKey, 0, [btc.SigHash.ALL]);
    tx.finalize();
    const txid = await postTx(tx.hex);
    await mineIndexed();
    await waitForTxConfirmed(txid);
    // cat21-ord is the authority that this is a cat AND that it sits at O.
    const inscriptionId = cat21OrdKeyOfMint(txid);
    const indexed = await waitForCatAtAddress(inscriptionId, options.ordinalsAddress);
    if (indexed.value !== valueSats) {
        throw new Error(`seedListedCat: ord reports ${indexed.value} sats, expected ${valueSats}`);
    }
    // The fixture is one cat on its own: cat21-ord must report this cat and no
    // other on the output.
    const catsOnOutput = await getCat21OrdOutputCats(`${txid}:0`);
    if (catsOnOutput.length !== 1 || catsOnOutput[0] !== inscriptionId) {
        throw new Error(`seedListedCat: ${txid}:0 carries cats [${catsOnOutput.join(', ')}], expected only ${inscriptionId}`);
    }
    const { satpoint, sat } = await firstSatOf('seedListedCat', `${txid}:0`, inscriptionId, await getOrdInscription(inscriptionId));
    return {
        txid,
        vout: 0,
        value: indexed.value,
        sellerOrdinalsAddress: options.ordinalsAddress,
        inscriptionId,
        catNumber: indexed.number,
        satpoint,
        sat,
    };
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
async function seedCatCoin(options) {
    const extras = options.extras ?? {};
    if (extras.catOffset !== undefined)
        return seedCatAtOffset(options.ordinalsAddress, options.valueSats ?? extras.catOffset + 546, extras);
    const at = extras.inscriptionAt;
    const valueSats = options.valueSats ?? (at === undefined ? 546 : at + 546);
    if (at !== undefined && (!Number.isInteger(at) || at < 546 || at >= valueSats)) {
        throw new Error(`seedCatCoin: inscriptionAt must be a whole number from 546 up to below valueSats ${valueSats}; got ${at}`);
    }
    const seed = (0, node_crypto_1.randomBytes)(32);
    const key = bip32_1.HDKey.fromMasterSeed(seed, WATCH_ONLY_TESTNET_VERSIONS);
    if (key.privateKey === null || key.publicKey === null)
        throw new Error('seedCatCoin: no key material');
    const payment = btc.p2wpkh(key.publicKey, REGTEST_SCURE_NETWORK);
    const owner = payment.address;
    if (owner === undefined)
        throw new Error('seedCatCoin: no funding address');
    const clean = async (sats) => {
        const txid = sendFromWalletChangeFirst(owner, Number((sats / 1e8).toFixed(8)));
        const tip = mineBlocks(1);
        await waitForEsploraSync(tip);
        const u = await waitForUtxoOf(owner, txid, sats);
        return { txid: u.txid, vout: u.vout, value: u.value };
    };
    const inputs = [];
    const expected = [];
    const leadSats = at ?? valueSats;
    const rareAt = extras.rareSatAt;
    if (rareAt !== undefined && (extras.inscriptionOnCatSat || at !== undefined)) {
        throw new Error('seedCatCoin: rareSatAt does not go together with an inscription');
    }
    let rare = null;
    if (rareAt !== undefined) {
        rare = await seedRareSatCoin({ address: owner, valueSats: leadSats, ...(rareAt > 0 ? { rareAt } : {}) });
        inputs.push(rare);
    }
    else if (extras.inscriptionOnCatSat) {
        const c = await seedInscribedCoin({ address: owner, valueSats: leadSats });
        inputs.push(c);
        expected.push({ id: c.inscriptionId, offset: 0 });
    }
    else {
        inputs.push(await clean(leadSats));
    }
    if (at !== undefined) {
        const c = await seedInscribedCoin({ address: owner, valueSats: 546 });
        inputs.push(c);
        expected.push({ id: c.inscriptionId, offset: at });
    }
    const FEE_COIN = 1_000_000;
    inputs.push(extras.rune ? await seedRuneCoin({ address: owner, valueSats: FEE_COIN }) : await clean(FEE_COIN));
    const tx = new btc.Transaction({ lockTime: 21 });
    for (const input of inputs) {
        tx.addInput({ txid: input.txid, index: input.vout, sequence: 0xfffffffe, witnessUtxo: { script: payment.script, amount: BigInt(input.value) } });
    }
    const total = inputs.reduce((n, i) => n + i.value, 0);
    tx.addOutputAddress(options.ordinalsAddress, BigInt(valueSats), REGTEST_SCURE_NETWORK);
    tx.addOutputAddress(owner, BigInt(total - valueSats - 3_000), REGTEST_SCURE_NETWORK);
    for (let i = 0; i < inputs.length; i++)
        tx.signIdx(key.privateKey, i, [btc.SigHash.ALL]);
    tx.finalize();
    const txid = await postTx(tx.hex);
    await mineIndexed();
    await waitForTxConfirmed(txid);
    const outpoint = `${txid}:0`;
    const catId = cat21OrdKeyOfMint(txid);
    const indexed = await waitForCatAtAddress(catId, options.ordinalsAddress);
    if (indexed.value !== valueSats)
        throw new Error(`seedCatCoin: cat21-ord reports ${indexed.value} sats on ${outpoint}, expected ${valueSats}`);
    const cats = await getCat21OrdOutputCats(outpoint);
    if (cats.length !== 1 || cats[0] !== catId)
        throw new Error(`seedCatCoin: ${outpoint} carries cats [${cats.join(', ')}], expected only ${catId}`);
    const cat = { id: catId, catNumber: indexed.number, ...await firstSatOf('seedCatCoin', outpoint, catId, await getOrdInscription(catId)) };
    const stock = await getStockOrdOutput(outpoint);
    const onOutput = [...(stock.inscriptions ?? [])].sort();
    if (JSON.stringify(onOutput) !== JSON.stringify(expected.map((e) => e.id).sort())) {
        throw new Error(`seedCatCoin: stock ord reports inscriptions [${onOutput.join(', ')}] on ${outpoint}, expected [${expected.map((e) => e.id).join(', ')}]`);
    }
    const inscriptions = [];
    for (const e of expected) {
        const answer = await getStockOrdInscription(e.id);
        const satpoint = typeof answer.satpoint === 'string' ? answer.satpoint : null;
        if (satpoint !== `${outpoint}:${e.offset}` || typeof answer.sat !== 'number') {
            throw new Error(`seedCatCoin: ${e.id} sits at ${String(satpoint)}, expected ${outpoint}:${e.offset}`);
        }
        inscriptions.push({ id: e.id, satpoint, sat: answer.sat });
    }
    const runeNames = Object.keys(stock.runes ?? {});
    if (runeNames.length !== (extras.rune ? 1 : 0)) {
        throw new Error(`seedCatCoin: stock ord reports runes [${runeNames.join(', ')}] on ${outpoint}, expected ${extras.rune ? 'one' : 'none'}`);
    }
    let rareSat = null;
    if (rare) {
        const { satpoint } = await getStockOrdSatPlace(rare.sat);
        if (satpoint !== `${outpoint}:${rareAt}`)
            throw new Error(`seedCatCoin: sat ${rare.sat} sits at ${String(satpoint)}, expected ${outpoint}:${rareAt}`);
        rareSat = { sat: rare.sat, rarity: rare.rarity, satpoint };
    }
    return { txid, vout: 0, value: valueSats, address: options.ordinalsAddress, cat, inscriptions, runeName: runeNames[0] ?? null, rareSat };
}
/** `seedRareSatCoin` with `rareAt`. */
async function seedRareSatAtOffset(options) {
    const valueSats = options.valueSats ?? 50_000;
    const offset = options.rareAt;
    if (!Number.isInteger(offset) || offset < 1 || offset >= valueSats) {
        throw new Error(`seedRareSatCoin: rareAt must be a whole number from 1 up to below valueSats ${valueSats}; got ${offset}`);
    }
    const address = options.address ?? rpc(RPC_WALLET_ARG, 'getnewaddress').trim();
    const mover = moveKey('seedRareSatCoin');
    const seeded = await seedRareSatCoin({ address: mover.address, valueSats: 546 });
    const txid = await mover.moveBehind({ txid: seeded.txid, vout: seeded.vout, value: seeded.value }, offset, address, valueSats);
    const place = await getStockOrdSatPlace(seeded.sat);
    if (place.satpoint !== `${txid}:0:${offset}`) {
        throw new Error(`seedRareSatCoin: sat ${seeded.sat} sits at ${String(place.satpoint)}, expected ${txid}:0:${offset}`);
    }
    return { txid, vout: 0, value: valueSats, sat: seeded.sat, rarity: seeded.rarity, address };
}
/**
 * A throwaway key for moving a seeded coin behind plain sats: seed the coin
 * to `address`, then `moveBehind` spends, in this order, an `offset`-sat
 * coin, the seeded coin and a fee coin into one `valueSats` output to
 * `destination`. ord's first-in-first-out assignment puts the seeded coin's
 * first sat at `offset`. nLockTime 0: 21 would mint a cat on the first sat.
 */
function moveKey(seed) {
    const key = bip32_1.HDKey.fromMasterSeed((0, node_crypto_1.randomBytes)(32), WATCH_ONLY_TESTNET_VERSIONS);
    if (key.privateKey === null || key.publicKey === null)
        throw new Error(`${seed}: no key material`);
    const privateKey = key.privateKey;
    const payment = btc.p2wpkh(key.publicKey, REGTEST_SCURE_NETWORK);
    const owner = payment.address;
    if (owner === undefined)
        throw new Error(`${seed}: no address for the move`);
    const clean = async (sats) => {
        const txid = sendFromWalletChangeFirst(owner, Number((sats / 1e8).toFixed(8)));
        const tip = mineBlocks(1);
        await waitForEsploraSync(tip);
        const u = await waitForUtxoOf(owner, txid, sats);
        return { txid: u.txid, vout: u.vout, value: u.value };
    };
    return {
        address: owner,
        async moveBehind(coin, offset, destination, valueSats) {
            // The fee coin also pays whatever the destination coin holds beyond the
            // filler and the moved coin, so the change stays at 997 000 sats or more
            // however large `valueSats` is.
            const FEE_COIN = 1_000_000 + Math.max(0, valueSats - offset - coin.value);
            const inputs = [await clean(offset), coin, await clean(FEE_COIN)];
            const tx = new btc.Transaction({ lockTime: 0 });
            for (const input of inputs) {
                tx.addInput({ txid: input.txid, index: input.vout, sequence: 0xfffffffe, witnessUtxo: { script: payment.script, amount: BigInt(input.value) } });
            }
            const total = inputs.reduce((n, i) => n + i.value, 0);
            tx.addOutputAddress(destination, BigInt(valueSats), REGTEST_SCURE_NETWORK);
            tx.addOutputAddress(owner, BigInt(total - valueSats - 3_000), REGTEST_SCURE_NETWORK);
            for (let i = 0; i < inputs.length; i++)
                tx.signIdx(privateKey, i, [btc.SigHash.ALL]);
            tx.finalize();
            const txid = await postTx(tx.hex);
            await mineIndexed();
            await waitForTxConfirmed(txid);
            return txid;
        },
    };
}
/**
 * `seedCatCoin` with `extras.catOffset`: mint the cat on a `valueSats -
 * catOffset` coin to a key this helper holds, then spend, in this order, a
 * `catOffset`-sat coin, the cat coin and a fee coin into one `valueSats`
 * output to `ordinalsAddress`. ord's first-in-first-out assignment puts the
 * cat at `catOffset`. The move has nLockTime 0: 21 would mint a second cat on
 * its first sat. Checked through cat21-ord at the exact satpoint.
 */
async function seedCatAtOffset(ordinalsAddress, valueSats, extras) {
    const offset = extras.catOffset;
    if (extras.rune || extras.inscriptionOnCatSat || extras.inscriptionAt !== undefined || extras.rareSatAt !== undefined) {
        throw new Error('seedCatCoin: catOffset is seeded alone, with no other extra');
    }
    if (!Number.isInteger(offset) || offset < 1 || valueSats - offset < 546) {
        throw new Error(`seedCatCoin: catOffset must be a whole number from 1 up to valueSats - 546 (${valueSats - 546}); got ${offset}`);
    }
    const mover = moveKey('seedCatCoin');
    const minted = await seedCatCoin({ ordinalsAddress: mover.address, valueSats: valueSats - offset });
    const txid = await mover.moveBehind({ txid: minted.txid, vout: minted.vout, value: minted.value }, offset, ordinalsAddress, valueSats);
    const outpoint = `${txid}:0`;
    const placed = await waitForCat21OrdSatpoint(minted.cat.id, `${outpoint}:${offset}`);
    const cats = await getCat21OrdOutputCats(outpoint);
    if (cats.length !== 1 || cats[0] !== minted.cat.id)
        throw new Error(`seedCatCoin: ${outpoint} carries cats [${cats.join(', ')}], expected only ${minted.cat.id}`);
    if (typeof placed.sat !== 'number')
        throw new Error(`seedCatCoin: cat21-ord gives no sat for ${minted.cat.id} at ${outpoint}:${offset}`);
    const stock = await getStockOrdOutput(outpoint);
    if ((stock.inscriptions ?? []).length !== 0 || Object.keys(stock.runes ?? {}).length !== 0) {
        throw new Error(`seedCatCoin: stock ord reports more than the cat on ${outpoint}: ${JSON.stringify({ inscriptions: stock.inscriptions, runes: stock.runes })}`);
    }
    return {
        txid, vout: 0, value: valueSats, address: ordinalsAddress,
        cat: { id: minted.cat.id, catNumber: minted.cat.catNumber, satpoint: `${outpoint}:${offset}`, sat: placed.sat },
        inscriptions: [], runeName: null, rareSat: null,
    };
}
/**
 * A coin whose content no index can know, deterministically: it is sent but
 * not mined, and ord indexes only blocks. esplora lists it (unconfirmed), so
 * a wallet sees it; stock ord answers it as not indexed. It stays that way
 * until the next block is mined, so a spec uses it before mining anything
 * else (the regtest specs run one at a time).
 */
async function seedUnindexedCoin(options) {
    const txid = rpc(RPC_WALLET_ARG, 'sendtoaddress', options.address, (options.valueSats / 1e8).toFixed(8)).trim();
    const utxo = await waitForUtxoMatching(options.address, (u) => u.txid === txid, `txid=${txid}`);
    if (utxo.value !== options.valueSats)
        throw new Error(`seedUnindexedCoin: ${txid}:${utxo.vout} holds ${utxo.value} sats, not ${options.valueSats}`);
    const res = await fetch(`${(0, exports.ordStockUrl)()}/output/${txid}:${utxo.vout}`, { headers: { Accept: 'application/json' } });
    const body = res.ok ? (await res.json()) : null;
    if (body !== null && body.indexed !== false) {
        throw new Error(`seedUnindexedCoin: stock ord already reports ${txid}:${utxo.vout} as indexed (${JSON.stringify(body)})`);
    }
    return { txid, vout: utxo.vout, value: utxo.value, address: options.address };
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
async function seedDirtyCoin(options) {
    const { asset, address, valueSats, walletName } = options;
    if (!Number.isInteger(valueSats) || valueSats < 546) {
        throw new Error(`seedDirtyCoin: valueSats must be a whole number of sats at or above the dust floor; got ${valueSats}`);
    }
    const seeded = await (async () => {
        switch (asset) {
            case 'inscription': {
                const c = await seedInscribedCoin({ address, valueSats, walletName });
                return { ...c, assetId: c.inscriptionId };
            }
            case 'cat': {
                // A real nLockTime=21 mint, so cat21-ord indexes it as a cat rather
                // than the coin merely looking like one.
                const c = await seedListedCat({ ordinalsAddress: address, valueSats });
                return { txid: c.txid, vout: c.vout, value: c.value, address: c.sellerOrdinalsAddress, assetId: c.inscriptionId, satpoint: c.satpoint, sat: c.sat };
            }
            case 'rune': {
                const c = await seedRuneCoin({ address, valueSats, walletName });
                return { ...c, assetId: c.runeName, satpoint: null, sat: null };
            }
            case 'rareSat': {
                // The notable sat sits at offset 0 of this coin, which is where a
                // rare-sat classifier reads it.
                const c = await seedRareSatCoin({ address, valueSats });
                return { ...c, assetId: String(c.sat), satpoint: `${c.txid}:${c.vout}:0` };
            }
        }
    })();
    // Postconditions, because every one of these failing silently turns a guard
    // spec green for the wrong reason.
    if (seeded.value !== valueSats) {
        throw new Error(`seedDirtyCoin(${asset}): got a ${seeded.value}-sat coin, not the ${valueSats} asked for`);
    }
    if (seeded.address !== address) {
        throw new Error(`seedDirtyCoin(${asset}): landed at ${seeded.address}, not the ${address} asked for`);
    }
    return {
        asset,
        outpoint: `${seeded.txid}:${seeded.vout}`,
        txid: seeded.txid,
        vout: seeded.vout,
        value: seeded.value,
        address: seeded.address,
        assetId: seeded.assetId,
        satpoint: seeded.satpoint,
        sat: seeded.sat,
    };
}
//# sourceMappingURL=regtest-helpers.js.map