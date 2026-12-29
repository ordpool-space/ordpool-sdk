import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { map, of, throwError } from 'rxjs';

// Restores the sign+broadcast coverage (deleted spec mocked
// Cat21Service): mock the signer registry so transfer() reaches a controllable
// signer. Pins the transferring->success/error state machine + broadcast wiring.
const mockSignTransfer = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signTransfer: mockSignTransfer }),
}));

import { shortenIdentifier } from '../format/short-id.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { historyTx } from '../history/history-tx.fixtures.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import {
  Cat21TransferOrchestrator,
  TransferOrchestratorDeps,
  TransferSnapshot,
  TransferWalletContext,
} from './cat21-transfer-orchestrator.js';
import { Cat21Holding } from './cat21-transfer.types.js';
import { oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { awaitsClick } from '../cat21-core/awaits-click.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;

const wallet: TransferWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  ordinalsPublicKey: ORDINALS_XONLY,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const cat: Cat21Holding = { catNumber: 42, catId: 'a'.repeat(64), txid: 'a'.repeat(64), vout: 0, value: 546 };
const coin = (value: number): TxnOutput => ({ txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value });

const deps = (over: Partial<TransferOrchestratorDeps> = {}): TransferOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  history: null,
  catUtxoContent: oneCatUtxoPort,
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  broadcast: async (txHex) => txidOf(txHex),
  txStatus: async () => 'missing',
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21TransferOrchestrator, pred: (s: TransferSnapshot) => boolean): Promise<TransferSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: Cat21TransferOrchestrator): Promise<void> {
  await o.setWallet(wallet);
  o.setCatUtxo(cat);
  o.setRecipientAddress(ORDINALS_ADDR);
  o.setFeeRate(10);
  await waitFor(o, (s) => s.simulation !== null);
}

describe('Cat21TransferOrchestrator — sign + broadcast (signer mocked)', () => {
  beforeEach(() => mockSignTransfer.mockReset());

  it('transfer() success: transferring -> success, stores txId, wires broadcast', async () => {
    mockSignTransfer.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast(historyTx(1).hex).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21TransferOrchestrator(deps());
    await ready(o);
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.state));
    const { txId } = await o.transfer();
    expect(txId).toBe(historyTx(1).txid);
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successTxId).toBe(historyTx(1).txid);
    expect(seen).toContain('transferring');
    // fundingInputCount is derived (single funding input after the cat).
    expect(mockSignTransfer.mock.calls[0][0].fundingInputCount).toBe(1);
  });

  it('declined in the wallet: nothing is sent, the button stays, and the next click sends', async () => {
    const sent: string[] = [];
    mockSignTransfer.mockReturnValueOnce(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21TransferOrchestrator(deps({ broadcast: async (txHex) => { sent.push(txHex); return txidOf(txHex); } }));
    await ready(o);
    await expect(o.transfer()).rejects.toBeDefined();
    expect([awaitsClick(o.getSnapshot()), o.getSnapshot().userMessage, sent]).toEqual([true, 'The signature was declined in the wallet. Nothing was sent.', []]);
    mockSignTransfer.mockImplementation((input: { broadcast: (h: string) => any }) => input.broadcast(historyTx(1).hex).pipe(map((txid: string) => ({ txId: txid }))));
    await o.transfer();
    expect([o.getSnapshot().state, o.getSnapshot().userMessage, sent]).toEqual(['success', null, [historyTx(1).hex]]);
  });

  it('transfer() failure: the signer/broadcast rejects -> state error', async () => {
    mockSignTransfer.mockReturnValue(throwError(() => new Error('user rejected')));
    const o = new Cat21TransferOrchestrator(deps());
    await ready(o);
    await expect(o.transfer()).rejects.toThrow('user rejected');
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().errorMessage).toBe('user rejected');
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('transfer() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignTransfer.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21TransferOrchestrator(deps());
    await ready(o);
    await expect(o.transfer()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('transfer() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
    mockSignTransfer.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21TransferOrchestrator(deps());
    await ready(o);
    await expect(o.transfer()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'fee-below-relay-minimum',
      userMessage: 'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.',
    });
  });
});

