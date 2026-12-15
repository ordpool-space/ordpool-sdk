import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { map, throwError } from 'rxjs';

// Restores the sign+broadcast coverage (deleted spec mocked
// Cat21Service): mock the signer so acceptOffer() reaches a controllable
// seller-signer (via accept-offer.core). Pins accepting->success/error + the
// broadcast wiring on a validated offer.
const mockSignOfferAccept = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signOfferAccept: mockSignOfferAccept }),
}));

import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BuyOfferPsbt } from './cat21-offer.helper.js';
import { prepareBuyOfferBuyerInput } from './cat21-offer-input-adapter.js';
import {
  AcceptOfferOrchestratorDeps,
  AcceptOfferWalletContext,
  Cat21AcceptOfferOrchestrator,
} from './cat21-accept-offer-orchestrator.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buildOfferBase64(): string {
  const buyerInput = prepareBuyOfferBuyerInput({
    utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: BUYER_PUB,
    paymentAddress: BUYER_PAYMENT,
    isSimulation: false,
    network: Network.Mainnet,
  });
  const built = buildCat21BuyOfferPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { txid: CAT.txid, vout: CAT.vout, value: CAT.value, scriptPubKey: SELLER_P2TR.script },
    buyerInputs: [buyerInput],
    destinations: { buyerReceiveAddress: BUYER_RECEIVE, sellerPaymentAddress: SELLER_PAYMENT, buyerChangeAddress: BUYER_PAYMENT },
    priceSats: PRICE,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_PRIV, 1);
  return base64.encode(tx.toPSBT());
}

const wallet: AcceptOfferWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
};

const SAME_SAT_SET = {
  indexed: true,
  assets: [
    { kind: 'cat' as const, id: 'a'.repeat(64) + 'i0', number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
    { kind: 'inscription' as const, id: 'c'.repeat(64) + 'i0', number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
  ],
  runeNames: [], runeBalances: null,
};
const deps = (over: Partial<AcceptOfferOrchestratorDeps> = {}): AcceptOfferOrchestratorDeps => ({
  catUtxoContent: oneCatUtxoPort,
  broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }),
  network: Network.Mainnet,
  ...over,
});

function parsed(o: Cat21AcceptOfferOrchestrator): void {
  o.setWallet(wallet);
  o.setExpectedInscriptionIds([ONE_CAT_ID]);
  o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
  o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
  o.setFloorPriceSats(PRICE);
  o.setPastedOffer(buildOfferBase64());
}

/**
 * The settled transaction a seller wallet returns: the offer with the buyer's
 * input finalized and a key-path witness on the seller's input 0. The bytes of
 * that witness are not checked here (the mocked wallet stands in for the
 * signer); `assertSettleMatchesOffer` checks that one is there.
 */
function settleHex(offerPsbt: Uint8Array, sellerWitness: Uint8Array[] = [new Uint8Array(64).fill(7)]): string {
  const tx = btc.Transaction.fromPSBT(offerPsbt);
  tx.finalizeIdx(1);
  tx.updateInput(0, { finalScriptWitness: sellerWitness }, true);
  return tx.hex;
}

