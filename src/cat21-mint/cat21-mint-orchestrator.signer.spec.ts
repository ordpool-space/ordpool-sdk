import { pageQueue } from '../inscribe/inscribe-history.js';
import { historyTx } from '../history/history-tx.fixtures.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { map, of, throwError } from 'rxjs';

// Restores the sign+broadcast coverage the deleted spec had (which
// mocked Cat21Service): here we mock the signer registry so mint() reaches a
// controllable signer. Pins the orchestrator's minting->success/error state
// machine + the broadcast-callback wiring — NOT the real wallet (that's the
// wallet-matrix e2e). See feedback_unit_tests_pin_adapter_not_wallet.
const mockSignSingleFundingInput = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signSingleFundingInput: mockSignSingleFundingInput }),
}));

import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { getDummyKeypair } from '../cat21-fee/dummy-keypair.js';
import { TxnOutput } from './cat21.service.types.js';
import {
  Cat21MintOrchestrator,
  MintOrchestratorDeps,
  MintSnapshot,
  MintWalletContext,
} from './cat21-mint-orchestrator.js';
import { unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;

const wallet: MintWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};

const coin = (value: number): TxnOutput => ({ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value });

const deps = (over: Partial<MintOrchestratorDeps> = {}): MintOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: unreadCatUtxoPort,
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  broadcast: async (txHex) => txidOf(txHex),
  txStatus: async () => 'missing',
  history: memoryWalletHistory(),
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21MintOrchestrator, pred: (s: MintSnapshot) => boolean): Promise<MintSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: Cat21MintOrchestrator, type = wallet.type): Promise<void> {
  await o.setWallet({ ...wallet, type });
  o.setFeeRate(10);
  await waitFor(o, (s) => s.fundingRecommendation.status === 'auto');
}

