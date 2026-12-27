import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import {
  Cat21CreateBidOrchestrator,
  CreateBidOrchestratorDeps,
  CreateBidSnapshot,
  CreateBidWalletContext,
} from './cat21-create-bid-orchestrator.js';
import { BidTargetCat } from './cat21-bid.types.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { outpointKey } from '../cat21-fee/candidate-fees.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { normalizeInscriptionId } from '../cat21-core/cat-utxo-content.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

// Node unit test. Real keys so buildBid/simulateCreateBid
// actually build a PSBT. Pins the framework-agnostic create-bid (buyer bid)
// orchestration: state machine, safe-auto funding pick (funds price + cat REAL
// value + fee, ord parity), and createBid()'s pre-signing guards. The signer
// happy-path needs a browser wallet provider → covered by the wallet-matrix e2e.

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

const targetCat: BidTargetCat = {
  catNumber: 42,
  txid: 'a'.repeat(64),
  vout: 0,
  value: 546,
  scriptPubKey: SELLER_CAT_SCRIPT,
};

const coin = (id: string, value: number): TxnOutput => ({
  txid: id.repeat(64).slice(0, 64),
  vout: 0,
  status: { confirmed: true },
  value,
});

const INSC_C = normalizeInscriptionId('c'.repeat(64) + 'i0');
const SAME_SAT_SET = {
  indexed: true,
  assets: [
    { kind: 'cat' as const, catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
    { kind: 'inscription' as const, inscriptionId: INSC_C, number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
  ],
  runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
};
const deps = (over: Partial<CreateBidOrchestratorDeps> = {}): CreateBidOrchestratorDeps => ({
  history: null,
  txStatus: async () => 'missing',
  catUtxoContent: oneCatUtxoPort,
  getUtxos: async () => [coin('c', 100_000)],
  scan: { classify: async () => 'clean' },
  network: Network.Mainnet,
  ...over,
});

function waitFor(
  o: Cat21CreateBidOrchestrator,
  pred: (s: CreateBidSnapshot) => boolean,
): Promise<CreateBidSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => {
      if (pred(s)) {
        unsub();
        resolve(s);
      }
    });
  });
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/** Set every input a valid bid needs (buyerReceiveAddress defaults from wallet). */
function fillInputs(o: Cat21CreateBidOrchestrator): void {
  o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
  o.setTargetCat(targetCat);
  o.setSellerPaymentAddress(SELLER_PAYMENT_ADDR);
  o.setPriceSats(21_000);
  o.setFeeRate(10);
}

