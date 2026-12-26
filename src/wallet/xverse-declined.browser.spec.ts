/**
 * @test-kind unit
 * Real:   sats-connect's legacy calls, xverseConnector, xverseSigner, both mint orchestrators, the signatures
 * Faked:  Xverse's provider on the page (its refusal is the bare word `cancel`), the coin, the content scan, the sending
 * Proves: a declined connect, mint and inscription commit each reach the caller as declined, nothing was sent or kept, and the
 *         next try goes through; Xverse is told each time not to send by itself; an error that only contains the word stays an error
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom } from 'rxjs';

import { describeTxFailure } from '../cat21-broadcast/tx-failure-message.js';
import { nothingOnCoinPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { xverseConnector } from './connectors/xverse.connector.js';
import { WalletRequestError } from './wallet-error.js';
import { KnownOrdinalWalletType } from './wallet.service.types.js';
import { captureXverseFailure } from './xverse-legacy-failure.js';
import { awaitsClick } from '../cat21-core/awaits-click.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const KEY = new Uint8Array(32).fill(0xab);
const PAYMENT_PUB = secp256k1.getPublicKey(KEY, true);
const PAYMENT = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_PUB = schnorr.getPublicKey(KEY);
const ORDINALS = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK).address!;
const WALLET = { type: KnownOrdinalWalletType.xverse, ordinalsAddress: ORDINALS, paymentAddress: PAYMENT, paymentPublicKey: hex.encode(PAYMENT_PUB) };
const COIN = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const DECLINED = { declined: true, walletMessage: null, code: -32000, message: 'User rejected the request, without a message from the wallet' };
const TOLD = 'The signature was declined in the wallet. Nothing was sent.';

const page = window as unknown as Record<string, unknown>;
/** The `broadcast` of every signature request as Xverse got it. Only `false` makes a refusal, or a window closed late, mean that nothing was sent. */
let askedToSend: unknown[] = [];
afterEach(() => { delete page['XverseProviders']; askedToSend = []; });

/** Xverse on the page: the first call is answered with `refusal`, every later one is granted. */
function xverse(refusal: unknown): void {
  let refused = false;
  const once = <T>(grant: (payload: Record<string, string>) => T) => async (token: string): Promise<T> => {
    const payload = token === '' ? {} : JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if ('psbtBase64' in payload) askedToSend.push(payload.broadcast);
    if (!refused) { refused = true; throw refusal; }
    return grant(payload);
  };
  page['XverseProviders'] = { BitcoinProvider: {
    connect: once(() => ({ addresses: [
      { address: ORDINALS, publicKey: hex.encode(ORDINALS_PUB), purpose: 'ordinals', addressType: 'p2tr', walletType: 'software' },
      { address: PAYMENT, publicKey: hex.encode(PAYMENT_PUB), purpose: 'payment', addressType: 'p2wpkh', walletType: 'software' },
    ] })),
    signTransaction: once(({ psbtBase64 }) => {
      const tx = btc.Transaction.fromPSBT(base64.decode(psbtBase64));
      tx.signIdx(KEY, 0);
      return { psbtBase64: base64.encode(tx.toPSBT()), txId: '' };
    }),
  } };
}

const refusalOf = (ask: Promise<unknown>) => ask.then(() => null, (e: unknown) => {
  expect(e).toBeInstanceOf(WalletRequestError);
  const { declined, walletMessage, code, message } = e as WalletRequestError;
  return { declined, walletMessage, code, message };
});

