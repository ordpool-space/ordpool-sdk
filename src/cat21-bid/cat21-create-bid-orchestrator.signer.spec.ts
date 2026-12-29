import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { of, throwError } from 'rxjs';

// Restores the sign coverage (deleted spec mocked Cat21Service): mock
// the signer so createBid() reaches a controllable buyer-signer. Pins the
// creating->success/error state machine + that the returned bytes are encoded
// into the shareable base64/hex bid artifact.
const mockSignBidCreatePsbt = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signBidCreatePsbt: mockSignBidCreatePsbt }),
}));

import { Network } from '../network.js';
import { attachDummyBuyerSig } from '../testing/fixtures.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import {
  Cat21CreateBidOrchestrator,
  CreateBidOrchestratorDeps,
  CreateBidSnapshot,
  CreateBidWalletContext,
} from './cat21-create-bid-orchestrator.js';
import { BidTargetCat } from './cat21-bid.types.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { OUTPOINT_SPENT_SENTENCES, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { COIN_DETAILS_DIFFER } from '../cat21-broadcast/tx-failure-message.js';
import { awaitsClick } from '../cat21-core/awaits-click.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const SELLER_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
const SELLER_PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const SELLER_CAT_SCRIPT = btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script;

const wallet: CreateBidWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const targetCat: BidTargetCat = { catNumber: 42, txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: SELLER_CAT_SCRIPT };
const coin = (value: number): TxnOutput => ({ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value });

const deps = (over: Partial<CreateBidOrchestratorDeps> = {}): CreateBidOrchestratorDeps => ({
  history: null,
  txStatus: async () => 'missing',
  catUtxoContent: oneCatUtxoPort,
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21CreateBidOrchestrator, pred: (s: CreateBidSnapshot) => boolean): Promise<CreateBidSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: Cat21CreateBidOrchestrator): Promise<void> {
  await o.setWallet(wallet);
  o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
  o.setTargetCat(targetCat);
  o.setSellerPaymentAddress(SELLER_PAYMENT_ADDR);
  o.setPriceSats(21_000);
  o.setFeeRate(10);
  await waitFor(o, (s) => s.simulation !== null);
}

