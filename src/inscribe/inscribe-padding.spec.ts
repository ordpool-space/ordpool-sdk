/**
 * Sourcing the second coin that pads a chosen sat's alignment output: the pure
 * pick, and the orchestrator doing it on the consumer's behalf. The live proof
 * that a padded commit actually confirms is in
 * e2e/regtest/inscribe-padding-source.spec.ts.
 */

import { shortenIdentifier } from '../format/short-id.js';
import { sentenceWithFiat } from '../format/amount-sentence.js';
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { selectPaddingUtxo } from './padding-utxo.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import {
  InscribeContent,
  InscribeMintOrchestrator,
  InscribeOrchestratorDeps,
  InscribeSnapshot,
  InscribeWalletContext,
} from './inscribe-mint-orchestrator.js';
import { scanWithParents } from '../testing/parent-scan.js';
import type { UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { OUTPOINT_SPENT_SENTENCES } from '../cat21-core/cat-utxo-content.js';
import { nothingOnCoinPort, unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';


const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;

const satKey = schnorr.utils.randomPrivateKey();
const satXonly = schnorr.getPublicKey(satKey);
const satTr = btc.p2tr(satXonly, undefined, btc.NETWORK, true);
/** Taproot dust floor is 330, so a sat 100 in is 230 short. */
const SAT_OFFSET = 100;
const SHORTFALL = 230;

const wallet: InscribeWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: satTr.address!,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};

const coin = (label: string, value: number): TxnOutput => ({
  txid: label.repeat(64).slice(0, 64),
  vout: 0,
  status: { confirmed: true },
  value,
});

const satSource = {
  txid: '5'.repeat(64), vout: 0, value: 9_000,
  scriptPubKey: satTr.script, tapInternalKey: satXonly,
  address: satTr.address!, offset: SAT_OFFSET,
};

const content = (over: Partial<InscribeContent> = {}): InscribeContent => ({
  source: { kind: 'file', body: new TextEncoder().encode('pad me'), contentType: 'text/plain' },
  satTarget: { kind: 'in-utxo', utxo: satSource, offset: SAT_OFFSET },
  ...over,
});

function waitFor(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

/**
 * One turn of the event loop. No preview here waits for a clock or a server,
 * so by the next turn it has taken every step it can take, however slow the
 * machine is: what is not ready then waits for something that does not come.
 */
const turn = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

function snapshotOf(o: InscribeMintOrchestrator): InscribeSnapshot {
  let snap: InscribeSnapshot | null = null;
  o.subscribe((s) => { snap = s; })();
  if (snap === null) throw new Error('the orchestrator told a new listener nothing');
  return snap;
}

describe('selectPaddingUtxo', () => {
  const coins = [coin('a', 100_000), coin('b', 400), coin('c', 250), coin('d', 20)];

  it('a sat needing no padding selects nothing', () => {
    expect(selectPaddingUtxo(coins, { satOffset: 0, paddingAddress: satTr.address! }))
      .toEqual({ kind: 'not-needed' });
    expect(selectPaddingUtxo(coins, { satOffset: 330, paddingAddress: satTr.address! }))
      .toEqual({ kind: 'not-needed' });
  });

  it('takes the smallest coin that covers the shortfall, leaving the big ones alone', () => {
    const picked = selectPaddingUtxo(coins, { satOffset: SAT_OFFSET, paddingAddress: satTr.address! });
    expect(picked).toEqual({ kind: 'selected', utxo: coin('c', 250), shortfallSats: SHORTFALL });
  });

  it('a coin worth exactly the shortfall covers it', () => {
    const exact = [coin('e', SHORTFALL)];
    expect(selectPaddingUtxo(exact, { satOffset: SAT_OFFSET, paddingAddress: satTr.address! }))
      .toEqual({ kind: 'selected', utxo: coin('e', SHORTFALL), shortfallSats: SHORTFALL });
  });

  it('never picks a coin the transaction already spends', () => {
    const picked = selectPaddingUtxo(coins, {
      satOffset: SAT_OFFSET,
      paddingAddress: satTr.address!,
      excludeOutpoints: [`${coin('c', 250).txid}:0`],
    });
    expect(picked).toEqual({ kind: 'selected', utxo: coin('b', 400), shortfallSats: SHORTFALL });
  });

  it('says what it is short of when nothing covers it', () => {
    expect(selectPaddingUtxo([coin('d', 20), coin('f', 99)], {
      satOffset: SAT_OFFSET, paddingAddress: satTr.address!,
    })).toEqual({ kind: 'none-covers', shortfallSats: SHORTFALL, largestAvailableSats: 99 });

    expect(selectPaddingUtxo([], { satOffset: SAT_OFFSET, paddingAddress: satTr.address! }))
      .toEqual({ kind: 'none-covers', shortfallSats: SHORTFALL, largestAvailableSats: 0 });
  });

  it('the floor is the padding address\'s own', () => {
    // A P2WPKH padding address has a 294 floor, so the same sat is 194 short.
    const picked = selectPaddingUtxo(coins, { satOffset: SAT_OFFSET, paddingAddress: PAYMENT_ADDR });
    expect(picked).toEqual({ kind: 'selected', utxo: coin('c', 250), shortfallSats: 194 });
  });
});

describe('InscribeMintOrchestrator: sourcing the padding coin', () => {
  const deps = (over: Partial<InscribeOrchestratorDeps> = {}): InscribeOrchestratorDeps => ({
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => [coin('a', 100_000), coin('c', 250)],
    scan: { classify: async () => 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
    ...over,
  });

  async function settle(o: InscribeMintOrchestrator, c: InscribeContent) {
    await o.setWallet(wallet);
    o.setContent(c);
    o.setFeeRate(10);
    return waitFor(o, (s) => s.errorMessage !== null || s.padding !== null
      || (s.simulations.length > 0 && s.simulations[0].simulation !== null));
  }

  it('sources a clean coin itself, so a sub-dust sat can be inscribed', async () => {
    const o = new InscribeMintOrchestrator(deps());
    const s = await settle(o, content());
    expect(s.errorMessage).toBeNull();
    expect(s.padding).toEqual({ utxo: coin('c', 250), shortfallSats: SHORTFALL, automatic: true });
  });

  it('reads the OBJECT verdict too, the shape UtxoContentScanner.classify returns', async () => {
    const o = new InscribeMintOrchestrator(deps({
      scan: { classify: async () => ({ verdict: 'clean' as const }) },
    }));
    const s = await settle(o, content());
    expect(s.errorMessage).toBeNull();
    expect(s.padding).toEqual({ utxo: coin('c', 250), shortfallSats: SHORTFALL, automatic: true });
  });

  it('an object has-assets verdict on the closest fit pads with the next clean coin', async () => {
    const assetCoin = coin('c', 250);
    const cleanSpare = coin('e', 600);
    const o = new InscribeMintOrchestrator(deps({
      getUtxos: async () => [coin('a', 100_000), assetCoin, cleanSpare],
      scan: {
        classify: async (outpoint: string) => outpoint.startsWith(assetCoin.txid)
          ? ({ verdict: 'has-assets' as const, assets: { inscriptionIds: ['abc123i0'], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false} })
          : ({ verdict: 'clean' as const }),
      },
    }));
    const s = await settle(o, content());
    expect(s.padding).toEqual({ utxo: cleanSpare, shortfallSats: SHORTFALL, automatic: true });
  });

  it('checks at most five coins at once for the padding', async () => {
    let running = 0;
    let peak = 0;
    const o = new InscribeMintOrchestrator(deps({
      getUtxos: async () => [coin('a', 100_000), ...['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((id) => coin(id, 250))],
      scan: {
        classify: async () => {
          peak = Math.max(peak, ++running);
          await new Promise((r) => setTimeout(r, 1));
          running--;
          return 'clean';
        },
      },
    }));
    const s = await settle(o, content());
    expect({ padding: s.padding?.utxo.value, peak }).toEqual({ padding: 250, peak: 5 });
  });

  it('a check that failed is asked again at the next change, and the coin is used once it is clean', async () => {
    let isBack = false;
    const o = new InscribeMintOrchestrator(deps({
      scan: {
        classify: async () => {
          if (!isBack) throw new Error('the index is away');
          return 'clean';
        },
      },
    }));
    const failed = await settle(o, content());
    expect([failed.padding, failed.errorMessage]).toEqual([null, expect.stringContaining('no spendable coin covers it')]);
    isBack = true;
    o.setFeeRate(11);
    await turn();
    const s = snapshotOf(o);
    expect([s.previewUpToDate, s.padding]).toEqual([true, { utxo: coin('c', 250), shortfallSats: SHORTFALL, automatic: true }]);
  });

  describe('a preview that is overtaken while its checks are open', () => {
    const TEN = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((id) => coin(id, 250));
    /** Overtakes a preview by `change` and then refuses its open checks: the newer snapshot, the one after that, and how many coins were asked about in between. */
    async function overtake(change: (o: InscribeMintOrchestrator) => void) {
      const held: Array<(why: Error) => void> = [];
      let isHeld = true;
      let asked = 0;
      const o = new InscribeMintOrchestrator(deps({
        getUtxos: async () => [coin('a', 100_000), ...TEN],
        scan: {
          classify: () => {
            asked++;
            return isHeld ? new Promise((_resolve, reject) => { held.push(reject); }) : Promise.resolve('clean' as const);
          },
        },
      }));
      await o.setWallet(wallet);
      o.setContent(content());
      o.setFeeRate(10);
      await turn();
      expect({ held: held.length, previewUpToDate: snapshotOf(o).previewUpToDate }).toEqual({ held: 5, previewUpToDate: false });
      isHeld = false;
      change(o);
      await turn();
      const newer = snapshotOf(o);
      if (!newer.previewUpToDate) {
        throw new Error(`the newer preview is not ready while ${held.length} checks of the overtaken one are open; it asked about ${asked - held.length} coins itself`);
      }
      const before = asked;
      held.forEach((refuse) => refuse(new Error('the index refused')));
      await turn();
      return { newer, after: snapshotOf(o), more: asked - before };
    }

    it('asks about no further coin', async () => {
      const { newer, after, more } = await overtake((o) => o.setFeeRate(11));
      expect({ more, padding: newer.padding?.utxo.value, after }).toEqual({ more: 0, padding: 250, after: newer });
    });

    it('leaves the coin alone that was chosen meanwhile', async () => {
      const { newer, after } = await overtake((o) => o.setContent({ ...content(), paddingUtxo: TEN[3] }));
      expect(newer.padding).toEqual({ utxo: TEN[3], shortfallSats: SHORTFALL, automatic: false });
      expect(after).toEqual(newer);
    });
  });

  it('never offers the padding coin as funding as well', async () => {
    const o = new InscribeMintOrchestrator(deps());
    await settle(o, content());
    const s = await waitFor(o, (x) => x.simulations.length > 0);
    const bid = s.simulations.map((row) => row.utxo.txid);
    expect(bid).toEqual([coin('a', 100_000).txid]);
    expect(s.fundingRecommendation.candidates.map((c) => c.txid)).not.toContain(coin('c', 250).txid);
  });

  it('will not spend a coin carrying assets as padding, even when it is the closest fit', async () => {
    const assetCoin = coin('c', 250);   // the best fit, but it carries assets
    const cleanSpare = coin('e', 600);  // the next one up, and clean
    const o = new InscribeMintOrchestrator(deps({
      getUtxos: async () => [coin('a', 100_000), assetCoin, cleanSpare],
      scan: { classify: async (outpoint: string) => outpoint.startsWith(assetCoin.txid) ? 'has-assets' : 'clean' },
    }));
    const s = await settle(o, content());
    expect(s.padding).toEqual({ utxo: cleanSpare, shortfallSats: SHORTFALL, automatic: true });
  });

  it('a coin whose scan fails is not spent either', async () => {
    const cleanSpare = coin('e', 600);
    const o = new InscribeMintOrchestrator(deps({
      getUtxos: async () => [coin('a', 100_000), coin('c', 250), cleanSpare],
      scan: {
        classify: async (outpoint: string) => {
          if (outpoint.startsWith(coin('c', 250).txid)) throw new Error('ord unreachable');
          return 'clean';
        },
      },
    }));
    const s = await settle(o, content());
    expect(s.padding).toEqual({ utxo: cleanSpare, shortfallSats: SHORTFALL, automatic: true });
  });

  it('says what is missing when no coin can pad it', async () => {
    // Nothing here reaches the 230 sats the padding output is short.
    const o = new InscribeMintOrchestrator(deps({ getUtxos: async () => [coin('d', 150), coin('e', 20)] }));
    const s = await settle(o, content());
    // `errorMessage` carries the developer wording, as it does for every
    // recompute-time failure; the person-facing text is on the error's
    // `userMessage`, which a consumer reaches via `inscribeUserMessage`.
    expect(s.errorMessage).toContain('padding input of at least 230 sats');
    expect(s.padding).toBeNull();
    expect(s.simulations).toEqual([]);
  });

  it('a sat needing no padding reports none', async () => {
    const o = new InscribeMintOrchestrator(deps());
    const s = await settle(o, content({
      satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 },
    }));
    expect(s.padding).toBeNull();
    expect(s.errorMessage).toBeNull();
  });

  it('a coin the consumer chose is reported as theirs, not sourced', async () => {
    const chosen = coin('c', 250);
    const o = new InscribeMintOrchestrator(deps());
    const s = await settle(o, content({ paddingUtxo: chosen }));
    expect(s.padding).toEqual({ utxo: chosen, shortfallSats: SHORTFALL, automatic: false });
  });

  it('the padded commit is priced, so the grid is not empty', async () => {
    const o = new InscribeMintOrchestrator(deps());
    await settle(o, content());
    const s = await waitFor(o, (x) => x.simulations.length > 0 && x.simulations[0].simulation !== null);
    expect(s.simulations[0].preview).not.toBeNull();
    expect(s.simulations[0].simulation!.commitVsize).toBeGreaterThan(0);
  });
});

describe('InscribeMintOrchestrator: resolving batch parents by id', () => {
  const entry = { source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } };
  const parentId = `${'ab'.repeat(32)}i0`;

  const run = async (deps: InscribeOrchestratorDeps, w: InscribeWalletContext) => {
    const o = new InscribeMintOrchestrator(deps);
    await o.setWallet(w);
    o.setFeeRate(10);
    o.setBatch({ mode: 'separate-outputs', inscriptions: [entry], parentIds: [parentId] });
    return waitFor(o, (s) => s.errorMessage !== null || s.parents !== null);
  };

  const baseDeps: InscribeOrchestratorDeps = {
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => [coin('a', 100_000)],
    scan: { classify: async () => 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
  };

  it('says so when there is no ord to ask', async () => {
    const s = await run(baseDeps, { ...wallet, ordinalsPublicKey: PAYMENT_PUB });
    expect(s.errorMessage).toContain('ordBaseUrl');
    expect(s.parents).toBeNull();
  });

  it('says so when the wallet gave no ordinals key to spend the parent with', async () => {
    const s = await run({ ...baseDeps, ordBaseUrl: 'https://ord.example' }, wallet);
    expect(s.errorMessage).toContain('ordinalsPublicKey');
    expect(s.parents).toBeNull();
  });

  it('an explicit parents list is used as given, without asking ord', async () => {
    const o = new InscribeMintOrchestrator({ ...baseDeps, catUtxoContent: nothingOnCoinPort, scan: scanWithParents([{ id: parentId, utxo: { txid: 'b'.repeat(64), vout: 0 } }]) });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'separate-outputs',
      inscriptions: [entry],
      parents: [{
        id: parentId,
        utxo: { txid: 'b'.repeat(64), vout: 0, value: 546, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        returnAddress: satTr.address!,
      }],
    });
    const s = await waitFor(o, (x) => x.simulations.length > 0 && x.simulations[0].preview !== null);
    expect(s.errorMessage).toBeNull();
    expect(s.parents).toBeNull();            // nothing was resolved; the list was given
    expect(s.simulations[0].preview!.walletPrompts).toBe(2);
  });
});

describe('InscribeMintOrchestrator: the person-facing failure text', () => {
  const deps: InscribeOrchestratorDeps = {
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => [coin('d', 150), coin('e', 20)],
    scan: { classify: async () => 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
  };

  it('carries the user wording alongside the developer wording', async () => {
    const o = new InscribeMintOrchestrator(deps);
    await o.setWallet(wallet);
    o.setContent(content());
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.errorMessage !== null);

    // The developer string names the internal concept; the user string does not.
    expect(s.errorMessage).toContain('padding input of at least 230 sats');
    expect(s.userMessage).toBe(
      'This sat sits at offset\u00a0100\u00a0in its coin, so it needs a second coin of at least\u00a0230\u00a0sats to go with it, and none of your coins can be used for that.',
    );
    expect(s.userMessage).not.toContain('padding input');
    expect([sentenceWithFiat(s.userMessageParts, { rate: 65_000, currency: 'USD' }), sentenceWithFiat(s.userMessageParts, null)])
      .toEqual([s.userMessage!.replace('230\u00a0sats', '230\u00a0sats\u00a0($0.15)'), s.userMessage]);

    // Another refusal brings its own parts, and none is left after a reset.
    o.setContent({ ...content(), paddingUtxo: coin('c', 100) });
    const small = await waitFor(o, (x) => x.userMessage?.startsWith('The coin you chose') === true);
    expect([small.userMessage, sentenceWithFiat(small.userMessageParts, { rate: 65_000, currency: 'USD' })]).toEqual([
      'The coin you chose to pad with is too small: it needs to hold at least\u00a0230\u00a0sats.',
      'The coin you chose to pad with is too small: it needs to hold at least\u00a0230\u00a0sats\u00a0($0.15).']);
    o.reset();
    expect([o.getSnapshot().userMessage, o.getSnapshot().userMessageParts]).toEqual([null, []]);
  });

  it('a coin load that fails gets the shared coins-unavailable sentence, the developer text kept', async () => {
    const o = new InscribeMintOrchestrator({ ...deps, getUtxos: async () => { throw new Error('electrs down'); } });
    await o.setWallet(wallet);
    const s = o.getSnapshot();
    expect(s.errorMessage).toBe('Failed to load UTXOs: electrs down');
    expect(s.userMessage).toBe('The coins in your wallet could not be loaded. Check your connection and reload the page.');
    expect(s.userMessageParts).toEqual([s.userMessage]);
  });

  it('clears with the error it belongs to', async () => {
    const o = new InscribeMintOrchestrator({ ...deps, getUtxos: async () => [coin('a', 100_000), coin('c', 250)] });
    await o.setWallet(wallet);
    o.setContent(content());
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.padding !== null);
    expect(s.errorMessage).toBeNull();
    expect(s.userMessage).toBeNull();
  });
});

describe('InscribeMintOrchestrator: a superseded recompute', () => {
  it('does not publish a padding coin for content the user already replaced', async () => {
    const paddingCandidate = coin('c', 250);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });

    const o = new InscribeMintOrchestrator({
      openSends: openSendsWithoutNode(),
      catUtxoContent: unreadCatUtxoPort,
      getUtxos: async () => [coin('a', 100_000), paddingCandidate],
      scan: {
        // Only the padding candidate is held up. The funding coin classifies
        // at once, so the newer recompute runs to completion while the older
        // one is still waiting here.
        classify: async (outpoint: string) => {
          if (outpoint.startsWith(paddingCandidate.txid)) await gate;
          return 'clean';
        },
      },
      transport: recordingInscribeTransport(),
      network: Network.Mainnet,
    });
    await o.setWallet(wallet);
    o.setFeeRate(10);

    o.setContent(content());                                     // needs padding
    // Let that recompute run until it is inside the scan, past the guards that
    // would otherwise stop it early; only then does the newer content arrive.
    await new Promise((r) => setTimeout(r, 0));
    o.setContent(content({                                       // supersedes it, needs none
      satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 },
    }));
    const settled = await waitFor(o, (s) => s.simulations.length > 0 && s.simulations[0].simulation !== null);
    expect(settled.padding).toBeNull();

    // The superseded run finishes now. Its answer is for content that is gone.
    release();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(o.getSnapshot().padding).toBeNull();
  });
});

