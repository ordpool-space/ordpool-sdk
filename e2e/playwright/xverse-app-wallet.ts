import type { BrowserContext } from '@playwright/test';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { Network, toScureNetwork } from 'ordpool-sdk/network';
import { signTestBip322Message } from 'ordpool-sdk/testing';

/**
 * A replica of the provider Xverse puts on a page, for the part no test
 * browser can run: the in-app browser of Xverse's phone app. It signs for real
 * with regtest keys, on regtest only.
 *
 * What it answers follows the rows PHONE-01 to PHONE-06 of
 * `docs/wallet-providers-mapping.md`; `XVERSE_ANSWERS` (`xverse-answers.ts`)
 * holds the same answers for the replica and for the real extension. A request
 * no row covers ends the test instead of getting an invented answer.
 *
 * What it cannot show: whether the real app accepts the link, and whether the
 * app's own browser answers like the extension.
 */

/** What a person can be asked in a wallet window. */
export type XverseAppPrompt = 'connect' | 'transaction' | 'message';

/** One call the page made, as it arrived; a legacy call's token is shown decoded. */
export interface XverseAppRequest {
  method: string;
  params: unknown;
}

export interface XverseAppWalletOptions {
  /** 32 bytes; default: a fresh key. Test keys only. */
  paymentKey?: Uint8Array;
  /** 32 bytes; default: a fresh key. Test keys only. */
  ordinalsKey?: Uint8Array;
  /** Told of a request no mapping row covers. Default: thrown outside the page's call, which fails the running Playwright test. */
  onUnsupported?: (error: Error) => void;
}

export interface XverseAppAddress {
  address: string;
  publicKey: string;
  purpose: 'payment' | 'ordinals';
  addressType: 'p2wpkh' | 'p2tr';
  walletType: 'software';
}

/** How a provider call ends: legacy calls reject with a bare string, `request` always resolves. */
export type XverseAppOutcome = { resolve: unknown } | { reject: unknown };

export interface XverseAppWallet {
  /** The current account; they change with `changeAccount()`. */
  readonly paymentAddress: string;
  readonly paymentPublicKey: string;
  readonly ordinalsAddress: string;
  /** x-only, 32 bytes. */
  readonly ordinalsPublicKey: string;
  readonly requests: readonly XverseAppRequest[];
  /** The person declines the next prompt of this kind; every other prompt is approved. */
  decline(prompt: XverseAppPrompt): void;
  /** Moves to a new account with fresh keys and tells every open page (`accountChange`). */
  changeAccount(): Promise<void>;
  /** Puts the provider on every page of `context`. Call it before the first `goto`. */
  install(context: BrowserContext): Promise<void>;
  /** One provider call, without a browser. */
  answer(method: string, args: readonly unknown[]): XverseAppOutcome;
}

const NET = toScureNetwork(Network.Regtest);
/** sats-connect's name for regtest (`BitcoinNetworkType.Regtest`). */
const REGTEST = 'Regtest';
const USER_REJECTION = -32000;
/** The lowest version whose `getInfo` names the platform `mobile` (`@sats-connect/core` 0.10.0, `sanitizeRequest`). */
const FIRST_MOBILE_VERSION = '1.55.0';
const BINDING = '__xverseAppWallet';
const ACCOUNT_EVENT = '__xverseAppAccount';

interface Account { paymentKey: Uint8Array; ordinalsKey: Uint8Array; addresses: [XverseAppAddress, XverseAppAddress] }

function accountOf(paymentKey: Uint8Array, ordinalsKey: Uint8Array): Account {
  const payment = secp256k1.getPublicKey(paymentKey, true);
  const ordinals = schnorr.getPublicKey(ordinalsKey);
  return {
    paymentKey,
    ordinalsKey,
    addresses: [
      { address: btc.p2tr(ordinals, undefined, NET).address!, publicKey: hex.encode(ordinals), purpose: 'ordinals', addressType: 'p2tr', walletType: 'software' },
      { address: btc.p2wpkh(payment, NET).address!, publicKey: hex.encode(payment), purpose: 'payment', addressType: 'p2wpkh', walletType: 'software' },
    ],
  };
}

