"use strict";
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
exports.createXverseAppWallet = createXverseAppWallet;
const secp256k1_1 = require("@noble/curves/secp256k1");
const base_1 = require("@scure/base");
const btc = __importStar(require("@scure/btc-signer"));
const network_1 = require("ordpool-sdk/network");
const testing_1 = require("ordpool-sdk/testing");
const NET = (0, network_1.toScureNetwork)(network_1.Network.Regtest);
/** sats-connect's name for regtest (`BitcoinNetworkType.Regtest`). */
const REGTEST = 'Regtest';
const USER_REJECTION = -32000;
/** The lowest version whose `getInfo` names the platform `mobile` (`@sats-connect/core` 0.10.0, `sanitizeRequest`). */
const FIRST_MOBILE_VERSION = '1.55.0';
const BINDING = '__xverseAppWallet';
const ACCOUNT_EVENT = '__xverseAppAccount';
function accountOf(paymentKey, ordinalsKey) {
    const payment = secp256k1_1.secp256k1.getPublicKey(paymentKey, true);
    const ordinals = secp256k1_1.schnorr.getPublicKey(ordinalsKey);
    return {
        paymentKey,
        ordinalsKey,
        addresses: [
            { address: btc.p2tr(ordinals, undefined, NET).address, publicKey: base_1.hex.encode(ordinals), purpose: 'ordinals', addressType: 'p2tr', walletType: 'software' },
            { address: btc.p2wpkh(payment, NET).address, publicKey: base_1.hex.encode(payment), purpose: 'payment', addressType: 'p2wpkh', walletType: 'software' },
        ],
    };
}
/** A legacy call carries its payload in an unsigned JSON web token. */
function payloadOf(token) {
    if (typeof token !== 'string')
        throw new Error('expected a token');
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
}
/** Signs the listed inputs and no other, and leaves them unfinalized. */
function signPsbt(account, psbtBase64, toSign) {
    const tx = btc.Transaction.fromPSBT(base_1.base64.decode(psbtBase64), { allowUnknownInputs: true, allowUnknownOutputs: true });
    if (toSign.flatMap((t) => t.signingIndexes).length === 0)
        throw new Error('no input to sign is named');
    for (const { address, signingIndexes, sigHash } of toSign) {
        const own = account.addresses.find((a) => a.address === address);
        if (!own)
            throw new Error(`${address} is not an address of this wallet on regtest`);
        const key = own.purpose === 'payment' ? account.paymentKey : account.ordinalsKey;
        const script = btc.OutScript.encode(btc.Address(NET).decode(address));
        for (const index of signingIndexes) {
            const input = tx.getInput(index);
            if (!input.witnessUtxo || base_1.hex.encode(input.witnessUtxo.script) !== base_1.hex.encode(script))
                throw new Error(`input ${index} does not belong to ${address}`);
            if (own.purpose === 'ordinals' && !input.tapInternalKey)
                throw new Error(`input ${index} is taproot and carries no tapInternalKey`);
            if (sigHash !== undefined && input.sighashType !== undefined && input.sighashType !== sigHash) {
                throw new Error(`input ${index} names sighash ${input.sighashType} and the request ${sigHash}`);
            }
            const asked = sigHash ?? input.sighashType;
            if (asked !== undefined)
                tx.updateInput(index, { sighashType: asked }, true);
            tx.signIdx(key, index, asked === undefined ? undefined : [asked]);
        }
    }
    return base_1.base64.encode(tx.toPSBT());
}
/** `connect` and `signTransaction` name the network they are for. */
function requireRegtest(payload) {
    const type = payload['network']?.type;
    if (type !== REGTEST)
        throw new Error(`the network is ${type}, and this wallet is on regtest only`);
}
function requireNoBroadcast(broadcast) {
    if (broadcast !== false)
        throw new Error('the page asks the wallet to send; our pages send themselves (broadcast: false)');
}
function createXverseAppWallet(options = {}) {
    const freshKey = () => secp256k1_1.secp256k1.utils.randomPrivateKey();
    let account = accountOf(options.paymentKey ?? freshKey(), options.ordinalsKey ?? freshKey());
    const requests = [];
    const declined = [];
    const contexts = [];
    const onUnsupported = options.onUnsupported ?? ((error) => { setImmediate(() => { throw error; }); });
    const declines = (prompt) => {
        const at = declined.indexOf(prompt);
        if (at >= 0)
            declined.splice(at, 1);
        return at >= 0;
    };
    const rpc = (body) => ({ resolve: { jsonrpc: '2.0', id: String(requests.length), ...body } });
    const refused = (message) => rpc({ error: { code: USER_REJECTION, message } });
    const legacy = {
        connect(payload) {
            requireRegtest(payload);
            if (declines('connect'))
                return { reject: 'cancel' };
            const purposes = payload['purposes'];
            const other = purposes.filter((p) => p !== 'payment' && p !== 'ordinals');
            if (other.length > 0)
                throw new Error(`no address for the purpose ${other.join(', ')}`);
            return { resolve: { addresses: account.addresses.filter((a) => purposes.includes(a.purpose)) } };
        },
        signTransaction(payload) {
            requireRegtest(payload);
            requireNoBroadcast(payload['broadcast']);
            const signed = signPsbt(account, payload['psbtBase64'], payload['inputsToSign']);
            return declines('transaction') ? { reject: 'cancel' } : { resolve: { psbtBase64: signed, txId: '' } };
        },
    };
    const modern = {
        getInfo: () => rpc({ result: { version: FIRST_MOBILE_VERSION, platform: 'mobile', methods: Object.keys(modern), supports: [] } }),
        signPsbt(params) {
            requireNoBroadcast(params['broadcast']);
            const inputs = Object.entries((params['signInputs'] ?? {}))
                .map(([address, signingIndexes]) => ({ address, signingIndexes }));
            const signed = signPsbt(account, params['psbt'], inputs);
            return declines('transaction') ? refused('User rejected request to sign Psbt') : rpc({ result: { psbt: signed, txid: '' } });
        },
        signMessage(params) {
            const { address, message, protocol } = params;
            if (protocol !== 'BIP322')
                throw new Error(`signMessage with the protocol ${protocol}`);
            if (address !== account.addresses[0].address)
                throw new Error(`${address} is not the ordinals address of this wallet on regtest`);
            if (declines('message'))
                return refused('User rejected the request.');
            return rpc({ result: {
                    address,
                    messageHash: base_1.hex.encode(secp256k1_1.schnorr.utils.taggedHash('BIP0322-signed-message', new TextEncoder().encode(message))),
                    signature: (0, testing_1.signTestBip322Message)({ privateKey: account.ordinalsKey, message, network: network_1.Network.Regtest }),
                    protocol,
                } });
        },
    };
    const wallet = {
        get ordinalsAddress() { return account.addresses[0].address; },
        get ordinalsPublicKey() { return account.addresses[0].publicKey; },
        get paymentAddress() { return account.addresses[1].address; },
        get paymentPublicKey() { return account.addresses[1].publicKey; },
        requests,
        decline(prompt) { declined.push(prompt); },
        answer(called, args) {
            const isRequest = called === 'request';
            const method = isRequest ? String(args[0]) : called;
            try {
                const handler = (isRequest ? modern : legacy)[method];
                if (!handler)
                    throw new Error('no mapping row covers this method');
                const params = isRequest ? (args[1] ?? {}) : payloadOf(args[0]);
                requests.push({ method, params });
                return handler(params);
            }
            catch (cause) {
                const error = new Error(`Xverse app replica, ${method}: ${cause.message}`, { cause });
                onUnsupported(error);
                return { reject: error.message };
            }
        },
        async install(context) {
            contexts.push(context);
            await context.exposeBinding(BINDING, (_source, method, args) => wallet.answer(method, args));
            await context.addInitScript(putProviderOnPage, { binding: BINDING, accountEvent: ACCOUNT_EVENT });
        },
        async changeAccount() {
            account = accountOf(freshKey(), freshKey());
            const event = { type: 'accountChange', addresses: account.addresses };
            await Promise.all(contexts.flatMap((c) => c.pages()).map((page) => page.evaluate(([name, detail]) => { window.dispatchEvent(new CustomEvent(name, { detail })); }, [ACCOUNT_EVENT, event])));
        },
    };
    return wallet;
}
/** Runs in the page before any script of its own. */
function putProviderOnPage({ binding, accountEvent }) {
    if (window !== window.top)
        return;
    const call = (method) => async (...args) => {
        const ask = window[binding];
        const outcome = await ask(method, args);
        if ('reject' in outcome)
            throw outcome.reject;
        return outcome.resolve;
    };
    const BitcoinProvider = {
        connect: call('connect'),
        signTransaction: call('signTransaction'),
        request: call('request'),
        addListener({ eventName, cb }) {
            const listener = (event) => {
                const { detail } = event;
                if (detail.type === eventName)
                    cb(detail);
            };
            window.addEventListener(accountEvent, listener);
            return () => { window.removeEventListener(accountEvent, listener); };
        },
    };
    Object.assign(window, { XverseProviders: { BitcoinProvider }, BitcoinProvider });
}
//# sourceMappingURL=xverse-app-wallet.js.map