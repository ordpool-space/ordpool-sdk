import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { keepNumbersOnOneLine } from '../format/mempool-format.js';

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
import { changeDustFloor } from '../cat21-script/address-format.js';
import { outpointKey } from '../cat21-fee/candidate-fees.js';
import { oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { parseCatId, normalizeInscriptionId, type CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

// Node unit test. Real keys so buildTransfer actually builds a
// PSBT. Pins the framework-agnostic transfer orchestration: state machine,
// safe-auto funding pick (cat preserved, funding covers only the fee), and
// transfer()'s pre-signing guards. Signer happy-path needs a browser wallet
// provider → covered by the wallet-matrix e2e.

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
/** Someone else's address (the generator point's x-only key): what goes there leaves the wallet. */
const FOREIGN_ADDR = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;

const wallet: TransferWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  ordinalsPublicKey: ORDINALS_XONLY,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};

const cat: Cat21Holding = { catNumber: 42, catId: 'a'.repeat(64), txid: 'a'.repeat(64), vout: 0, value: 546 };

const coin = (id: string, value: number): TxnOutput => ({
  txid: id.repeat(64).slice(0, 64),
  vout: 0,
  status: { confirmed: true },
  value,
});

const SAME_SAT_SET = {
  indexed: true,
  assets: [
    { kind: 'cat' as const, catId: parseCatId('a'.repeat(64)), number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
    { kind: 'inscription' as const, inscriptionId: normalizeInscriptionId('c'.repeat(64) + 'i0'), number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
  ],
  runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false,
};
const deps = (over: Partial<TransferOrchestratorDeps> = {}): TransferOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  history: null,
  catUtxoContent: oneCatUtxoPort,
  getUtxos: async () => [coin('c', 100_000)],
  scan: { classify: async () => 'clean' },
  broadcast: async () => 'broadcast-txid',
  txStatus: async () => 'missing',
  network: Network.Mainnet,
  ...over,
});

function waitFor(o: Cat21TransferOrchestrator, pred: (s: TransferSnapshot) => boolean): Promise<TransferSnapshot> {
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

describe('Cat21TransferOrchestrator (framework-agnostic)', () => {
  it('starts idle', () => {
    expect(new Cat21TransferOrchestrator(deps()).getSnapshot().state).toBe('idle');
  });

  it('setWallet fetches UTXOs and reaches ready', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    expect(o.getSnapshot().state).toBe('ready');
  });

  it('AUTO: clean coin + cat + recipient => a simulation with a positive fee, cat preserved', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    const s = await waitFor(o, (s) => s.simulation !== null);
    expect(s.fundingRecommendation.status).toBe('auto');
    expect(s.simulation?.feeSats).toBeGreaterThan(0);
    expect(s.simulation?.fundingUtxo.txid).toBe(coin('c', 100_000).txid);
    // The vsize the fee is priced on: change is emitted, so at 10 sat/vB the fee is exactly 10 x vsize.
    expect({ fee: s.simulation?.feeSats, tenTimesVsize: 10 * (s.simulation?.vsize ?? 0) })
      .toEqual({ fee: s.simulation?.feeSats, tenTimesVsize: s.simulation?.feeSats });
  });

  describe('a rare sat on the cat\'s coin that comes back as change', () => {
    const LINE = keepNumbersOnOneLine('The rare sat from block 2016 is not lost: it stays yours.');
    const page = async (also: number[]) => {
      const o = new Cat21TransferOrchestrator(deps({
        catUtxoContent: {
          inspectCatUtxo: async (outpoint) => ({
            ...await oneCatUtxoPort.inspectCatUtxo(outpoint),
            rareSats: [{ sat: '6000', offset: 5_000, block: 2016, kind: 'rare' as const }, ...also.map((offset) => ({ sat: String(offset), offset, block: 51, kind: 'uncommon' as const }))],
          }),
        },
      }));
      await o.setWallet(wallet);
      o.setCatUtxo({ ...cat, value: 9_000 });
      o.setRecipientAddress(FOREIGN_ADDR);
      o.setTargetPostageSats(546);
      o.setFeeRate(10);
      return o;
    };
    const told = ({ landingInfo, landingInfoDetails, assetConsentRequest }: TransferSnapshot) =>
      ({ landingInfo, details: landingInfoDetails.map((d) => d.text), asked: assetConsentRequest?.items.map((i) => i.id) ?? [] });

    it('the page is told in one line and asks nothing; a reset takes the line off', async () => {
      const o = await page([]);
      expect(told(await waitFor(o, (s) => s.simulation !== null))).toEqual({ landingInfo: [LINE], details: [LINE], asked: [] });
      o.reset();
      expect(told(o.getSnapshot())).toEqual({ landingInfo: [], details: [], asked: [] });
    });

    it('beside one that goes to the recipient the line stands with the request, before and after the checkbox', async () => {
      const o = await page([100]);
      const s = await waitFor(o, (x) => x.assetConsentRequest !== null);
      expect(told(s)).toEqual({ landingInfo: [LINE], details: [LINE], asked: ['100'] });
      o.setAssetConsents([{ token: s.assetConsentRequest!.token }]);
      expect(told(await waitFor(o, (x) => x.simulation !== null))).toEqual({ landingInfo: [LINE], details: [LINE], asked: ['100'] });
    });
  });

  it('recommendation candidates are lifted to TxnOutput — carry status + the scan bucket (picker-ready)', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.fundingRecommendation.candidates.length > 0);
    const c = s.fundingRecommendation.candidates[0];
    expect(c.status).toEqual({ confirmed: true }); // from the source TxnOutput (a picker reads this)
    expect(c.bucket).toBeDefined();                // scan annotation preserved
  });

  it('EXPERT-REQUIRED: only an asset coin => no simulation, transfer() refuses', async () => {
    const o = new Cat21TransferOrchestrator(
      deps({ getUtxos: async () => [coin('d', 100_000)], scan: { classify: async () => 'has-assets' } }),
    );
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    const s = await waitFor(o, (s) => s.fundingRecommendation.status === 'expert-required');
    expect(s.simulation).toBeNull();
    await expect(o.transfer()).rejects.toThrow(/Select a funding UTXO/);
  });

  it('ASSET-NOTICE: a proceed state carries its simulation, so a page can render the summary', async () => {
    // On a separate-address wallet a dirty-only pool NOTICES and proceeds: the
    // plan is built and the coin is chosen. Withholding the summary would leave
    // a consumer with a buildable transaction it cannot render, which on screen
    // is a disabled control with nothing explaining it.
    const o = new Cat21TransferOrchestrator(
      deps({
        getUtxos: async () => [coin('d', 100_000)],
        // Named: only a coin whose assets the scan names stands behind a notice.
        scan: { classify: async () => ({ verdict: 'has-assets' as const, assets: { inscriptionIds: ['abc123i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false} }) },
        fundingTopology: 'separate-payment-address',
      }),
    );
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    const s = await waitFor(o, (s) => s.fundingRecommendation.status === 'asset-notice');
    expect(s.simulation?.feeSats).toBeGreaterThan(0);
    expect(s.simulation?.fundingUtxo.txid).toBe(coin('d', 100_000).txid);
  });

  it('transfer() guards: no wallet / no cat / no recipient / no feeRate', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await expect(o.transfer()).rejects.toThrow('No wallet connected');
    await o.setWallet(wallet);
    await expect(o.transfer()).rejects.toThrow('No cat selected');
    o.setCatUtxo(cat);
    await expect(o.transfer()).rejects.toThrow('No recipient address');
    o.setRecipientAddress(ORDINALS_ADDR);
    await expect(o.transfer()).rejects.toThrow('No fee rate set');
  });

  it('subscribe fires immediately then on change; unsubscribe stops it', async () => {
    const o = new Cat21TransferOrchestrator(deps());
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

  it('getUtxos rejection => state error with the load message, cleared sim', async () => {
    const o = new Cat21TransferOrchestrator(
      deps({ getUtxos: async () => { throw new Error('electrs 502'); } }),
    );
    await o.setWallet(wallet);
    expect(o.getSnapshot().state).toBe('error');
    expect(o.getSnapshot().errorMessage).toBe('Failed to load UTXOs: electrs 502');
    expect(o.getSnapshot().simulation).toBeNull();
  });

  // A coin load that fails is not a failed transaction: nothing was signed or
  // sent, so the sentence must not say so, even for a fetch error whose text
  // reads like a broadcast that may have gone out.
  it('getUtxos rejection => coins-unavailable, a sentence about the coins, the raw text kept', async () => {
    const o = new Cat21TransferOrchestrator(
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

  it('a failed recompute reports the reason AND reaches state error', async () => {
    // Without both halves the page renders "not enough Bitcoin, add funds" for
    // a code or network fault, and the user tops up an address that was never
    // the problem. The message alone is unreachable: consumers gate on state.
    // A scan that throws is NOT this case: selectFunding turns that into a
    // `failed` bucket, which is a coin state rather than a crash. The recompute
    // throws when the BUILDER cannot work from the params at all, which is what
    // a wrong-network address looks like.
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet({ ...wallet, paymentAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' });
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    const s = o.getSnapshot();
    // Pricing failed before anything was signed: its own sentence, never "not sent".
    expect({ failureCode: s.failureCode, userMessage: s.userMessage }).toEqual({
      failureCode: 'preview-failed',
      userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.',
    });
    expect(s.errorMessage).toMatch(/Could not price the funding coins/);
    // The builder's own words travel, not a generic placeholder.
    expect(s.errorMessage).toMatch(/Unknown letter/);
    expect(s.state).toBe('error');
    expect(s.simulation).toBeNull();
  });

  it('the snapshot names everything on the cat\'s sat before the click (a cat and an ord inscription on the same sat)', async () => {
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    const s = o.getSnapshot();
    expect(s.simulation).not.toBeNull();
    expect(s.catUtxoContent?.assets).toEqual(SAME_SAT_SET.assets);
  });

  it('a cat UTXO that also carries runes ends the preview in state error, the sentence naming the runes', async () => {
    const o = new Cat21TransferOrchestrator(deps({
      catUtxoContent: {
        inspectCatUtxo: async () => ({ indexed: true, assets: [{ kind: 'cat', catId: parseCatId('a'.repeat(64)), number: 1, satpoint: satpointOf(1), sat: 1 }], runeNames: ['UNCOMMON•GOODS'], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}),
      },
    }));
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(FOREIGN_ADDR);
    o.setFeeRate(10);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    const s = o.getSnapshot();
    expect({ state: s.state, failureCode: s.failureCode, userMessage: s.userMessage, simulation: s.simulation }).toEqual({
      state: 'error',
      failureCode: 'cat-utxo-refused',
      userMessage: `This coin also carries Rune UNCOMMON•GOODS (amount unknown). Moving it would move the rune too.`,
      simulation: null,
    });
  });

  it('INSUFFICIENT: coin too small => no sim, transfer() refuses with the fee-rate message', async () => {
    const o = new Cat21TransferOrchestrator(deps({ getUtxos: async () => [coin('c', 300)] }));
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await flush();
    expect(o.getSnapshot().simulation).toBeNull();
    expect(o.getSnapshot().fundingRecommendation.status).toBe('insufficient');
    await expect(o.transfer()).rejects.toThrow(/Insufficient funds for transfer/);
  });

  it('disconnect (setWallet(null)) returns to idle and clears the simulation', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await waitFor(o, (s) => s.simulation !== null);
    await o.setWallet(null);
    expect(o.getSnapshot().state).toBe('idle');
    expect(o.getSnapshot().simulation).toBeNull();
  });

  it('reset() with no wallet connected returns to idle', () => {
    const o = new Cat21TransferOrchestrator(deps());
    o.reset();
    expect(o.getSnapshot().state).toBe('idle');
  });

  it('transfer() drives state:error when the wallet signer is unavailable', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await waitFor(o, (s) => s.simulation !== null);
    await expect(o.transfer()).rejects.toThrow();
    expect(o.getSnapshot().state).toBe('error');
  });

  it('race: a stale recompute never overwrites a newer snapshot (seq guard)', async () => {
    // Gate scan.classify so recomputes can be resolved out of order.
    const gates: Array<(v: 'clean' | 'has-assets') => void> = [];
    const scan = { classify: () => new Promise<'clean' | 'has-assets'>((res) => { gates.push(res); }) };
    const o = new Cat21TransferOrchestrator(deps({ scan }));
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(5);   // recompute A -> gates[0], once its check has started
    for (let i = 0; i < 50 && gates.length < 1; i++) await flush();
    o.setFeeRate(50);  // recompute B (newer) -> gates[1]
    for (let i = 0; i < 50 && gates.length < 2; i++) await flush();
    expect(gates.length).toBe(2);
    gates[1]('has-assets'); // resolve the NEWER run first => expert-required, sim null
    await flush();
    gates[0]('clean');      // resolve the STALE run last => would set auto/non-null if unguarded
    await flush();
    // The newer run (B) must win regardless of resolution order.
    expect(o.getSnapshot().fundingRecommendation.status).toBe('expert-required');
    expect(o.getSnapshot().simulation).toBeNull();
  });
});

describe('Cat21TransferOrchestrator.setTargetPostageSats (GROW / SHRINK / PRESERVE)', () => {
  it('PRESERVE default: no target set => simulation catOutputSats equals the incoming cat value', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.simulation !== null);
    expect(s.targetPostageSats).toBeNull();
    expect(s.simulation?.catOutputSats).toBe(546);
  });

  it('GROW: setTargetPostageSats(10_000) => output 0 is padded to exactly 10 000 sats', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await waitFor(o, (x) => x.simulation !== null);
    o.setTargetPostageSats(10_000);
    const s = await waitFor(o, (x) => x.simulation?.catOutputSats === 10_000);
    expect(s.targetPostageSats).toBe(10_000);
    expect(s.simulation?.catOutputSats).toBe(10_000);
  });

  it('setTargetPostageSats(null) restores PRESERVE (re-simulates back to the incoming value)', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await waitFor(o, (x) => x.simulation !== null);
    o.setTargetPostageSats(10_000);
    await waitFor(o, (x) => x.simulation?.catOutputSats === 10_000);
    o.setTargetPostageSats(null);
    const s = await waitFor(o, (x) => x.simulation?.catOutputSats === 546);
    expect(s.targetPostageSats).toBeNull();
  });

  it('rejects a non-positive target (snapshot unchanged)', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    await o.setWallet(wallet);
    o.setTargetPostageSats(0);
    o.setTargetPostageSats(-5);
    expect(o.getSnapshot().targetPostageSats).toBeNull();
  });
});

describe('Cat21TransferOrchestrator wallet re-emission', () => {
  it('a re-emission of the SAME wallet does not reload, so a gated control is not torn out', async () => {
    // WalletService's subject pushes the same wallet again on every
    // onAccountChange. Re-running the load drops the orchestrator back through
    // loading-utxos, a control gated on that state leaves the DOM for a frame,
    // and a click landing there is lost.
    let fetches = 0;
    const states: string[] = [];
    const o = new Cat21TransferOrchestrator(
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
    const o = new Cat21TransferOrchestrator(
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
    const o = new Cat21TransferOrchestrator(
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
    const o = new Cat21TransferOrchestrator(deps());
    let emissions = 0;
    o.subscribe(() => {
      emissions++;
      if (emissions < 200) o.setSelectedFundingUtxo(o.getSnapshot().selectedFundingUtxo);
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(emissions).toBeLessThan(50);
  });
});

describe('Cat21TransferOrchestrator: the cat on the coin', () => {
  const OTHER = 'b'.repeat(64);
  const filled = async (catId: string, over: Parameters<typeof deps>[0] = {}) => {
    const o = new Cat21TransferOrchestrator(deps(over));
    await o.setWallet(wallet);
    o.setCatUtxo({ ...cat, catId });
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    return { o, settled: await waitFor(o, (s) => s.previewUpToDate && (s.simulation !== null || s.state === 'error')) };
  };

  it('a coin without the chosen cat: no preview, the sentence names the cat', async () => {
    const { settled } = await filled(OTHER);
    expect({ simulation: settled.simulation, code: settled.failureCode, userMessage: settled.userMessage })
      .toEqual({ simulation: null, code: 'cat-utxo-refused', userMessage: `This coin does not carry the cat minted in ${OTHER}.` });
  });

  it('the coin is read again before the signature: another cat on it now stops the transfer', async () => {
    let catId = cat.catId;
    const inspectCatUtxo = async (outpoint: string) => {
      const read = await oneCatUtxoPort.inspectCatUtxo(outpoint);
      return { ...read, assets: read.assets.map((a) => (a.kind === 'cat' ? { ...a, catId: parseCatId(catId) } : a)) };
    };
    const { o, settled } = await filled(cat.catId, { catUtxoContent: { inspectCatUtxo } });
    expect(settled.simulation).not.toBeNull();
    catId = OTHER;
    await expect(o.transfer()).rejects.toMatchObject({ reason: 'not-on-input', catIds: [cat.catId] });
  });

  it('two cats on two sats: the form asks about the one not chosen, and an inscription that joins it after the confirmation stops the transfer', async () => {
    const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
    let joined = false;
    const inspectCatUtxo = async (outpoint: string): Promise<CatUtxoContent> => ({
      ...await oneCatUtxoPort.inspectCatUtxo(outpoint),
      assets: [
        { kind: 'cat', catId: parseCatId(OTHER), number: null, satpoint: `${outpoint}:0`, sat: null },
        { kind: 'cat', catId: parseCatId(cat.catId), number: null, satpoint: `${outpoint}:100`, sat: null },
        ...(joined ? [{ kind: 'inscription' as const, inscriptionId: INSC, number: null, satpoint: `${outpoint}:0`, sat: null }] : []),
      ],
    });
    const o = new Cat21TransferOrchestrator(deps({ catUtxoContent: { inspectCatUtxo } }));
    await o.setWallet(wallet);
    o.setCatUtxo(cat);
    o.setRecipientAddress(FOREIGN_ADDR);
    o.setFeeRate(10);
    const asked = await waitFor(o, (s) => s.assetConsentRequest !== null);
    expect(asked.assetConsentRequest?.items.map((i) => i.id)).toEqual([OTHER]);
    o.setAssetConsents([{ token: asked.assetConsentRequest?.token ?? '' }]);
    await waitFor(o, (s) => s.previewUpToDate && s.assetConsentGiven && s.simulation !== null);
    joined = true;
    await expect(o.transfer()).rejects.toMatchObject({ code: 'asset-consent-stale', consentRequest: { items: [{ id: OTHER }, { id: INSC }] } });
  });
});

describe('Cat21TransferOrchestrator: the fee rate survives a wallet connect', () => {
  it('a fee rate set before connect is still set after it', async () => {
    const o = new Cat21TransferOrchestrator(deps());
    o.setFeeRate(10);
    await o.setWallet(wallet);
    expect(o.getSnapshot().feeRate).toBe(10);
  });
});

describe('Cat21TransferOrchestrator snapshot: what the spent coin pays over the rate', () => {
  it('carries the same figure as that coin\'s candidateFees row, for a coin with change and one that folds it', async () => {
    const run = async (value: number) => {
      const c = coin('c', value);
      const o = new Cat21TransferOrchestrator(deps({ getUtxos: async () => [c] }));
      await o.setWallet(wallet);
      o.setCatUtxo(cat);
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(10);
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