describe('Cat21CreateBidOrchestrator (framework-agnostic)', () => {
  it('starts idle', () => {
    expect(new Cat21CreateBidOrchestrator(deps()).getSnapshot().state).toBe('idle');
  });

  it('setWallet fetches UTXOs, reaches ready, defaults buyerReceiveAddress to ordinals', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet(wallet);
    expect(o.getSnapshot().state).toBe('ready');
    expect(o.getSnapshot().buyerReceiveAddress).toBe(ORDINALS_ADDR);
  });

  it('AUTO: clean coin + full inputs => a ready simulation with positive fee + change', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet(wallet);
    fillInputs(o);
    const s = await waitFor(o, (s) => s.simulation !== null);
    expect(s.fundingRecommendation.status).toBe('auto');
    expect(s.simulation?.feeSats).toBeGreaterThan(0);
    expect(s.simulation?.changeSats).toBeGreaterThan(0);
    expect(s.simulation?.buyerFundingUtxo.txid).toBe(coin('c', 100_000).txid);
    // The vsize the fee is priced on: change is emitted, so at 10 sat/vB the fee is exactly 10 x vsize.
    expect({ fee: s.simulation?.feeSats, tenTimesVsize: 10 * (s.simulation?.vsize ?? 0) })
      .toEqual({ fee: s.simulation?.feeSats, tenTimesVsize: s.simulation?.feeSats });
  });

  it('the snapshot names everything the buyer receives on the cat\'s sat (a cat and an ord inscription on the same sat)', async () => {
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    await o.setWallet(wallet);
    fillInputs(o);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    const s = await waitFor(o, (x) => x.simulation !== null);
    expect(s.catUtxoContent?.assets).toEqual(SAME_SAT_SET.assets);
  });

  it('the ord inscription on the cat\'s sat not named: refused, and the snapshot still lists what is on the coin', async () => {
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    await o.setWallet(wallet);
    fillInputs(o);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    const s = await waitFor(o, (x) => x.state === 'error');
    expect({ failureCode: s.failureCode, errorMessage: s.errorMessage, assets: s.catUtxoContent?.assets, simulation: s.simulation }).toEqual({
      failureCode: 'cat-utxo-refused',
      errorMessage: `unexpected outgoing inscription ${INSC_C}`,
      assets: SAME_SAT_SET.assets,
      simulation: null,
    });
  });

  it('a seller coin the indexes have not read: the buyer\'s bid is refused, nothing to confirm', async () => {
    const o = new Cat21CreateBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => ({ ...SAME_SAT_SET, indexed: false }) } }));
    await o.setWallet(wallet);
    fillInputs(o);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    const s = await waitFor(o, (x) => x.state === 'error');
    expect({ failureCode: s.failureCode, simulation: s.simulation }).toEqual({ failureCode: 'cat-utxo-refused', simulation: null });
  });

  it('recommendation candidates are lifted to TxnOutput — carry status + the scan bucket (picker-ready)', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet(wallet);
    fillInputs(o);
    const s = await waitFor(o, (x) => x.fundingRecommendation.candidates.length > 0);
    const c = s.fundingRecommendation.candidates[0];
    expect(c.status).toEqual({ confirmed: true });
    expect(c.bucket).toBeDefined();
  });

  it('EXPERT-REQUIRED: only an asset coin => no simulation, createBid() refuses', async () => {
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => [coin('d', 100_000)], scan: { classify: async () => 'has-assets' } }),
    );
    await o.setWallet(wallet);
    fillInputs(o);
    const s = await waitFor(o, (s) => s.fundingRecommendation.status === 'expert-required');
    expect(s.simulation).toBeNull();
    await expect(o.createBid()).rejects.toThrow(/Select a funding UTXO/);
  });

  it('createBid() guards: no wallet / no target / no seller / no price / no feeRate', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await expect(o.createBid()).rejects.toThrow('No wallet connected');
    await o.setWallet(wallet);
    await expect(o.createBid()).rejects.toThrow('No target cat selected');
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setTargetCat(targetCat);
    await expect(o.createBid()).rejects.toThrow('No seller payment address');
    o.setSellerPaymentAddress(SELLER_PAYMENT_ADDR);
    await expect(o.createBid()).rejects.toThrow('No price set');
    o.setPriceSats(21_000);
    await expect(o.createBid()).rejects.toThrow('No fee rate set');
  });

  it('subscribe fires immediately then on change; unsubscribe stops it', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    const seen: string[] = [];
    const unsub = o.subscribe((s) => seen.push(s.state));
    expect(seen).toEqual(['idle']);
    await o.setWallet(wallet);
    expect(seen).toContain('ready');
    const n = seen.length;
    unsub();
    o.reset();
    expect(seen).toHaveLength(n);
  });

  it('setPriceSats floors a fractional price (avoids a BigInt RangeError in the builder)', () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    o.setPriceSats(21_000.7);
    expect(o.getSnapshot().priceSats).toBe(21_000);
    o.setPriceSats(0.5); // floors to 0 => ignored; the prior value stands
    expect(o.getSnapshot().priceSats).toBe(21_000);
  });

  it('getUtxos rejection => state error with the load message', async () => {
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => { throw new Error('electrs 502'); } }),
    );
    await o.setWallet(wallet);
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().errorMessage).toBe('Failed to load UTXOs: electrs 502');
  });

  // A coin load that fails is not a failed transaction: nothing was signed or
  // sent, so the sentence must not say so, even for a fetch error whose text
  // reads like a broadcast that may have gone out.
  // A builder that cannot work from the params (a wrong-network payment
  // address) fails the pricing before anything is signed.
  it('a failed preview => preview-failed, a sentence about the fee, the builder text kept', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet({ ...wallet, paymentAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' });
    fillInputs(o);
    const s = await waitFor(o, (snap) => snap.errorMessage !== null);
    expect({ failureCode: s.failureCode, userMessage: s.userMessage, raw: /Could not price the funding coins/.test(s.errorMessage ?? '') }).toEqual({
      failureCode: 'preview-failed',
      userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.',
      raw: true,
    });
  });

  it('getUtxos rejection => coins-unavailable, a sentence about the coins, the raw text kept', async () => {
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => { throw new TypeError('Failed to fetch'); } }),
    );
    await o.setWallet(wallet);
    const s = o.getSnapshot();
    expect({ failureCode: s.failureCode, userMessage: s.userMessage, errorMessage: s.errorMessage, mentionsSent: /sent/i.test(s.userMessage ?? '') }).toEqual({
      failureCode: 'coins-unavailable',
      userMessage: 'The coins in your wallet could not be loaded. Check your connection and reload the page.',
      errorMessage: 'Failed to load UTXOs: Failed to fetch',
      mentionsSent: false,
    });
  });

  it('INSUFFICIENT: coin too small => no sim, createBid refuses with the price+fee message', async () => {
    const o = new Cat21CreateBidOrchestrator(deps({ getUtxos: async () => [coin('c', 500)] }));
    await o.setWallet(wallet);
    fillInputs(o);
    await flush();
    expect(o.getSnapshot().simulation).toBeNull();
    await expect(o.createBid()).rejects.toThrow(/Insufficient funds for bid/);
  });

  it('disconnect (setWallet(null)) returns to idle and clears the simulation', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet(wallet);
    fillInputs(o);
    await waitFor(o, (s) => s.simulation !== null);
    await o.setWallet(null);
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().simulation).toBeNull();
  });

  it('reset() with no wallet connected returns to idle', () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    o.reset();
    expect(o.getSnapshot().state).toBe('idle');
  });

  it('createBid() drives state:error when the wallet signer is unavailable', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    await o.setWallet(wallet);
    fillInputs(o);
    await waitFor(o, (s) => s.simulation !== null);
    await expect(o.createBid()).rejects.toThrow();
    expect(o.getSnapshot().state).toBe('error');
  });
});

