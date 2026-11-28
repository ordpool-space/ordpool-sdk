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

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from './cat21.service.types.js';
import {
  Cat21MintOrchestrator,
  MintOrchestratorDeps,
  MintSnapshot,
  MintWalletContext,
} from './cat21-mint-orchestrator.js';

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
  getUtxos: async () => [coin(100_000)],
  scan: { classify: async () => 'clean' },
  broadcast: async () => 'broadcast-txid',
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21MintOrchestrator, pred: (s: MintSnapshot) => boolean): Promise<MintSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

async function ready(o: Cat21MintOrchestrator): Promise<void> {
  await o.setWallet(wallet);
  o.setFeeRate(10);
  await waitFor(o, (s) => s.fundingRecommendation.status === 'auto');
}

describe('Cat21MintOrchestrator — sign + broadcast (signer mocked)', () => {
  beforeEach(() => mockSignSingleFundingInput.mockReset());

  it('mint() success: minting -> success, stores txId, wires the broadcast callback', async () => {
    // The mock exercises the broadcast callback the orchestrator injects, so
    // the whole chain (orchestrator -> signer -> deps.broadcast) is covered.
    mockSignSingleFundingInput.mockImplementation((input: { broadcast: (h: string) => any }) =>
      input.broadcast('deadbeef').pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21MintOrchestrator(deps());
    await ready(o);
    const seen: string[] = [];
    o.subscribe((s) => seen.push(s.state));
    const { txId } = await o.mint();
    expect(txId).toBe('broadcast-txid');
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successTxId).toBe('broadcast-txid');
    expect(seen).toContain('minting');
    expect(mockSignSingleFundingInput).toHaveBeenCalledTimes(1);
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
  // the last finished recompute. Raise the rate and click before the new
  // recompute lands, and the picked coin no longer covers: refused before
  // anything is signed, as insufficient funds.
  it('mint() right after a fee-rate rise, before the recompute lands: insufficient-funds, nothing signed', async () => {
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
    const outcome = await o.mint().then(() => 'minted', (e: Error) => e.message);
    const s = o.getSnapshot();
    expect({ outcome, failureCode: s.failureCode, userMessage: s.userMessage, signerCalls: mockSignSingleFundingInput.mock.calls.length }).toEqual({
      outcome: 'Insufficient funds for the mint at the current fee rate',
      failureCode: 'insufficient-funds',
      userMessage: 'Your wallet does not hold enough Bitcoin for this at the current fee rate. Add funds or lower the fee rate.',
      signerCalls: 0,
    });
    release();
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