describe('declined in Xverse', () => {
  it('connect: declined, and the next try connects', async () => {
    xverse('cancel');
    expect(await refusalOf(firstValueFrom(xverseConnector.connect(Network.Mainnet)))).toEqual(DECLINED);
    expect(await firstValueFrom(xverseConnector.connect(Network.Mainnet))).toMatchObject({ paymentAddress: PAYMENT, ordinalsAddress: ORDINALS });
  });

  it('mint: declined, nothing sent and nothing kept, and the next try mints', async () => {
    xverse('cancel');
    const sent: string[] = [];
    const history = memoryWalletHistory();
    const o = new Cat21MintOrchestrator({
      openSends: openSendsWithoutNode(),
      catUtxoContent: nothingOnCoinPort, getUtxos: async () => [COIN], scan: { classify: async () => 'clean' },
      broadcast: async (txHex) => { sent.push(txHex); return txidOf(txHex); },
      txStatus: async () => 'missing', history, network: Network.Mainnet,
    });
    await o.setWallet(WALLET);
    o.setFeeRate(10);
    await new Promise<void>((resolve) => { o.subscribe((s) => { if (s.fundingRecommendation.status === 'auto') resolve(); }); });
    expect(await refusalOf(o.mint())).toEqual(DECLINED);
    expect([o.getSnapshot().state, awaitsClick(o.getSnapshot()), o.getSnapshot().userMessage, sent, history.entries]).toEqual(['error', true, TOLD, [], []]);
    await o.mint();
    expect([o.getSnapshot().state, sent.length, askedToSend]).toEqual(['success', 1, [false, false]]);
  });

  const declinedCommit = async (contentType: string, body: string) => {
    xverse('cancel');
    const transport = recordingInscribeTransport();
    const o = new InscribeMintOrchestrator({
      openSends: openSendsWithoutNode(),
      catUtxoContent: nothingOnCoinPort, getUtxos: async () => [COIN], scan: { classify: async () => 'clean' }, transport, network: Network.Mainnet,
    });
    await o.setWallet(WALLET);
    o.setContent({ source: { kind: 'file', body: new TextEncoder().encode(body), contentType } });
    o.setFeeRate(10);
    await new Promise<void>((resolve) => { o.subscribe((s) => { if (s.previewUpToDate && s.fundingRecommendation.status === 'auto') resolve(); }); });
    expect(await refusalOf(o.mint())).toEqual(DECLINED);
    expect([o.getSnapshot().state, awaitsClick(o.getSnapshot()), o.getSnapshot().userMessage, transport.calls]).toEqual(['error', true, TOLD, []]);
    await o.mint();
    expect([o.getSnapshot().state, transport.submitted.length, askedToSend]).toEqual(['success', 2, [false, false]]);
  };

  it('inscription commit: declined, nothing sent, and the next try inscribes', () => declinedCommit('text/plain', 'hello'));
  it('cube commit: declined, nothing sent, and the next try inscribes', () => declinedCommit('text/html;charset=utf-8', '<!doctype html><title>cube</title>'));
});

describe('what counts as declined on the legacy path', () => {
  async function told(answer: unknown) {
    xverse(answer);
    const capture = captureXverseFailure();
    const provider = await capture.getProvider() as { connect(token: string): Promise<unknown> };
    await provider.connect('').catch(() => undefined);
    return capture.failure() as WalletRequestError;
  }

  it.each<[string, unknown, string | null]>([
    ['the bare word', 'cancel', null],
    ['the number without words', { code: -32000 }, null],
    ['the number with words', { error: { code: -32000, message: 'Not now' } }, 'Not now'],
  ])('%s: declined', async (_name, answer, walletMessage) => {
    expect(await told(answer)).toMatchObject({ declined: true, walletMessage });
  });

  it.each<[string, unknown]>([
    ['a sentence with the word in it', 'could not cancel the previous request'],
    ['an Error that says only the word', new Error('cancel')],
    ['the word as an object\'s message', { code: -32603, message: 'cancel' }],
    ['another number', { code: -32603, message: 'Wallet is locked' }],
  ])('%s: an error, not declined', async (_name, answer) => {
    const failure = await told(answer);
    expect([failure.declined, describeTxFailure(failure.message).code]).toEqual([false, 'unknown']);
  });
});
