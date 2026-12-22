/**
 * @test-kind unit
 * Real:   every registered signer with a wallet of its own, wallet-waiting, the request spacing, the main and /core barrels
 * Faked:  the injected wallet providers and sats-connect (they answer only when the test says so), the clock
 * Proves: a signature request unanswered for 60 s shows the notice, for every wallet and each way it is asked; the
 *         request stays open and a late answer is processed; the notice is gone before the transaction is sent
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NEVER, Observable } from 'rxjs';

import { Network } from '../network.js';

jest.mock('sats-connect', () => ({
  ...(jest.requireActual('sats-connect') as Record<string, unknown>),
  signTransaction: jest.fn(),
  request: jest.fn(),
}));
jest.mock('./psbt-extract', () => ({
  broadcastSignedPsbt: jest.fn((input: { broadcast: (hex: string) => unknown }) => input.broadcast('00')),
  extractWireTxFromPsbt: jest.fn(() => '00'),
}));
import { request, signTransaction } from 'sats-connect';

import * as core from '../core.js';
import * as main from '../index.js';
import { KnownOrdinalWallets } from './known-ordinal-wallets.js';
import { walletSigners } from './signers/index.js';
import { OpenSignature } from '../cat21-core/open-signature.js';
import { askWallet, noteWalletRequest, WALLET_WAITING_AFTER_MS, walletWaiting$, type WalletWaiting } from './wallet-waiting.js';
import { KnownOrdinalWalletType, WalletSigner } from './wallet.service.types.js';

const W = KnownOrdinalWalletType;
const PSBT = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);
const text = (label: string) => `Still waiting for ${label}. If no ${label} window is open, reload this page and start again.`;

let shown: (WalletWaiting | null)[] = [];
const now = () => shown[shown.length - 1];
let stop = () => {};
/** Every request that reached a wallet, with the function that answers it. */
let asked: ((answer: unknown) => void)[] = [];
const pending = () => new Promise<never>((resolve) => { asked.push(resolve as (answer: unknown) => void); });
/** Lets promise callbacks run; the clock is faked, so no timer is involved. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

beforeEach(() => {
  jest.useFakeTimers({ now: 1_700_000_000_000 });
  asked = [];
  const unisatLike = { signPsbt: pending, signMessage: pending };
  const leatherLike = { request: pending };
  Object.assign(window, {
    unisat: unisatLike, wizz: unisatLike, okxwallet: { bitcoin: unisatLike }, binancew3w: { bitcoin: unisatLike },
    LeatherProvider: leatherLike, Cat21Provider: { ...leatherLike, isCat21: true },
    phantom: { bitcoin: { signPSBT: pending } },
    alby: { enable: async () => undefined, webbtc: { signPsbt: pending } },
  });
  (request as unknown as jest.Mock).mockImplementation(pending as never);
  (signTransaction as unknown as jest.Mock).mockImplementation(((o: { onFinish: (r: unknown) => void }) => { asked.push(o.onFinish); }) as never);
  shown = [];
  const sub = walletWaiting$.subscribe((v) => shown.push(v));
  stop = () => sub.unsubscribe();
});
afterEach(() => { stop(); jest.useRealTimers(); });

const base = { psbtBytes: PSBT, network: Network.Mainnet, broadcast: () => NEVER as Observable<string> };
const single = (s: WalletSigner, broadcast: () => Observable<string> = base.broadcast) => s.signSingleFundingInput({ ...base, broadcast, paymentAddress: 'bc1qpayment' });
const multi = (s: WalletSigner) => s.signTransfer({ ...base, ordinalsAddress: 'bc1pordinals', paymentAddress: 'bc1qpayment', fundingInputCount: 1 });
const message = (s: WalletSigner) => s.signMessage({ address: 'bc1pordinals', message: 'hello', network: Network.Mainnet });

/** The answer each wallet gives to a signed single input, in its own shape. */
const ANSWER: Partial<Record<KnownOrdinalWalletType, unknown>> = {
  [W.xverse]: { psbtBase64: 'cHNidP8=' },
  [W.leather]: { result: { hex: '70736274ff' } }, [W.cat21wallet]: { result: { hex: '70736274ff' } },
  [W.unisat]: '70736274ff', [W.wizz]: '70736274ff', [W.okx]: '70736274ff', [W.binance]: '70736274ff',
  [W.phantom]: PSBT, [W.alby]: { signed: '00' },
};
/** Every wallet that opens its own window. The watch-only signer asks through the page's own dialog. */
const wallets = walletSigners.filter((s) => s.providerId !== W.xpub);
const byName = (list: readonly WalletSigner[]) => list.map((s) => [KnownOrdinalWallets[s.providerId].label, s] as const);