describe('Cat21MintOrchestrator — sign + broadcast (signer mocked)', () => {
  beforeEach(() => mockSignSingleFundingInput.mockReset());

  it('mint() success: minting -> success, stores txId, wires the broadcast callback', async () => {
    // The mock exercises the broadcast callback the orchestrator injects, so
    // the whole chain (orchestrator -> signer -> deps.broadcast) is covered.
    mockSignSingleFundingInput.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast(historyTx(1).hex).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.state));
    const { txId } = await o.mint();
    expect(txId).toBe(historyTx(1).txid);
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successTxId).toBe(historyTx(1).txid);
    expect(seen).toContain('minting');
    expect(mockSignSingleFundingInput).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sent', null, 'pending', KnownOrdinalWalletType.cat21wallet],
    ['refused by the node', 'min relay fee not met', 'not-sent', KnownOrdinalWalletType.cat21wallet],
    ['refused, but the wallet outside the browser may have sent it', 'min relay fee not met', 'pending', KnownOrdinalWalletType.xpub],
    ['sent with an unknown outcome', 'Failed to fetch', 'pending', KnownOrdinalWalletType.cat21wallet],
  ])('the signed mint is in the history before it is sent, with its own addresses: %s', async (_, reason, status, type) => {
    const signed = historyTx(1);
    mockSignSingleFundingInput.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast(signed.hex).pipe(map((txid: string) => ({ txId: txid }))));
    const history = memoryWalletHistory();
    const atSend: unknown[] = [];
    const o = new Cat21MintOrchestrator(deps({
      history,
      broadcast: async () => { atSend.push(history.entries[0].status); if (reason) throw new Error(reason); return signed.txid; },
    }));
    await ready(o, type);
    await o.mint().catch(() => undefined);
    expect({ atSend, entries: history.entries, historyError: o.getSnapshot().historyError }).toEqual({
      atSend: ['pending'], historyError: null,
      entries: [{ v: 2, kind: 'cat-mint', createdAt: expect.any(Number), recipients: [ORDINALS_ADDR], payer: PAYMENT_ADDR, tx: signed, status }],
    });
  });

  it.each<[string, () => Promise<string>, string]>([
    ['sent', async () => historyTx(1).txid, 'success'],
    ['sent with an unknown outcome', async () => { throw new Error('Failed to fetch'); }, 'error'],
    ['refused by the node', async () => { throw new Error('min relay fee not met'); }, 'error'],
  ])('a history without room does not stop the mint; the snapshot says why it is not listed: %s', async (_, broadcast, state) => {
    const signed = historyTx(1);
    mockSignSingleFundingInput.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast(signed.hex).pipe(map((txid: string) => ({ txId: txid }))));
    const full = { load: () => null, save: () => { throw new Error('quota'); }, exclusive: pageQueue() };
    const o = new Cat21MintOrchestrator(deps({ history: { storage: full, earlier: full }, broadcast }));
    await ready(o);
    await o.mint().catch(() => undefined);
    expect([o.getSnapshot().state, o.getSnapshot().historyError]).toEqual([state, 'quota']);
    o.reset();
    expect(o.getSnapshot().historyError).toBeNull();
  });

  it('a second mint the person declines does not carry the history error of the first', async () => {
    const signed = historyTx(1);
    mockSignSingleFundingInput.mockImplementationOnce((input: { broadcast: (h: string) => any }) =>
      input.broadcast(signed.hex).pipe(map((txid: string) => ({ txId: txid }))));
    const full = { load: () => null, save: () => { throw new Error('quota'); }, exclusive: pageQueue() };
    const o = new Cat21MintOrchestrator(deps({ history: { storage: full, earlier: full }, broadcast: async () => signed.txid }));
    await ready(o);
    await o.mint();
    const first = o.getSnapshot().historyError;
    mockSignSingleFundingInput.mockReturnValue(throwError(() => new Error('user rejected')));
    await o.mint().catch(() => undefined);
    expect([first, o.getSnapshot().state, o.getSnapshot().historyError]).toEqual(['quota', 'error', null]);
  });

  it('mint() failure: the signer/broadcast rejects -> state error with the message', async () => {
    mockSignSingleFundingInput.mockReturnValue(throwError(() => new Error('user rejected')));
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toThrow('user rejected');
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().errorMessage).toBe('user rejected');
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('mint() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignSingleFundingInput.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // The fee rate is read at click time; the pick and the requirement come from
  // the last finished recompute. A click after a rate rise, while the new
  // recompute is still running (its scan held here), is refused as a stale
  // preview before anything is signed, with the coin priced for the old rate
  // never spent.
  it('mint() right after a fee-rate rise, before the recompute lands: preview-stale, nothing signed', async () => {
    let release: () => void = () => {};
    let hold = false;
    const o = new Cat21MintOrchestrator(deps({
      getUtxos: async () => [coin(5_000)],
      scan: {
        classify: async () => {
          if (hold) await new Promise<void>((r) => { release = r; });
          return 'clean';
        },
      },
    }));
    await ready(o);
    hold = true;
    o.setFeeRate(100);
    const outcome = await o.mint().then(() => 'minted', (e: Error) => e.name);
    const s = o.getSnapshot();
    expect({ outcome, failureCode: s.failureCode, previewUpToDate: s.previewUpToDate, signerCalls: mockSignSingleFundingInput.mock.calls.length }).toEqual({
      outcome: 'FundingPreviewStaleError',
      failureCode: 'preview-stale',
      previewUpToDate: false,
      signerCalls: 0,
    });
    release();
  });

  // A setter called right before mint() in the same tick (code, not a person)
  // gets a refusal that says so; a click a tick later, with the recompute
  // still running, gets the plain refusal.
  it('the stale refusal names a setter called in the same tick, and only then', async () => {
    let release: () => void = () => {};
    let hold = false;
    const o = new Cat21MintOrchestrator(deps({
      scan: { classify: async () => { if (hold) await new Promise<void>((r) => { release = r; }); return 'clean'; } },
    }));
    await ready(o);
    hold = true;
    const message = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message);
    o.setFeeRate(20);
    const sameTick = await message(o.mint());
    const later = await message(o.mint());
    expect({ sameTickNamesIt: sameTick.includes('same tick'), laterNamesIt: later.includes('same tick'), laterStale: later.startsWith('The funding preview is still being updated') })
      .toEqual({ sameTickNamesIt: true, laterNamesIt: false, laterStale: true });
    release();
  });

  // What is signed is what the picker showed: the PSBT's fee (input minus
  // outputs) equals the preview row's fee for the coin, at a rate where the
  // per-vbyte cost makes any second measurement visible.
  it('mint() signs exactly the fee the preview row shows for the picked coin', async () => {
    let signedFee: number | null = null;
    mockSignSingleFundingInput.mockImplementation((input: { psbtBytes: Uint8Array }) => {
      const tx = btc.Transaction.fromPSBT(input.psbtBytes);
      const inSats = Number(tx.getInput(0).witnessUtxo?.amount ?? 0n);
      let outSats = 0;
      for (let i = 0; i < tx.outputsLength; i++) outSats += Number(tx.getOutput(i).amount ?? 0n);
      signedFee = inSats - outSats;
      return of({ txId: 'ok' });
    });
    const o = new Cat21MintOrchestrator(deps());
    await o.setWallet(wallet);
    o.setFeeRate(37);
    const s = await waitFor(o, (snap) => snap.previewUpToDate && snap.resolvedFundingUtxo !== null);
    const row = s.candidateFees.find((f) => f.txid === s.resolvedFundingUtxo?.txid && f.vout === s.resolvedFundingUtxo?.vout);
    await o.mint();
    expect({ signedFee, shown: row?.finalFeeSats }).toEqual({ signedFee: row?.finalFeeSats, shown: row?.finalFeeSats });
    expect(signedFee).toBeGreaterThan(0);
  });

  // A DER signature is 70 to 72 bytes. The fee is measured with every ECDSA
  // signature counted at 72 (vsizeWithMaxSignatures), so a wallet that signs
  // with the longest signature still pays at least the chosen rate on the
  // transaction it broadcasts. A legacy P2PKH payer carries the signature in
  // the scriptSig, where each byte is a whole vbyte, so a shorter measurement
  // would show here at any rate.
  const LEGACY_PAYMENT_ADDR = btc.p2pkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
  /** A coin at the legacy address, with the previous transaction a legacy input needs. */
  const legacyCoin = (): TxnOutput => {
    const { dummyPrivateKey, dummyPublicKey } = getDummyKeypair(btc.NETWORK);
    const prev = new btc.Transaction();
    prev.addInput({ txid: '0'.repeat(64), index: 0, witnessUtxo: { script: btc.p2wpkh(dummyPublicKey, btc.NETWORK).script, amount: 200_000n } });
    prev.addOutputAddress(LEGACY_PAYMENT_ADDR, 100_000n, btc.NETWORK);
    prev.signIdx(dummyPrivateKey, 0);
    prev.finalize();
    return { txid: prev.id, vout: 0, status: { confirmed: true }, value: 100_000, transactionHex: prev.hex };
  };
  it.each([
    ['P2WPKH', PAYMENT_ADDR, 1], ['P2WPKH', PAYMENT_ADDR, 37], ['P2WPKH', PAYMENT_ADDR, 101],
    // The dummy signature in the measurement is 71 or 72 bytes depending on
    // the message, so a run of rates is sure to include 71-byte measurements.
    ...Array.from({ length: 24 }, (_, i) => ['P2PKH', LEGACY_PAYMENT_ADDR, i + 1] as const),
  ] as const)('%s payer at %s sat/vB: the signed fee covers the rate on a tx carrying a 72-byte signature', async (_kind, paymentAddress, rate) => {
    let paid: { fee: number; vsize72: number } | null = null;
    mockSignSingleFundingInput.mockImplementation((input: { psbtBytes: Uint8Array }) => {
      const tx = btc.Transaction.fromPSBT(input.psbtBytes);
      const prev = tx.getInput(0);
      const inSats = Number(prev.witnessUtxo?.amount ?? 0n)
        || Number(btc.Transaction.fromRaw(prev.nonWitnessUtxo ? btc.RawTx.encode(prev.nonWitnessUtxo) : new Uint8Array()).getOutput(prev.index ?? 0).amount ?? 0n);
      let outSats = 0;
      for (let i = 0; i < tx.outputsLength; i++) outSats += Number(tx.getOutput(i).amount ?? 0n);
      // The wallet's signature: the longest DER (72 bytes), with the 33-byte key.
      const sig72 = new Uint8Array(72).fill(0x30);
      const key = hex.decode(PAYMENT_PUB);
      if (paymentAddress === LEGACY_PAYMENT_ADDR) tx.updateInput(0, { finalScriptSig: btc.Script.encode([sig72, key]) });
      else tx.updateInput(0, { finalScriptWitness: [sig72, key] });
      paid = { fee: inSats - outSats, vsize72: tx.vsize };
      return of({ txId: 'ok' });
    });
    const legacy = paymentAddress === LEGACY_PAYMENT_ADDR;
    const o = new Cat21MintOrchestrator(deps(legacy ? { getUtxos: async () => [legacyCoin()] } : {}));
    await o.setWallet({ ...wallet, paymentAddress });
    o.setFeeRate(rate);
    await waitFor(o, (snap) => snap.previewUpToDate && snap.resolvedFundingUtxo !== null);
    await o.mint();
    if (!paid) throw new Error('signer not reached');
    const { fee, vsize72 } = paid as { fee: number; vsize72: number };
    expect({ coversRate: fee >= rate * vsize72, fee, vsize72 }).toEqual({ coversRate: true, fee, vsize72 });
  });

  it('mint() auto-picks the clean covering coin when none is explicitly selected', async () => {
    mockSignSingleFundingInput.mockReturnValue(of({ txId: 'ok' }));
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    await o.mint();
    expect(mockSignSingleFundingInput).toHaveBeenCalledTimes(1);
    // The PSBT handed to the signer funds from the auto-picked 100k coin.
    const arg = mockSignSingleFundingInput.mock.calls[0][0] as { paymentAddress: string };
    expect(arg.paymentAddress).toBe(PAYMENT_ADDR);
    expect(o.getSnapshot().state).toBe('success');
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('mint() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    mockSignSingleFundingInput.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    await expect(o.mint()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'fee-below-relay-minimum',
      userMessage: 'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
    });
  });
});