describe('Cat21AcceptOfferOrchestrator — seller sign + broadcast (signer mocked)', () => {
  beforeEach(() => mockSignOfferAccept.mockReset());

  it('acceptOffer() success: accepting -> success, stores txid + channel, wires broadcast', async () => {
    mockSignOfferAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
      input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21AcceptOfferOrchestrator(deps());
    parsed(o);
    expect(o.getSnapshot().state).toBe('parsed');
    const outcome = await o.acceptOffer();
    expect(outcome).toEqual({ txid: 'settle-txid', channel: 'mempool', catUtxoContent: await oneCatUtxoPort.inspectCatUtxo(`${CAT.txid}:${CAT.vout}`) });
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successTxId).toBe('settle-txid');
    expect(o.getSnapshot().channel).toBe('mempool');
  });

  it('acceptOffer() with a second cat on the UTXO not named: refused before the signer, the sentence names Cat #2, the error keeps ord\'s wording', async () => {
    const ids = ['a'.repeat(64) + 'i0', 'b'.repeat(64) + 'i0'];
    const o = new Cat21AcceptOfferOrchestrator(deps({
      catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, assets: [{ kind: 'cat', id: ids[0], number: 1, satpoint: satpointOf(1), sat: 1 }, { kind: 'cat', id: ids[1], number: 2, satpoint: satpointOf(2), sat: 2 }], runeNames: [], runeBalances: null }) },
    }));
    parsed(o);
    await expect(o.acceptOffer()).rejects.toMatchObject({ reason: 'unexpected-inscriptions', inscriptionIds: [ids[1]] });
    expect(mockSignOfferAccept).not.toHaveBeenCalled();
    const s = o.getSnapshot();
    expect({ state: s.state, failureCode: s.failureCode, userMessage: s.userMessage, errorMessage: s.errorMessage }).toEqual({
      state: 'error',
      failureCode: 'cat-utxo-refused',
      userMessage: 'This coin also carries Cat #2, which is not named. Moving it would move it too.',
      errorMessage: `unexpected outgoing inscription ${ids[1]}`,
    });
  });

  it('acceptOffer() after the read landed signs only with the seller\'s names, never the ids it read: an unnamed inscription is refused', async () => {
    const otherSat = { ...SAME_SAT_SET, assets: [SAME_SAT_SET.assets[0], { ...SAME_SAT_SET.assets[1], satpoint: satpointOf(1_000_400), sat: 1_000_400 }] };
    const o = new Cat21AcceptOfferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => otherSat } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(o.getSnapshot().catUtxoContent?.assets).toEqual(otherSat.assets);
    await expect(o.acceptOffer()).rejects.toMatchObject({ reason: 'unexpected-inscriptions', inscriptionIds: [otherSat.assets[1].id] });
    expect(mockSignOfferAccept).not.toHaveBeenCalled();
  });

  it('acceptOffer() without names: refused as an incomplete form, the signer is never reached', async () => {
    const o = new Cat21AcceptOfferOrchestrator(deps());
    parsed(o);
    o.setExpectedInscriptionIds(null);
    await expect(o.acceptOffer()).rejects.toThrow('Offer form incomplete');
    expect(mockSignOfferAccept).not.toHaveBeenCalled();
  });

  it('a parsed offer reads the seller\'s cat UTXO: the snapshot names everything on the cat\'s sat before the seller signs', async () => {
    const o = new Cat21AcceptOfferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(o.getSnapshot().state).toBe('parsed');
    expect(o.getSnapshot().catUtxoContent?.assets).toEqual(SAME_SAT_SET.assets);
    expect(mockSignOfferAccept).not.toHaveBeenCalled();
  });

  it('an ord inscription on another sat, not named: the snapshot names it in acceptRefusal before any click; named, it is refused for its offset', async () => {
    const otherSat = { ...SAME_SAT_SET, assets: [SAME_SAT_SET.assets[0], { ...SAME_SAT_SET.assets[1], satpoint: satpointOf(1_000_400), sat: 1_000_400 }] };
    const o = new Cat21AcceptOfferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => otherSat } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const before = o.getSnapshot();
    expect({ state: before.state, assets: before.catUtxoContent?.assets, reason: before.acceptRefusal?.reason, ids: before.acceptRefusal?.inscriptionIds }).toEqual({
      state: 'parsed', assets: otherSat.assets, reason: 'unexpected-inscriptions', ids: [otherSat.assets[1].id],
    });
    o.setExpectedInscriptionIds([otherSat.assets[0].id, otherSat.assets[1].id]);
    expect(o.getSnapshot().acceptRefusal).toMatchObject({ reason: 'offset-not-zero', inscriptionIds: [otherSat.assets[1].id] });
    o.setExpectedInscriptionIds([otherSat.assets[0].id]);
    expect(o.getSnapshot().acceptRefusal).toMatchObject({ reason: 'unexpected-inscriptions' });
    expect(mockSignOfferAccept).not.toHaveBeenCalled();
  });

  it('a parsed offer on a cat UTXO with runes ends in cat-utxo-refused before any click', async () => {
    const o = new Cat21AcceptOfferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => ({ ...SAME_SAT_SET, runeNames: ['UNCOMMON•GOODS'], runeBalances: null }) } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const s = o.getSnapshot();
    expect({ state: s.state, failureCode: s.failureCode, catUtxoContent: s.catUtxoContent }).toEqual({
      state: 'error', failureCode: 'cat-utxo-refused', catUtxoContent: null,
    });
  });

  it('acceptOffer() failure: the seller signer rejects -> state error', async () => {
    mockSignOfferAccept.mockReturnValue(throwError(() => new Error('seller rejected')));
    const o = new Cat21AcceptOfferOrchestrator(deps());
    parsed(o);
    await expect(o.acceptOffer()).rejects.toThrow('seller rejected');
    expect(o.getSnapshot().state).toBe('error');
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('acceptOffer() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignOfferAccept.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21AcceptOfferOrchestrator(deps());
    parsed(o);
    await expect(o.acceptOffer()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('acceptOffer() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"bad-txns-inputs-missingorspent"}';
    mockSignOfferAccept.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21AcceptOfferOrchestrator(deps());
    parsed(o);
    await expect(o.acceptOffer()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'inputs-missing-or-spent',
      userMessage: 'A coin this transaction spends is already spent or no longer available. Nothing was sent. Refresh your wallet and try again.',
    });
  });
});