describe('Cat21CreateBidOrchestrator — buyer sign (signer mocked)', () => {
  beforeEach(() => mockSignBidCreatePsbt.mockReset());

  it('createBid() success: finalises the buyer input and encodes the bid into the base64/hex bid', async () => {
    mockSignBidCreatePsbt.mockImplementation(({ psbtBytes }: { psbtBytes: Uint8Array }) =>
      of(attachDummyBuyerSig(psbtBytes, hex.decode(PAYMENT_PUB), 1)));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    const bid = await o.createBid();
    const tx = btc.Transaction.fromPSBT(hex.decode(bid.hex));
    expect(tx.getInput(1).finalScriptWitness).toEqual([new Uint8Array(71).fill(1), hex.decode(PAYMENT_PUB)]);
    expect(tx.getInput(1).sighashType).toBeUndefined();
    expect(tx.getInput(0).finalScriptWitness).toBeUndefined();
    expect(base64.decode(bid.base64)).toEqual(hex.decode(bid.hex));
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().bid).toEqual(bid);
    // No broadcast on the bid path (the seller accepts + broadcasts later).
    expect(mockSignBidCreatePsbt.mock.calls[0][0].fundingInputCount).toBe(1);
  });

  it('createBid(): the cat\'s coin is read again before the buyer signs; spent since the preview, nothing is signed and the snapshot says so', async () => {
    let spent = false;
    const port: CatUtxoContentPort = {
      inspectCatUtxo: async (o) => ({ ...await oneCatUtxoPort.inspectCatUtxo(o), spent }),
    };
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: port }));
    await ready(o);
    spent = true;
    await expect(o.createBid()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ signed: mockSignBidCreatePsbt.mock.calls.length, state: snap.state, failureCode: snap.failureCode, userMessage: snap.userMessage, bid: snap.bid })
      .toEqual({ signed: 0, state: 'error', failureCode: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES['create-bid'], bid: null });
  });

  it('createBid(): the read right before the buyer signs gets no answer: preview-failed, nothing signed', async () => {
    let fail = false;
    const port: CatUtxoContentPort = {
      inspectCatUtxo: async (o) => { if (fail) throw new Error('fetch failed'); return oneCatUtxoPort.inspectCatUtxo(o); },
    };
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: port }));
    await ready(o);
    fail = true;
    await expect(o.createBid()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ signed: mockSignBidCreatePsbt.mock.calls.length, state: snap.state, failureCode: snap.failureCode, userMessage: snap.userMessage })
      .toEqual({ signed: 0, state: 'error', failureCode: 'preview-failed', userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.' });
  });

  it('createBid() after such a silent read: the button stays on, and the next click reads the coin again and has the buyer sign', async () => {
    let fail = false;
    const port: CatUtxoContentPort = {
      inspectCatUtxo: async (o) => { if (fail) throw new Error('fetch failed'); return oneCatUtxoPort.inspectCatUtxo(o); },
    };
    mockSignBidCreatePsbt.mockReturnValue(throwError(() => new Error('buyer rejected')));
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: port }));
    await ready(o);
    fail = true;
    await expect(o.createBid()).rejects.toMatchObject({ reason: 'content-unknown' });
    expect([awaitsClick(o.getSnapshot()), mockSignBidCreatePsbt.mock.calls.length]).toEqual([true, 0]);
    fail = false;
    await expect(o.createBid()).rejects.toThrow('buyer rejected');
    expect(mockSignBidCreatePsbt).toHaveBeenCalledTimes(1);
  });

  it('createBid() failure: the buyer signer rejects -> state error', async () => {
    mockSignBidCreatePsbt.mockReturnValue(throwError(() => new Error('buyer rejected')));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    await expect(o.createBid()).rejects.toThrow('buyer rejected');
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().bid).toBeNull();
  });

  it('the details of a coin did not match for a moment: the button stays, and the next click makes the same bid', async () => {
    mockSignBidCreatePsbt.mockReturnValueOnce(throwError(() => new Error(COIN_DETAILS_DIFFER)));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    await expect(o.createBid()).rejects.toThrow(COIN_DETAILS_DIFFER);
    expect([awaitsClick(o.getSnapshot()), o.getSnapshot().failureCode, o.getSnapshot().bid]).toEqual([true, 'coin-details-differ', null]);
    mockSignBidCreatePsbt.mockImplementation(({ psbtBytes }: { psbtBytes: Uint8Array }) => of(attachDummyBuyerSig(psbtBytes, hex.decode(PAYMENT_PUB), 1)));
    const bid = await o.createBid();
    expect([o.getSnapshot().state, o.getSnapshot().bid]).toEqual(['success', bid]);
  });

  it('declined in the wallet: no bid, the button stays, and the next click makes the bid', async () => {
    mockSignBidCreatePsbt.mockReturnValueOnce(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    await expect(o.createBid()).rejects.toBeDefined();
    expect([awaitsClick(o.getSnapshot()), o.getSnapshot().failureCode, o.getSnapshot().bid]).toEqual([true, 'wallet-declined', null]);
    mockSignBidCreatePsbt.mockImplementation(({ psbtBytes }: { psbtBytes: Uint8Array }) => of(attachDummyBuyerSig(psbtBytes, hex.decode(PAYMENT_PUB), 1)));
    const bid = await o.createBid();
    expect([o.getSnapshot().state, o.getSnapshot().userMessage, o.getSnapshot().bid]).toEqual(['success', null, bid]);
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('createBid() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignBidCreatePsbt.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    await expect(o.createBid()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('createBid() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    mockSignBidCreatePsbt.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21CreateBidOrchestrator(deps());
    await ready(o);
    await expect(o.createBid()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'fee-below-relay-minimum',
      userMessage: 'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
    });
  });
});