describe('a signature the wallet does not answer', () => {
  it.each(byName(wallets))('%s: nothing before 60 s, then the notice; a late answer is processed and the notice is gone before anything is sent', async (label, signer) => {
    const atSend: (WalletWaiting | null)[] = [];
    single(signer, () => { atSend.push(now()); return NEVER; }).subscribe();
    await settle();
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS - 1);
    expect({ asked: asked.length, notice: now() }).toEqual({ asked: 1, notice: null });
    jest.advanceTimersByTime(1);
    expect(now()).toEqual({ walletType: signer.providerId, text: `${text(label)} Nothing has been sent.` });
    asked[0](ANSWER[signer.providerId]);
    await settle();
    expect({ atSend, asked: asked.length }).toEqual({ atSend: [null], asked: 1 });
  });

  it.each(byName(wallets.filter((s) => s.providerId !== W.alby)))('%s: also for a transaction with several inputs', async (label, signer) => {
    multi(signer).subscribe();
    jest.advanceTimersByTime(500);
    await settle();
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS);
    expect(now()?.text).toBe(`${text(label)} Nothing has been sent.`);
  });

  it.each(byName(wallets.filter((s) => [W.xverse, W.leather, W.cat21wallet, W.unisat, W.okx].includes(s.providerId))))('%s: a message signature makes no claim about what was sent', async (label, signer) => {
    message(signer).subscribe();
    jest.advanceTimersByTime(500);
    await settle();
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS);
    expect(now()?.text).toBe(text(label));
  });
});

describe('askWallet and noteWalletRequest', () => {
  it('a refusal reaches the caller unchanged and takes the notice away', async () => {
    let refuse = (_: Error) => {};
    const answer = askWallet(W.unisat, 'transaction', () => new Promise<never>((_, reject) => { refuse = reject; }));
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS);
    expect(now()?.walletType).toBe(W.unisat);
    const refused = new Error('User rejected the request.');
    refuse(refused);
    await expect(answer).rejects.toBe(refused);
    expect(now()).toBeNull();
  });

  it('a request that never went out throws at once and leaves no notice behind', () => {
    const missing = new TypeError('no provider');
    expect(() => askWallet(W.unisat, 'transaction', () => { throw missing; })).toThrow(missing);
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS);
    expect(now()).toBeNull();
  });

  it('only the latest request speaks: an older one neither shows a notice nor clears the newer one\'s', () => {
    const older = noteWalletRequest(W.unisat, 'transaction');
    jest.advanceTimersByTime(30_000);
    const newer = noteWalletRequest(W.leather, 'transaction');
    jest.advanceTimersByTime(30_000);
    expect(now()).toBeNull();
    jest.advanceTimersByTime(30_000);
    older();
    expect(now()?.walletType).toBe(W.leather);
    newer();
    expect(now()).toBeNull();
  });

  it('is exported at the main entry and /core', () => {
    expect([main.walletWaiting$, core.walletWaiting$]).toEqual([walletWaiting$, walletWaiting$]);
  });
});

describe('a request given up after the wallet was disconnected', () => {
  it('takes the notice away, also when the wallet never answers', async () => {
    const wallet = { type: W.xverse, ordinalsAddress: 'bc1pmine', paymentAddress: '3mine' };
    let connected: typeof wallet | null = wallet;
    const signature = new OpenSignature(() => connected);
    const run = signature.run(wallet, () => askWallet(W.xverse, 'transaction', pending)).catch((err: Error) => err.name);
    jest.advanceTimersByTime(WALLET_WAITING_AFTER_MS);
    expect(now()?.text).toBe(`${text('Xverse')} Nothing has been sent.`);
    connected = null;
    expect(signature.abandon()).toBe(true);
    expect(now()).toBeNull();
    expect(await run).toBe('WalletLeftError');
  });
});