/** A legacy call carries its payload in an unsigned JSON web token. */
function payloadOf(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') throw new Error('expected a token');
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
}

interface InputToSign { address: string; signingIndexes: number[]; sigHash?: number }

/** Signs the listed inputs and no other, and leaves them unfinalized. */
function signPsbt(account: Account, psbtBase64: string, toSign: readonly InputToSign[]): string {
  const tx = btc.Transaction.fromPSBT(base64.decode(psbtBase64), { allowUnknownInputs: true, allowUnknownOutputs: true });
  if (toSign.flatMap((t) => t.signingIndexes).length === 0) throw new Error('no input to sign is named');
  for (const { address, signingIndexes, sigHash } of toSign) {
    const own = account.addresses.find((a) => a.address === address);
    if (!own) throw new Error(`${address} is not an address of this wallet on regtest`);
    const key = own.purpose === 'payment' ? account.paymentKey : account.ordinalsKey;
    const script = btc.OutScript.encode(btc.Address(NET).decode(address));
    for (const index of signingIndexes) {
      const input = tx.getInput(index);
      if (!input.witnessUtxo || hex.encode(input.witnessUtxo.script) !== hex.encode(script)) throw new Error(`input ${index} does not belong to ${address}`);
      if (own.purpose === 'ordinals' && !input.tapInternalKey) throw new Error(`input ${index} is taproot and carries no tapInternalKey`);
      if (sigHash !== undefined && input.sighashType !== undefined && input.sighashType !== sigHash) {
        throw new Error(`input ${index} names sighash ${input.sighashType} and the request ${sigHash}`);
      }
      const asked = sigHash ?? input.sighashType;
      if (asked !== undefined) tx.updateInput(index, { sighashType: asked }, true);
      tx.signIdx(key, index, asked === undefined ? undefined : [asked]);
    }
  }
  return base64.encode(tx.toPSBT());
}

/** `connect` and `signTransaction` name the network they are for. */
function requireRegtest(payload: Record<string, unknown>): void {
  const type = (payload['network'] as { type?: string } | undefined)?.type;
  if (type !== REGTEST) throw new Error(`the network is ${type}, and this wallet is on regtest only`);
}

function requireNoBroadcast(broadcast: unknown): void {
  if (broadcast !== false) throw new Error('the page asks the wallet to send; our pages send themselves (broadcast: false)');
}

