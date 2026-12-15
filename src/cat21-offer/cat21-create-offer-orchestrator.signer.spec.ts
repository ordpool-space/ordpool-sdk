import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { of, throwError } from 'rxjs';

// Restores the sign coverage (deleted spec mocked Cat21Service): mock
// the signer so createOffer() reaches a controllable buyer-signer. Pins the
// creating->success/error state machine + that the returned bytes are encoded
// into the shareable base64/hex bid artifact.
const mockSignOfferCreatePsbt = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signOfferCreatePsbt: mockSignOfferCreatePsbt }),
}));

import { Network } from '../network.js';
import { attachDummyBuyerSig } from '../testing/fixtures.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import {
  Cat21CreateOfferOrchestrator,
  CreateOfferOrchestratorDeps,
  CreateOfferSnapshot,
  CreateOfferWalletContext,
} from './cat21-create-offer-orchestrator.js';
import { BuyOfferTargetCat } from './cat21-offer.types.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const SELLER_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
const SELLER_PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const SELLER_CAT_SCRIPT = btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script;

const wallet: CreateOfferWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const targetCat: BuyOfferTargetCat = { catNumber: 42, txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: SELLER_CAT_SCRIPT };
const coin = (value: number): TxnOutput => ({ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value });

const deps = (over: Partial<CreateOfferOrchestratorDeps> = {}): CreateOfferOrchestratorDeps => ({
  catUtxoContent: oneCatUtxoPort,
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21CreateOfferOrchestrator, pred: (s: CreateOfferSnapshot) => boolean): Promise<CreateOfferSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: Cat21CreateOfferOrchestrator): Promise<void> {
  await o.setWallet(wallet);
  o.setExpectedInscriptionIds([ONE_CAT_ID]);
  o.setTargetCat(targetCat);
  o.setSellerPaymentAddress(SELLER_PAYMENT_ADDR);
  o.setPriceSats(21_000);
  o.setFeeRate(10);
  await waitFor(o, (s) => s.simulation !== null);
}

describe('Cat21CreateOfferOrchestrator — buyer sign (signer mocked)', () => {
  beforeEach(() => mockSignOfferCreatePsbt.mockReset());

  it('createOffer() success: finalises the buyer input and encodes the offer into the base64/hex bid', async () => {
    mockSignOfferCreatePsbt.mockImplementation(({ psbtBytes }: { psbtBytes: Uint8Array }) =>
      of(attachDummyBuyerSig(psbtBytes, hex.decode(PAYMENT_PUB), 1)));
    const o = new Cat21CreateOfferOrchestrator(deps());
    await ready(o);
    const bid = await o.createOffer();
    const offer = btc.Transaction.fromPSBT(hex.decode(bid.hex));
    expect(offer.getInput(1).finalScriptWitness).toEqual([new Uint8Array(71).fill(1), hex.decode(PAYMENT_PUB)]);
    expect(offer.getInput(1).sighashType).toBeUndefined();
    expect(offer.getInput(0).finalScriptWitness).toBeUndefined();
    expect(base64.decode(bid.base64)).toEqual(hex.decode(bid.hex));
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().bid).toEqual(bid);
    // No broadcast on the bid path (the seller accepts + broadcasts later).
    expect(mockSignOfferCreatePsbt.mock.calls[0][0].fundingInputCount).toBe(1);
  });

  it('createOffer() failure: the buyer signer rejects -> state error', async () => {
    mockSignOfferCreatePsbt.mockReturnValue(throwError(() => new Error('buyer rejected')));
    const o = new Cat21CreateOfferOrchestrator(deps());
    await ready(o);
    await expect(o.createOffer()).rejects.toThrow('buyer rejected');
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().bid).toBeNull();
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('createOffer() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignOfferCreatePsbt.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21CreateOfferOrchestrator(deps());
    await ready(o);
    await expect(o.createOffer()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('createOffer() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    mockSignOfferCreatePsbt.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21CreateOfferOrchestrator(deps());
    await ready(o);
    await expect(o.createOffer()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'fee-below-relay-minimum',
      userMessage: 'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
    });
  });
});