describe('InscribeMintOrchestrator: a defect is not a message for the person', () => {
  const deps: InscribeOrchestratorDeps = {
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => [coin('a', 100_000)],
    scan: { classify: async () => 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
  };

  /** The pre-reshape flat content: no `source`, so reading `source.kind` throws. */
  const malformed = { body: new TextEncoder().encode('x'), contentType: 'text/plain' } as unknown as InscribeContent;

  it('an unexpected throw goes to the error state, so a consumer stops waiting', async () => {
    const o = new InscribeMintOrchestrator(deps);
    await o.setWallet(wallet);
    o.setContent(malformed);
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.errorMessage !== null);

    expect(s.state).toBe('error');
    // The developer text survives for logs and bug reports.
    expect(s.errorMessage).toContain("Cannot read properties of undefined");
    // The person is not shown it.
    expect(s.userMessage).not.toContain('undefined');
    // It is told as a preview that could not be prepared, with its code.
    expect({ code: s.failureCode, userMessage: s.userMessage })
      .toEqual({ code: 'preview-failed', userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.' });
  });

  it('something the person can change still leaves the flow ready for them to change it', async () => {
    const o = new InscribeMintOrchestrator({ ...deps, getUtxos: async () => [coin('d', 150), coin('e', 20)] });
    await o.setWallet(wallet);
    o.setContent(content());        // a sat needing padding no coin can cover
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.errorMessage !== null);

    expect(s.state).toBe('ready');
    expect(s.userMessage).toContain('second coin of at least\u00a0230\u00a0sats');
    expect(s.userMessage).not.toContain('Nothing has been sent');
  });
});

describe('InscribeMintOrchestrator: a coin the inscription already spends never funds it', () => {
  // On a wallet with one address for everything, the coin holding the chosen
  // sat and every parent coin sit in the same list as the funding coins.
  const funding = coin('a', 100_000);
  const satCoin: TxnOutput = { txid: satSource.txid, vout: satSource.vout, value: satSource.value, status: { confirmed: true } };
  const deps = (utxos: TxnOutput[]): InscribeOrchestratorDeps => ({
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => utxos,
    scan: { classify: async () => 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
  });

  it('the coin holding the chosen sat is no funding row and no candidate', async () => {
    const o = new InscribeMintOrchestrator(deps([{ ...satCoin, value: 200_000 }, funding]));
    await o.setWallet(wallet);
    o.setContent(content({ satTarget: { kind: 'in-utxo', utxo: { ...satSource, value: 200_000, offset: 0 }, offset: 0 } }));
    o.setFeeRate(10);
    const s = await waitFor(o, (x) => x.errorMessage !== null || x.fundingRecommendation.candidates.length > 0);
    expect(s.errorMessage).toBeNull();
    expect(s.simulations.map((row) => row.utxo.txid)).toEqual([funding.txid]);
    expect(s.fundingRecommendation.candidates.map((c) => c.txid)).toEqual([funding.txid]);
  });

  it('a parent coin is no funding row and no candidate of the batch', async () => {
    const parentCoin = coin('b', 200_000);
    const o = new InscribeMintOrchestrator({ ...deps([parentCoin, funding]), catUtxoContent: nothingOnCoinPort, scan: scanWithParents([{ id: `${'ab'.repeat(32)}i0`, utxo: { txid: parentCoin.txid, vout: 0 } }]) });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'separate-outputs',
      inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } }],
      parents: [{
        id: `${'ab'.repeat(32)}i0`,
        utxo: { txid: parentCoin.txid, vout: 0, value: parentCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        returnAddress: satTr.address!,
      }],
    });
    const s = await waitFor(o, (x) => x.errorMessage !== null || x.fundingRecommendation.candidates.length > 0);
    expect(s.errorMessage).toBeNull();
    expect(s.simulations.map((row) => row.utxo.txid)).toEqual([funding.txid]);
    expect(s.fundingRecommendation.candidates.map((c) => c.txid)).toEqual([funding.txid]);
  });

  it('a satpoint coin is no funding row and no candidate of the batch', async () => {
    const satpointCoin = coin('d', 200_000);
    const o = new InscribeMintOrchestrator(deps([satpointCoin, funding]));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'satpoints',
      inscriptions: [{
        source: { kind: 'file' as const, body: new TextEncoder().encode('on a sat'), contentType: 'text/plain' },
        satpoint: { txid: satpointCoin.txid, vout: 0, value: satpointCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        destination: satTr.address!,
      }],
    });
    const s = await waitFor(o, (x) => x.errorMessage !== null || x.fundingRecommendation.candidates.length > 0);
    expect(s.errorMessage).toBeNull();
    expect(s.simulations.map((row) => row.utxo.txid)).toEqual([funding.txid]);
    expect(s.fundingRecommendation.candidates.map((c) => c.txid)).toEqual([funding.txid]);
  });
});