export function createXverseAppWallet(options: XverseAppWalletOptions = {}): XverseAppWallet {
  const freshKey = () => secp256k1.utils.randomPrivateKey();
  let account = accountOf(options.paymentKey ?? freshKey(), options.ordinalsKey ?? freshKey());
  const requests: XverseAppRequest[] = [];
  const declined: XverseAppPrompt[] = [];
  const contexts: BrowserContext[] = [];
  const onUnsupported = options.onUnsupported ?? ((error: Error) => { setImmediate(() => { throw error; }); });

  const declines = (prompt: XverseAppPrompt): boolean => {
    const at = declined.indexOf(prompt);
    if (at >= 0) declined.splice(at, 1);
    return at >= 0;
  };
  const rpc = (body: object): XverseAppOutcome => ({ resolve: { jsonrpc: '2.0', id: String(requests.length), ...body } });
  const refused = (message: string) => rpc({ error: { code: USER_REJECTION, message } });

  const legacy: Record<string, (payload: Record<string, unknown>) => XverseAppOutcome> = {
    connect(payload) {
      requireRegtest(payload);
      if (declines('connect')) return { reject: 'cancel' };
      const purposes = payload['purposes'] as string[];
      const other = purposes.filter((p) => p !== 'payment' && p !== 'ordinals');
      if (other.length > 0) throw new Error(`no address for the purpose ${other.join(', ')}`);
      return { resolve: { addresses: account.addresses.filter((a) => purposes.includes(a.purpose)) } };
    },
    signTransaction(payload) {
      requireRegtest(payload);
      requireNoBroadcast(payload['broadcast']);
      const signed = signPsbt(account, payload['psbtBase64'] as string, payload['inputsToSign'] as InputToSign[]);
      return declines('transaction') ? { reject: 'cancel' } : { resolve: { psbtBase64: signed, txId: '' } };
    },
  };
  const modern: Record<string, (params: Record<string, unknown>) => XverseAppOutcome> = {
    getInfo: () => rpc({ result: { version: FIRST_MOBILE_VERSION, platform: 'mobile', methods: Object.keys(modern), supports: [] } }),
    signPsbt(params) {
      requireNoBroadcast(params['broadcast']);
      const inputs = Object.entries((params['signInputs'] ?? {}) as Record<string, number[]>)
        .map(([address, signingIndexes]) => ({ address, signingIndexes }));
      const signed = signPsbt(account, params['psbt'] as string, inputs);
      return declines('transaction') ? refused('User rejected request to sign Psbt') : rpc({ result: { psbt: signed, txid: '' } });
    },
    signMessage(params) {
      const { address, message, protocol } = params as Record<string, string>;
      if (protocol !== 'BIP322') throw new Error(`signMessage with the protocol ${protocol}`);
      if (address !== account.addresses[0].address) throw new Error(`${address} is not the ordinals address of this wallet on regtest`);
      if (declines('message')) return refused('User rejected the request.');
      return rpc({ result: {
        address,
        messageHash: hex.encode(schnorr.utils.taggedHash('BIP0322-signed-message', new TextEncoder().encode(message))),
        signature: signTestBip322Message({ privateKey: account.ordinalsKey, message, network: Network.Regtest }),
        protocol,
      } });
    },
  };

  const wallet: XverseAppWallet = {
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
        if (!handler) throw new Error('no mapping row covers this method');
        const params = isRequest ? (args[1] ?? {}) as Record<string, unknown> : payloadOf(args[0]);
        requests.push({ method, params });
        return handler(params);
      } catch (cause) {
        const error = new Error(`Xverse app replica, ${method}: ${(cause as Error).message}`, { cause });
        onUnsupported(error);
        return { reject: error.message };
      }
    },
    async install(context) {
      contexts.push(context);
      await context.exposeBinding(BINDING, (_source, method: string, args: unknown[]) => wallet.answer(method, args));
      await context.addInitScript(putProviderOnPage, { binding: BINDING, accountEvent: ACCOUNT_EVENT });
    },
    async changeAccount() {
      account = accountOf(freshKey(), freshKey());
      const event = { type: 'accountChange', addresses: account.addresses };
      await Promise.all(contexts.flatMap((c) => c.pages()).map((page) => page.evaluate(
        ([name, detail]) => { window.dispatchEvent(new CustomEvent(name, { detail })); },
        [ACCOUNT_EVENT, event] as const,
      )));
    },
  };
  return wallet;
}

/** Runs in the page before any script of its own. */
function putProviderOnPage({ binding, accountEvent }: { binding: string; accountEvent: string }): void {
  if (window !== window.top) return;
  type Outcome = { resolve?: unknown; reject?: unknown };
  const call = (method: string) => async (...args: unknown[]) => {
    const ask = (window as unknown as Record<string, (method: string, args: unknown[]) => Promise<Outcome>>)[binding];
    const outcome = await ask(method, args);
    if ('reject' in outcome) throw outcome.reject;
    return outcome.resolve;
  };
  const BitcoinProvider = {
    connect: call('connect'),
    signTransaction: call('signTransaction'),
    request: call('request'),
    addListener({ eventName, cb }: { eventName: string; cb: (event: unknown) => void }) {
      const listener = (event: Event) => {
        const { detail } = event as CustomEvent<{ type: string }>;
        if (detail.type === eventName) cb(detail);
      };
      window.addEventListener(accountEvent, listener);
      return () => { window.removeEventListener(accountEvent, listener); };
    },
  };
  Object.assign(window, { XverseProviders: { BitcoinProvider }, BitcoinProvider });
}
