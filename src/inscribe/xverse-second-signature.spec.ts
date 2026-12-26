/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator, inscribeBatchAndBroadcast, xverseSigner and its request spacing, the PSBTs and
 *         their signatures
 * Faked:  sats-connect (Xverse's answers: signed, refused, none), the broadcast transport, the content scan
 * Proves: a batch with a parent on Xverse sends the pair only once both signatures are there; a refused commit or
 *         reveal sends nothing and leaves the page with an error and no open signature; a reveal Xverse never
 *         answers sends nothing either, and the snapshot stays on signature 2 of 2, because no time limit runs
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import type { SignTransactionOptions } from 'sats-connect';

jest.mock('sats-connect', () => ({
  ...(jest.requireActual('sats-connect') as Record<string, unknown>),
  signTransaction: jest.fn(),
  request: jest.fn(),
}));
import { request, signTransaction } from 'sats-connect';

import { awaitsClick } from '../cat21-core/awaits-click.js';
import { nothingOnCoinPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { scanWithParents } from '../testing/parent-scan.js';
import { REQUEST_SPACING_MS } from '../wallet/signers/request-spacing.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { InscribeMintOrchestrator } from './inscribe-mint-orchestrator.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const PARENT_KEY = new Uint8Array(32).fill(0xef);
const PAYMENT_PUB = secp256k1.getPublicKey(PAYMENT_KEY, true);
const PAYMENT = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const PARENT_XONLY = schnorr.getPublicKey(PARENT_KEY);
const ORDINALS = btc.p2tr(PARENT_XONLY, undefined, btc.NETWORK, true);
const PARENT = { txid: 'ab'.repeat(32), vout: 0 };
const PARENT_ID = `${PARENT.txid}i0`;

type Answer = 'signs' | 'refuses' | 'never answers';
const signed = (psbt: string, key: Uint8Array): string => {
  const tx = btc.Transaction.fromPSBT(base64.decode(psbt), { allowUnknownInputs: true });
  tx.signIdx(key, 0);
  return base64.encode(tx.toPSBT());
};

let requests: { what: string; at: number }[];
function xverse(commit: Answer, reveal: Answer): void {
  (signTransaction as unknown as jest.Mock).mockReset().mockImplementation((async (o: SignTransactionOptions) => {
    requests.push({ what: 'commit', at: Date.now() });
    if (commit === 'signs') o.onFinish({ psbtBase64: signed(o.payload.psbtBase64, PAYMENT_KEY) } as never);
    if (commit === 'refuses') o.onCancel();
  }) as never);
  (request as unknown as jest.Mock).mockReset().mockImplementation((async (_method: string, params: { psbt: string }) => {
    requests.push({ what: 'reveal', at: Date.now() });
    if (reveal === 'never answers') return new Promise(() => {});
    if (reveal === 'refuses') return { status: 'error', error: { code: -32000, message: 'User rejected request' } };
    return { status: 'success', result: { psbt: signed(params.psbt, PARENT_KEY) } };
  }) as never);
}

async function readyBatch() {
  const transport = recordingInscribeTransport();
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    catUtxoContent: nothingOnCoinPort,
    getUtxos: async () => [{ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 }],
    scan: scanWithParents([{ id: PARENT_ID, utxo: PARENT }]),
    transport, network: Network.Mainnet,
  });
  await o.setWallet({ type: KnownOrdinalWalletType.xverse, ordinalsAddress: ORDINALS.address!, paymentAddress: PAYMENT, paymentPublicKey: hex.encode(PAYMENT_PUB) });
  o.setBatch({
    mode: 'separate-outputs',
    inscriptions: [{ source: { kind: 'file', body: new TextEncoder().encode('child'), contentType: 'text/plain' } }],
    parents: [{ id: PARENT_ID, utxo: { ...PARENT, value: 10_000, scriptPubKey: ORDINALS.script, tapInternalKey: PARENT_XONLY }, returnAddress: ORDINALS.address! }],
  });
  o.setFeeRate(10);
  await new Promise<void>((resolve) => {
    const unsub = o.subscribe((s) => { if (s.previewUpToDate && s.fundingRecommendation.status === 'auto') { queueMicrotask(() => unsub()); resolve(); } });
  });
  const page = () => { const s = o.getSnapshot(); return { state: s.state, signing: s.signing && `${s.signing.step} of ${s.signing.of}`, told: s.userMessage !== null }; };
  return { o, transport, page };
}

describe('a batch with a parent on Xverse, two signatures', () => {
  beforeEach(() => { requests = []; });

  it('both signed: the reveal is asked for one spacing after the commit, then the pair is sent together', async () => {
    xverse('signs', 'signs');
    const { o, transport, page } = await readyBatch();
    await o.mint();
    expect({ asked: requests.map((r) => r.what), sent: transport.submitted.length, page: page() })
      .toEqual({ asked: ['commit', 'reveal'], sent: 2, page: { state: 'success', signing: null, told: false } });
    expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(REQUEST_SPACING_MS - 5);
  });

  it.each<[string, Answer, Answer, string[]]>([
    ['the commit is refused: the reveal is never asked for', 'refuses', 'signs', ['commit']],
    ['the commit is signed, the reveal refused', 'signs', 'refuses', ['commit', 'reveal']],
  ])('%s, nothing is sent, the page has its error', async (_name, commit, reveal, asked) => {
    xverse(commit, reveal);
    const { o, transport, page } = await readyBatch();
    await expect(o.mint()).rejects.toBeInstanceOf(Error);
    expect({ asked: requests.map((r) => r.what), calls: transport.calls, page: page() })
      .toEqual({ asked, calls: [], page: { state: 'error', signing: null, told: true } });
  });

  it('the reveal is declined: the button stays, and the next click asks for both again and sends the pair', async () => {
    xverse('signs', 'refuses');
    const { o, transport } = await readyBatch();
    await expect(o.mint()).rejects.toBeInstanceOf(Error);
    expect([awaitsClick(o.getSnapshot()), transport.calls]).toEqual([true, []]);
    xverse('signs', 'signs');
    await o.mint();
    expect([o.getSnapshot().state, transport.submitted.length, requests.map((r) => r.what)])
      .toEqual(['success', 2, ['commit', 'reveal', 'commit', 'reveal']]);
  });

  it('the reveal is never answered: nothing is sent, and the page still says signature 2 of 2', async () => {
    xverse('signs', 'never answers');
    const { o, transport, page } = await readyBatch();
    let settled = false;
    void o.mint().finally(() => { settled = true; });
    // The reveal is asked for first, however long that takes; then time passes without an answer.
    while (!requests.some((r) => r.what === 'reveal')) await new Promise((resolve) => { setTimeout(resolve, 5); });
    await new Promise((resolve) => { setTimeout(resolve, 4 * REQUEST_SPACING_MS); });
    expect({ asked: requests.map((r) => r.what), calls: transport.calls, settled, page: page() })
      .toEqual({ asked: ['commit', 'reveal'], calls: [], settled: false, page: { state: 'minting', signing: '2 of 2', told: false } });
  });
});