describe('Cat21TransferOrchestrator — what leaves beyond the cat\'s sat is confirmed before the signer is reached', () => {
  beforeEach(() => mockSignTransfer.mockReset());
  /** Someone else's address (the generator point's x-only key). */
  const FOREIGN_ADDR = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;
  const INSC = normalizeInscriptionId('c'.repeat(64) + 'i0');
  const withInscription: CatUtxoContent = {
    indexed: true,
    assets: [
      { kind: 'cat', catId: parseCatId('a'.repeat(64)), number: 1, satpoint: `${cat.txid}:0:0`, sat: 1_000_000 },
      { kind: 'inscription', inscriptionId: INSC, number: 7, satpoint: `${cat.txid}:0:400`, sat: 1_000_400 },
    ],
    runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
  };
  const start = async (o: Cat21TransferOrchestrator) => {
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(FOREIGN_ADDR);
    o.setFeeRate(10);
  };

  it('a confirmation for a request that has since changed: the snapshot names it as stale, with its sentence; unconfirmed it is null', async () => {
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withInscription } }));
    await start(o);
    const fresh = await waitFor(o, (x) => x.assetConsentRequest !== null);
    o.setAssetConsents([{ token: 'f'.repeat(64) }]);
    const stale = await waitFor(o, (x) => x.consentStale !== null);
    expect({ fresh: fresh.consentStale, stale: stale.consentStale, given: stale.assetConsentGiven }).toEqual({
      fresh: null, stale: { code: 'asset-consent-stale', userMessage: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.' }, given: false,
    });
  });

  it('the preview shows the request with its statement, unconfirmed; the CTA stays without a simulation', async () => {
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withInscription } }));
    await start(o);
    const s = await waitFor(o, (x) => x.assetConsentRequest !== null);
    expect({ state: s.state, given: s.assetConsentGiven, statements: s.assetConsentRequest?.statements, simulation: s.simulation }).toEqual({
      state: 'error', given: false, statements: [nb(`I know that Inscription ${shortenIdentifier(INSC)} goes to the recipient (${FOREIGN_ADDR}).`)], simulation: null,
    });
    await expect(o.transfer()).rejects.toThrow();
    expect(mockSignTransfer).not.toHaveBeenCalled();
  });

  it('confirmed with the token, the preview recovers to ready with the request kept, and transfer() signs', async () => {
    mockSignTransfer.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast(historyTx(1).hex).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withInscription } }));
    await start(o);
    const refused = await waitFor(o, (x) => x.assetConsentRequest !== null);
    o.setAssetConsents([{ token: refused.assetConsentRequest?.token ?? '' }]);
    const s = await waitFor(o, (x) => x.simulation !== null);
    expect({ state: s.state, failureCode: s.failureCode, given: s.assetConsentGiven, request: s.assetConsentRequest }).toEqual({
      state: 'ready', failureCode: null, given: true, request: refused.assetConsentRequest,
    });
    await expect(o.transfer()).resolves.toEqual({ txId: historyTx(1).txid });
    expect(mockSignTransfer).toHaveBeenCalledTimes(1);
  });

  it('content that changed between preview and click: transfer() reads again and refuses before the signer', async () => {
    let answer: CatUtxoContent = withInscription;
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => answer } }));
    await start(o);
    const refused = await waitFor(o, (x) => x.assetConsentRequest !== null);
    o.setAssetConsents([{ token: refused.assetConsentRequest?.token ?? '' }]);
    await waitFor(o, (x) => x.simulation !== null);
    answer = { ...withInscription, assets: [withInscription.assets[0], { kind: 'inscription', inscriptionId: normalizeInscriptionId('d'.repeat(64) + 'i0'), number: 8, satpoint: `${cat.txid}:0:400`, sat: 1_000_400 }] };
    await expect(o.transfer()).rejects.toMatchObject({ reason: 'additional-inscriptions' });
    expect(mockSignTransfer).not.toHaveBeenCalled();
  });
});