describe('InscribeMintOrchestrator: a coin the inscription spends for its own sake carries nothing else', () => {
  const funding = coin('a', 100_000);
  const detail = (over: Partial<UtxoAssetDetail>): UtxoClassification => ({ verdict: 'has-assets', assets: {
    inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, ...over,
  } });
  const depsAnswering = (answers: Record<string, UtxoClassification>): InscribeOrchestratorDeps => ({
    openSends: openSendsWithoutNode(),
    catUtxoContent: unreadCatUtxoPort,
    getUtxos: async () => [funding],
    scan: { classify: async (outpoint) => answers[outpoint] ?? 'clean' },
    transport: recordingInscribeTransport(),
    network: Network.Mainnet,
  });
  const failed = (o: InscribeMintOrchestrator) => waitFor(o, (x) => x.userMessage !== null || x.simulations.length > 0);
  /** Someone else's address (the generator point's x-only key): an inscription sent there takes what rides on its sat along. */
  const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;

  it('single: a sat-source coin with a cat on it is refused, the cat named, and nothing is priced', async () => {
    const cat = parseCatId('c'.repeat(64));
    const o = new InscribeMintOrchestrator(depsAnswering({ [`${satSource.txid}:0`]: detail({ catIds: [cat], cats: [{ catId: cat, number: 7, sat: null }] }) }));
    await o.setWallet(wallet);
    o.setContent(content({ satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 } }));
    o.setFeeRate(10);
    const s = await failed(o);
    expect(s.simulations).toEqual([]);
    expect(s.userMessage).toBe('The coin holding the chosen sat also carries Cat #7. Spending it would move or lose them, so it is not used.');
    // The funding coins stay listed, so the page can still show the choice.
    expect(s.fundingRecommendation.candidates.map((c) => c.txid)).toEqual([funding.txid]);
  });

  it('batch: a satpoint coin with a rune on it, inscribed to someone else, is refused until confirmed, the rune named', async () => {
    const satpointCoin = coin('d', 200_000);
    const o = new InscribeMintOrchestrator({
      ...depsAnswering({ [`${satpointCoin.txid}:0`]: detail({ runeNames: ['UNCOMMON•GOODS'] }) }),
      // Both indexes read the coin: nothing placed on a sat, the rune on the output.
      catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, assets: [], runeNames: ['UNCOMMON•GOODS'], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) },
    });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'satpoints',
      inscriptions: [{
        source: { kind: 'file' as const, body: new TextEncoder().encode('on a sat'), contentType: 'text/plain' },
        satpoint: { txid: satpointCoin.txid, vout: 0, value: satpointCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        destination: FOREIGN,
      }],
    });
    const s = await failed(o);
    expect(s.simulations).toEqual([]);
    expect(s.userMessage).toContain('The coin holding a chosen satpoint also carries Rune UNCOMMON•GOODS');
    expect({ given: s.assetConsentGiven, statements: s.assetConsentRequests.flatMap((r) => r.statements) })
      .toEqual({ given: false, statements: [nb(`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the recipient (${FOREIGN}).`)] });
  });

  it('batch: a satpoint coin with a rune on it, inscribed back to its own address, needs no confirmation: the rune stays with the wallet', async () => {
    const satpointCoin = coin('d', 200_000);
    const o = new InscribeMintOrchestrator(depsAnswering({ [`${satpointCoin.txid}:0`]: detail({ runeNames: ['UNCOMMON•GOODS'] }) }));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'satpoints',
      inscriptions: [{
        source: { kind: 'file' as const, body: new TextEncoder().encode('on a sat'), contentType: 'text/plain' },
        satpoint: { txid: satpointCoin.txid, vout: 0, value: satpointCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        destination: satTr.address!,
      }],
    });
    const s = await failed(o);
    expect({ refusal: s.actionInputRefusal, requests: s.assetConsentRequests, priced: s.simulations.length > 0 }).toEqual({ refusal: null, requests: [], priced: true });
  });

  /** Two satpoint coins: the inscription on the first goes to `first`, the one on the second back to the wallet. */
  async function twoSatpoints(first: string, second: 'scan fails' | 'read fails' | 'not indexed') {
    const [one, two] = [coin('d', 4_000), coin('e', 6_000)];
    const o = new InscribeMintOrchestrator({
      ...depsAnswering({}),
      scan: { classify: async (outpoint) => {
        if (outpoint !== `${two.txid}:0`) return 'clean';
        if (second === 'scan fails') throw new Error('no answer');
        return detail({ runeNames: ['UNCOMMON•GOODS'] });
      } },
      catUtxoContent: { inspectCatUtxo: async () => {
        if (second !== 'not indexed') throw new Error('no answer');
        return { indexed: false, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };
      } },
    });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    const entry = (c: typeof one, destination: string) => ({
      source: { kind: 'file' as const, body: new TextEncoder().encode('on a sat'), contentType: 'text/plain' },
      satpoint: { txid: c.txid, vout: 0, value: c.value, scriptPubKey: satTr.script, tapInternalKey: satXonly }, destination,
    });
    o.setBatch({ mode: 'satpoints', inscriptions: [entry(one, first), entry(two, satTr.address!)] });
    const s = await failed(o);
    return { priced: s.simulations.length > 0, statements: s.assetConsentRequests.flatMap((r) => r.statements) };
  }
  const UNREAD = nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN}).`);
  const NAMED = nb(`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the recipient (${FOREIGN}).`);

  it.each([
    ['scan fails', [UNREAD]],
    ['read fails', [NAMED, UNREAD]],
    ['not indexed', [NAMED, UNREAD]],
  ] as const)('batch: the content of a satpoint coin is unknown (%s): asked about where its runes go, though its sats return', async (second, statements) => {
    expect(await twoSatpoints(FOREIGN, second)).toEqual({ priced: false, statements });
  });

  it.each(['scan fails', 'read fails', 'not indexed'] as const)('batch: the content of a satpoint coin is unknown (%s) and everything stays with the wallet: nothing is asked', async (second) => {
    expect(await twoSatpoints(satTr.address!, second)).toEqual({ priced: true, statements: [] });
  });

  it('batch: a parent coin with a second inscription is accepted, since it all goes back with the parent', async () => {
    const parentCoin = coin('b', 10_000);
    const parentId = `${'ab'.repeat(32)}i0`;
    const other = `${'cd'.repeat(32)}i0`;
    const o = new InscribeMintOrchestrator({ ...depsAnswering({ [`${parentCoin.txid}:0`]: detail({ inscriptionIds: [parentId, other] }) }), catUtxoContent: nothingOnCoinPort });
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'separate-outputs',
      inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } }],
      parents: [{
        id: parentId,
        utxo: { txid: parentCoin.txid, vout: 0, value: parentCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        returnAddress: satTr.address!,
      }],
    });
    const s = await failed(o);
    expect(s.userMessage).toBeNull();
    expect(s.actionInputRefusal).toBeNull();
    expect(s.simulations.length).toBeGreaterThan(0);
  });

  describe('a parent coin and whether it is still unspent', () => {
    const parentId = `${'ab'.repeat(32)}i0`;
    const parent = { txid: 'b'.repeat(64), vout: 0, value: 10_000, scriptPubKey: satTr.script, tapInternalKey: satXonly };
    const withPort = async (catUtxoContent: InscribeOrchestratorDeps['catUtxoContent'], scan?: InscribeOrchestratorDeps['scan']) => {
      const o = new InscribeMintOrchestrator({ ...depsAnswering({ [`${parent.txid}:0`]: detail({ inscriptionIds: [parentId] }) }), catUtxoContent, ...(scan ? { scan } : {}) });
      await o.setWallet(wallet);
      o.setFeeRate(10);
      o.setBatch({
        mode: 'separate-outputs',
        inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } }],
        parents: [{ id: parentId, utxo: parent, returnAddress: satTr.address! }],
      });
      return { o, s: await failed(o) };
    };
    const content = { indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false };
    const UNCHECKED = 'We could not check where the parent inscription is just now, so nothing was signed. Try again in a moment.';

    it('being moved in the mempool: refused with its own sentence, nothing is priced', async () => {
      const { s } = await withPort({ inspectCatUtxo: async () => ({ ...content, spent: true, spentInMempool: true as const }) });
      expect({ refusal: s.actionInputRefusal, priced: s.simulations.length }).toEqual({
        refusal: { role: 'parent', outpoint: `${parent.txid}:0`, code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.parent, userMessageCounts: [], assets: null },
        priced: 0,
      });
    });

    it('its spending readable, its content not: refused with the sentence about its content, and the wallet is not asked', async () => {
      const told = 'The coin holding the parent inscription could not be checked for other assets, so it is not used. Try again in a moment.';
      for (const catUtxoContent of [{ inspectCatUtxo: async () => ({ ...content, spent: false }) }, unreadCatUtxoPort]) {
        let scanFails = false;
        const answering = depsAnswering({ [`${parent.txid}:0`]: detail({ inscriptionIds: [parentId] }) });
        const { o } = await withPort({ inspectCatUtxo: async () => ({ ...content, spent: false }) }, { classify: async (outpoint) => {
          if (scanFails && outpoint === `${parent.txid}:0`) throw new Error('ord is down');
          return answering.scan.classify(outpoint);
        } });
        await waitFor(o, (x) => x.fundingRecommendation.status === 'auto');
        scanFails = true;
        const asked: string[] = [];
        await expect(o.mint(async ({ base64 }) => { asked.push(base64); return base64; })).rejects.toMatchObject({ code: 'action-input-unchecked' });
        expect({ asked, told: o.getSnapshot().userMessage }).toEqual({ asked: [], told });
        // The preview says the same, also when nothing about the coin is readable.
        const { s } = await withPort(catUtxoContent, { classify: async () => { throw new Error('ord is down'); } });
        expect([s.userMessage, s.simulations.length]).toEqual([told, 0]);
      }
    });

    it('its spending no longer readable after a clean preview: mint refuses before the wallet is asked', async () => {
      let readable = true;
      const { o } = await withPort({ inspectCatUtxo: async (outpoint) => (readable ? { ...content, spent: false } : unreadCatUtxoPort.inspectCatUtxo(outpoint)) });
      await waitFor(o, (x) => x.fundingRecommendation.status === 'auto');
      readable = false;
      const asked: string[] = [];
      await expect(o.mint(async ({ base64 }) => { asked.push(base64); return base64; })).rejects.toMatchObject({ code: 'action-input-unchecked' });
      expect({ asked, told: o.getSnapshot().userMessage }).toEqual({ asked: [], told: UNCHECKED });
    });

    it('not readable: refused as unchecked, never taken for unspent', async () => {
      const { s } = await withPort(unreadCatUtxoPort);
      expect([s.actionInputRefusal?.code, s.actionInputRefusal?.role, s.userMessage, s.simulations.length]).toEqual(['action-input-unchecked', 'parent', UNCHECKED, 0]);
    });

    it('spent in a block: a parent handed over with its coin has to be chosen again', async () => {
      const { s } = await withPort({ inspectCatUtxo: async () => ({ ...content, spent: true }) });
      expect([s.actionInputRefusal?.code, s.userMessage]).toEqual(['parent-not-found', 'The parent inscription is no longer on the coin it was found on. Choose the parent again.']);
    });

    describe('found by its id', () => {
      const NEW_TXID = 'c'.repeat(64);
      const original = globalThis.fetch;
      afterEach(() => { globalThis.fetch = original; });
      /** An ord that names `place.txid`, and a coin read that knows `place.spent` as spent in a block. */
      const byId = async () => {
        const place = { txid: parent.txid, spent: '' };
        globalThis.fetch = (async (input: RequestInfo | URL) => ({
          ok: true, status: 200,
          json: async () => (String(input).includes('/inscription/')
            ? { address: satTr.address, satpoint: `${place.txid}:0:0`, value: parent.value }
            : { address: satTr.address, value: parent.value }),
        })) as unknown as typeof fetch;
        const o = new InscribeMintOrchestrator({
          ...depsAnswering({ [`${parent.txid}:0`]: detail({ inscriptionIds: [parentId] }), [`${NEW_TXID}:0`]: detail({ inscriptionIds: [parentId] }) }),
          ordBaseUrl: 'https://ord.example',
          catUtxoContent: { inspectCatUtxo: async (outpoint) => ({ ...content, spent: outpoint === place.spent }) },
        });
        await o.setWallet({ ...wallet, ordinalsPublicKey: hex.encode(satXonly) });
        o.setFeeRate(10);
        o.setBatch({ mode: 'separate-outputs', inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } }], parentIds: [parentId] });
        await waitFor(o, (x) => x.fundingRecommendation.status === 'auto');
        const again = async () => {
          o.setFeeRate(o.getSnapshot().feeRate! + 1);
          const s = await waitFor(o, (x) => x.previewUpToDate);
          return { at: s.parents?.[0]?.outpoint, told: s.userMessage, priced: s.simulations.length > 0 };
        };
        return { place, again };
      };

      it('moved by a block: its new coin is found without a word', async () => {
        const { place, again } = await byId();
        Object.assign(place, { txid: NEW_TXID, spent: `${parent.txid}:0` });
        expect(await again()).toEqual({ at: `${NEW_TXID}:0`, told: null, priced: true });
      });

      it('moved by a block ord has not read yet: not checked, never told as unconfirmed; found once ord has it', async () => {
        const { place, again } = await byId();
        place.spent = `${parent.txid}:0`;
        expect(await again()).toMatchObject({ told: UNCHECKED, priced: false });
        place.txid = NEW_TXID;
        expect(await again()).toEqual({ at: `${NEW_TXID}:0`, told: null, priced: true });
      });
    });

    it('spent after a clean preview: mint refuses before the wallet is asked', async () => {
      let spent = false;
      const { o } = await withPort({ inspectCatUtxo: async () => ({ ...content, spent, ...(spent ? { spentInMempool: true as const } : {}) }) });
      await waitFor(o, (x) => x.fundingRecommendation.status === 'auto');
      spent = true;
      const asked: string[] = [];
      await expect(o.mint(async ({ base64 }) => { asked.push(base64); return base64; })).rejects.toMatchObject({ code: 'outpoint-spent' });
      expect({ asked, code: o.getSnapshot().actionInputRefusal?.code }).toEqual({ asked: [], code: 'outpoint-spent' });
    });
  });

  it('a refusal turns the CTA off in the snapshot itself, carries what was found, and clears once the coin is fine', async () => {
    const answers: Record<string, UtxoClassification> = {};
    const o = new InscribeMintOrchestrator(depsAnswering(answers));
    await o.setWallet(wallet);
    o.setContent(content({ satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 } }));
    o.setFeeRate(10);
    const before = await waitFor(o, (x) => x.resolvedFundingStatus === 'ready');
    expect(before.actionInputRefusal).toBeNull();

    const other = `${'cd'.repeat(32)}i0`;
    answers[`${satSource.txid}:0`] = detail({ inscriptionIds: [other] });
    o.setFeeRate(11);
    const refused = await waitFor(o, (x) => x.actionInputRefusal !== null);
    expect(refused.resolvedFundingStatus).toBeNull();
    expect(refused.resolvedFundingUtxo).toBeNull();
    expect(refused.actionInputRefusal).toEqual({
      role: 'sat-source',
      outpoint: `${satSource.txid}:0`,
      code: 'action-input-carries-assets',
      userMessage: refused.userMessage,
      userMessageCounts: [],
      assets: expect.objectContaining({ inscriptionIds: [other] }),
    });

    delete answers[`${satSource.txid}:0`];
    o.setFeeRate(12);
    const fine = await waitFor(o, (x) => x.resolvedFundingStatus === 'ready');
    expect(fine.actionInputRefusal).toBeNull();
  });

  it('mint checks again: a coin that gained an asset after a clean preview is refused before signing, and the snapshot says so', async () => {
    const answers: Record<string, UtxoClassification> = {};
    const o = new InscribeMintOrchestrator(depsAnswering(answers));
    await o.setWallet(wallet);
    o.setContent(content({ satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 } }));
    o.setFeeRate(10);
    await waitFor(o, (x) => x.simulations.length > 0 && x.resolvedFundingUtxo !== null);
    answers[`${satSource.txid}:0`] = detail({ inscriptionIds: [`${'cd'.repeat(32)}i0`] });
    await expect(o.mint()).rejects.toMatchObject({ code: 'action-input-carries-assets' });
    const s = o.getSnapshot();
    expect({ state: s.state, status: s.resolvedFundingStatus, role: s.actionInputRefusal?.role, user: s.userMessage })
      .toEqual({ state: 'ready', status: null, role: 'sat-source', user: s.actionInputRefusal?.userMessage });
    await expect(o.mint()).rejects.toMatchObject({ code: 'action-input-carries-assets' });
  });

  it('single: a sat-source coin with an inscription that would go to someone else is refused until confirmed; the confirmation clears it and keeps the request', async () => {
    const other = normalizeInscriptionId(`${'cd'.repeat(32)}i0`);
    const o = new InscribeMintOrchestrator({
      ...depsAnswering({ [`${satSource.txid}:0`]: detail({ inscriptionIds: [other] }) }),
      // Placed on the sat right after the chosen one: it rides along to the recipient.
      catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, assets: [{ kind: 'inscription', inscriptionId: other, number: 7, satpoint: `${satSource.txid}:0:1`, sat: 2 }], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) },
    });
    await o.setWallet(wallet);
    o.setContent(content({ satTarget: { kind: 'in-utxo', utxo: { ...satSource, offset: 0 }, offset: 0 }, recipient: FOREIGN }));
    o.setFeeRate(10);
    const refused = await failed(o);
    expect({
      role: refused.actionInputRefusal?.role, status: refused.resolvedFundingStatus, given: refused.assetConsentGiven,
      statements: refused.assetConsentRequests.flatMap((r) => r.statements),
    }).toEqual({
      role: 'sat-source', status: null, given: false,
      statements: [nb(`I know that Inscription ${shortenIdentifier(other)} goes to the recipient (${FOREIGN}).`)],
    });
    const [request] = refused.assetConsentRequests;
    o.setAssetConsents([{ token: request.token }]);
    const ready = await waitFor(o, (x) => x.resolvedFundingStatus === 'ready');
    expect({ refusal: ready.actionInputRefusal, given: ready.assetConsentGiven, requests: ready.assetConsentRequests })
      .toEqual({ refusal: null, given: true, requests: [request] });
  });

  it('an explicit padding coin with a cat on it is used without a confirmation: every sat of it goes to the wallet\'s own padding output', async () => {
    const pad = coin('e', 250);
    const cat = parseCatId('c'.repeat(64));
    const o = new InscribeMintOrchestrator(depsAnswering({ [`${pad.txid}:0`]: detail({ catIds: [cat], cats: [{ catId: cat, number: 9, sat: null }] }) }));
    await o.setWallet(wallet);
    o.setContent(content({ paddingUtxo: pad }));
    o.setFeeRate(10);
    const s = await failed(o);
    expect({ refusal: s.actionInputRefusal, requests: s.assetConsentRequests, priced: s.simulations.length > 0 }).toEqual({ refusal: null, requests: [], priced: true });
  });

  it('batch: mint refuses a satpoint coin that gained a rune after a clean preview, and a fixed coin clears the refusal', async () => {
    const satpointCoin = coin('d', 200_000);
    const answers: Record<string, UtxoClassification> = {};
    const o = new InscribeMintOrchestrator(depsAnswering(answers));
    await o.setWallet(wallet);
    o.setFeeRate(10);
    o.setBatch({
      mode: 'satpoints',
      inscriptions: [{
        source: { kind: 'file' as const, body: new TextEncoder().encode('on a sat'), contentType: 'text/plain' },
        satpoint: { txid: satpointCoin.txid, vout: 0, value: satpointCoin.value, scriptPubKey: satTr.script, tapInternalKey: satXonly },
        destination: FOREIGN,
      }],
    });
    await waitFor(o, (x) => x.resolvedFundingStatus === 'ready');
    answers[`${satpointCoin.txid}:0`] = detail({ runeNames: ['UNCOMMON•GOODS'] });
    await expect(o.mint()).rejects.toMatchObject({ code: 'action-input-carries-assets' });
    const refused = o.getSnapshot();
    expect({ state: refused.state, status: refused.resolvedFundingStatus, role: refused.actionInputRefusal?.role })
      .toEqual({ state: 'ready', status: null, role: 'satpoint' });

    delete answers[`${satpointCoin.txid}:0`];
    o.setFeeRate(11);
    const fine = await waitFor(o, (x) => x.resolvedFundingStatus === 'ready');
    expect(fine.actionInputRefusal).toBeNull();
  });
});