describe('Cat21CreateBidOrchestrator wallet re-emission', () => {
  it('a re-emission of the SAME wallet does not reload, so a gated control is not torn out', async () => {
    // WalletService's subject pushes the same wallet again on every
    // onAccountChange. Re-running the load drops the orchestrator back through
    // loading-utxos, a control gated on that state leaves the DOM for a frame,
    // and a click landing there is lost.
    let fetches = 0;
    const states: string[] = [];
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => { fetches++; return [coin('c', 100_000)]; } }),
    );
    o.subscribe((s) => states.push(s.state));
    await o.setWallet(wallet);
    await o.setWallet({ ...wallet });
    await o.setWallet({ ...wallet });

    expect(fetches).toBe(1);
    expect(states.filter((s) => s === 'loading-utxos')).toHaveLength(1);
  });

  it('refreshUtxos re-reads for the SAME wallet, which setWallet no longer does', async () => {
    let fetches = 0;
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => { fetches++; return [coin('c', 100_000)]; } }),
    );
    await o.setWallet(wallet);
    await o.refreshUtxos();
    expect(fetches).toBe(2);
  });

  it('a wallet differing in ONE field is a different wallet', async () => {
    // The old guard compared a single address, so a change in any other field
    // read as a re-emission and the flow kept the previous wallet's coins.
    let fetches = 0;
    const o = new Cat21CreateBidOrchestrator(
      deps({ getUtxos: async () => { fetches++; return [coin('c', 100_000)]; } }),
    );
    await o.setWallet(wallet);
    await o.setWallet({ ...wallet, paymentPublicKey: wallet.paymentPublicKey.replace(/.$/, '0') });
    expect(fetches).toBe(2);
  });
});

describe('setSelectedFundingUtxo is free when the selection does not change', () => {
  it('a consumer re-driving it from a snapshot stream does NOT loop', async () => {
    // The setter recomputes, so a consumer tap that reconciles its selection
    // on every emission would patch, emit, re-enter and never settle. Measured
    // on the mint orchestrator at 800+ emissions per second before the guard
    // existed, with the symptom a funding picker that never rendered.
    const o = new Cat21CreateBidOrchestrator(deps());
    let emissions = 0;
    o.subscribe(() => {
      emissions++;
      if (emissions < 200) o.setSelectedFundingUtxo(o.getSnapshot().selectedFundingUtxo);
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(emissions).toBeLessThan(50);
  });
});

describe('Cat21CreateBidOrchestrator: the fee rate survives a wallet connect', () => {
  it('a fee rate set before connect is still set after it', async () => {
    const o = new Cat21CreateBidOrchestrator(deps());
    o.setFeeRate(10);
    await o.setWallet(wallet);
    expect(o.getSnapshot().feeRate).toBe(10);
  });
});

describe('Cat21CreateBidOrchestrator snapshot: what the buyer\'s coin pays over the rate', () => {
  it('carries the same figure as that coin\'s candidateFees row, for a coin with change and one that folds it', async () => {
    const run = async (value: number) => {
      const c = coin('c', value);
      const o = new Cat21CreateBidOrchestrator(deps({ getUtxos: async () => [c] }));
      await o.setWallet(wallet);
      fillInputs(o);
      const s = await waitFor(o, (x) => x.simulation !== null);
      const row = s.candidateFees.find((f) => outpointKey(f) === outpointKey(c));
      return { snapshot: s.simulation?.absorbedSubDustSats, row: row?.absorbedSubDustSats, change: s.simulation?.changeSats };
    };
    const roomy = await run(100_000);
    const folds = await run(100_000 - (roomy.change ?? 0) + changeDustFloor(PAYMENT_ADDR) - 1);
    expect({ roomy, foldMatches: folds.snapshot === folds.row, foldPositive: (folds.snapshot ?? 0) > 0, foldChange: folds.change })
      .toEqual({ roomy: { snapshot: 0, row: 0, change: roomy.change }, foldMatches: true, foldPositive: true, foldChange: 0 });
  });
});
