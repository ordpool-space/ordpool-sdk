/**
 * `InscribeMintOrchestrator.setBatch` driven end to end on regtest.
 *
 * The batch BUILDER already has byte-parity with `ord wallet batch`. What this
 * proves is the ORCHESTRATOR's wiring around it: that setBatch plans, prices,
 * signs and broadcasts a real commit and reveal, and that stock ord then finds
 * every inscription where the snapshot said it would be. The assertions are
 * ord's own index, not our arithmetic about it.
 *
 * The wallet stand-in is Bitcoin Core's descriptor wallet via
 * `walletprocesspsbt`, reached through the orchestrator's own
 * `mint(promptForSignedPsbt)` bridge, so the production watch-only signer path
 * runs rather than a test-only shortcut.
 */

import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { describe, expect, it, beforeAll } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1';

import {
  InscribeMintOrchestrator,
  type InscribeOrchestratorDeps,
  type InscribeSigningStep,
  type InscribeSnapshot,
} from '../../src/inscribe/inscribe-mint-orchestrator';
import { esploraUrl, ordStockUrl, ordUrl, waitForOrdSync, mempoolApiUrl } from './regtest-helpers';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';

/** The full content scan over both regtest ords, as a consumer wires it. */
const realScan = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { ORD_TAGS } from '../../src/inscribe/inscription-envelope';
import {
  fundUninscribed,
  getStockOrdInscription,
  cat21OrdKeyOfMint,
  getOrdInscription,
  lockFundingWalletAssetCoins,
  seedListedCat,
  waitForAddressTxIndexed,
  waitForTxConfirmed,
  getStockOrdContent,
  mineBlocks,
  postTx,
  rpc,
  waitForEsploraSync,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdStockInscription,
} from './regtest-helpers';
import { openSendsWithoutNode } from '../../src/testing/open-sends';

const FEE_RATE = 5;
const scureRegtest = toScureNetwork(Network.Regtest);
const enc = (s: string) => new TextEncoder().encode(s);

/** A fresh taproot address to receive inscriptions. */
function randomP2tr(): string {
  return btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scureRegtest, true).address!;
}

/**
 * Bitcoin Core signs, exactly as an external wallet would. `finalize=false`
 * because a batch reveal's wallet-facing PSBT also carries the foreign
 * ephemeral commit input, which Core cannot complete; the SDK's signer
 * finalizes. The commit's PSBT completes either way.
 */
function walletSign(unsigned: { base64: string; hex: string }): Promise<string> {
  const processed = JSON.parse(rpc(
    '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
    `psbt=${unsigned.base64}`, 'sign=true', 'sighashtype=ALL', 'finalize=false',
  )) as { psbt: string };
  return Promise.resolve(processed.psbt);
}

/** The Core wallet's own taproot address plus the internal key from its descriptor. */
function newWalletTaproot(): { address: string; script: Uint8Array; internalKey: Uint8Array } {
  const address = rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();
  const info = JSON.parse(rpc('-rpcwallet=ordpool-e2e', 'getaddressinfo', address)) as {
    desc: string; scriptPubKey: string;
  };
  const m = /tr\((?:\[[^\]]+\])?([0-9a-f]{64})\)/i.exec(info.desc);
  if (!m) throw new Error(`cannot parse tr() internal key from descriptor: ${info.desc}`);
  return { address, script: hex.decode(info.scriptPubKey), internalKey: hex.decode(m[1]) };
}

/** Run a batch through the orchestrator and return the snapshots it emitted. */
async function runBatch(batch: Parameters<InscribeMintOrchestrator['setBatch']>[0]) {
  const f = await fundUninscribed();
  return runBatchWith(batch, f);
}

type FundingCoin = { fundingAddr: string; fundingPubkey: Uint8Array; utxo: { txid: string; vout: number; value: number } };
type WalletExtra = { ordBaseUrl?: string; ordinalsPublicKey?: string; ordinalsAddress?: string };

/** An orchestrator over one funding coin, with its wallet and fee rate set and the batch handed over. */
async function orchestratorFor(batch: Parameters<InscribeMintOrchestrator['setBatch']>[0], f: FundingCoin, extra: WalletExtra = {}) {
  // Every coin but the funding coin gets the real scan over both ords: a
  // parent coin must carry its parent inscription (checkActionInputs). The
  // funding coin is declared clean: fundUninscribed proves it carries no
  // inscription but not that its sats are common, and the funding rule is not
  // what this spec is about.
  const tip = Number(rpc('getblockcount'));
  await waitForOrdStockSync(tip);
  await waitForOrdSync(tip);
  const fundingOutpoint = `${f.utxo.txid}:${f.utxo.vout}`;
  const deps: InscribeOrchestratorDeps = {
    openSends: openSendsWithoutNode(),
    getUtxos: async () => [{ ...f.utxo, status: { confirmed: true } }],
    scan: { classify: (outpoint) => (outpoint === fundingOutpoint ? Promise.resolve('clean' as const) : realScan.classify(outpoint)) },
    catUtxoContent: realScan,
    transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
    network: Network.Regtest,
    ordBaseUrl: extra.ordBaseUrl,
  };
  const o = new InscribeMintOrchestrator(deps);
  const signingSteps: Array<InscribeSigningStep | null> = [];
  const states: string[] = [];
  let lastSigning = '\u0000'; // never equal to a real serialisation
  o.subscribe((s: InscribeSnapshot) => {
    const serialised = JSON.stringify(s.signing);
    if (serialised !== lastSigning) {
      lastSigning = serialised;
      signingSteps.push(s.signing);
    }
    if (states.at(-1) !== s.state) states.push(s.state);
  });

  await o.setWallet({
    type: KnownOrdinalWalletType.xpub,
    ordinalsAddress: extra.ordinalsAddress ?? randomP2tr(),
    paymentAddress: f.fundingAddr,
    paymentPublicKey: hex.encode(f.fundingPubkey),
    ordinalsPublicKey: extra.ordinalsPublicKey,
  });
  o.setFeeRate(FEE_RATE);
  o.setBatch(batch);
  return { o, signingSteps, states };
}

async function runBatchWith(
  batch: Parameters<InscribeMintOrchestrator['setBatch']>[0],
  f: FundingCoin,
  extra: WalletExtra = {},
) {
  const { o, signingSteps, states } = await orchestratorFor(batch, f, extra);
  // A refusal ends the wait with its own words instead of a timeout.
  await new Promise<void>((resolve, reject) => {
    const unsub = o.subscribe((s) => {
      if (s.simulations.length > 0 && s.simulations[0].preview !== null) {
        unsub();
        resolve();
      } else if (s.errorMessage !== null) {
        unsub();
        reject(new Error(`no preview: ${s.errorMessage}`));
      } else if (s.simulations.length > 0 && s.simulations[0].simulation === null) {
        unsub();
        reject(new Error(`no preview for the funding coin: ${JSON.stringify(s.simulations[0])}`));
      }
    });
  });

  const preview = o.getSnapshot().simulations[0].preview!;
  const result = await o.mint(walletSign);

  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdStockSync(tip);
  return { o, result, preview, signingSteps, states };
}

/** Inscribe a parent onto `home` (a Core wallet taproot address) and wait until ord shows it there. */
async function inscribeParentAt(home: { address: string }, label: string) {
  const pf = await fundUninscribed();
  const parent = createInscribeTransactions({
    paymentOutput: { ...pf.utxo, status: { confirmed: true } },
    paymentPublicKey: pf.fundingPubkey,
    paymentAddress: pf.fundingAddr,
    recipientAddress: home.address,
    body: enc(label),
    contentType: 'text/plain',
    feeRatePerVbyte: FEE_RATE,
    network: Network.Regtest,
  });
  const signedCommit = JSON.parse(rpc(
    '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
    `psbt=${Buffer.from(parent.commitPsbt).toString('base64')}`, 'sign=true', 'finalize=true',
  )) as { hex: string; complete: boolean };
  expect(signedCommit.complete).toBe(true);
  expect(await postTx(signedCommit.hex)).toBe(parent.commitTxid);
  mineBlocks(1);
  await waitForTxConfirmed(parent.commitTxid);
  const parentRevealTxid = await postTx(parent.revealHex);
  const parentTip = mineBlocks(1);
  await waitForEsploraSync(parentTip);
  await waitForOrdStockSync(parentTip);
  const parentId = `${parentRevealTxid}i0`;
  const parentBefore = await waitForOrdStockInscription(parentId);
  expect(parentBefore.address).toBe(home.address);
  return { parentId, parentRevealTxid, parentBefore };
}

beforeAll(async () => {
  await waitForOrdStockReady();
});

describe('InscribeMintOrchestrator.setBatch → live commit + reveal', () => {
  it('separate-outputs: every inscription lands on its own output, where the snapshot said', async () => {
    const bodies = ['batch one', 'batch two', 'batch three'].map(enc);
    const recipients = [randomP2tr(), randomP2tr(), randomP2tr()];
    const { o, result, preview, signingSteps, states } = await runBatch({
      mode: 'separate-outputs',
      inscriptions: bodies.map((body, i) => ({
        source: { kind: 'file', body, contentType: 'text/plain;charset=utf-8' },
        destination: recipients[i],
      })),
    });

    expect(o.getSnapshot().state).toBe('success');
    expect(states).toEqual(['idle', 'loading-utxos', 'ready', 'minting', 'success']);
    // No parents and no satpoints, so the wallet is asked once, for the commit.
    expect(preview.walletPrompts).toBe(1);
    expect(signingSteps).toEqual([null, { step: 1, of: 1, what: 'commit' }, null]);

    // ord's index, not ours: three inscriptions, each on its own output's
    // first sat, each carrying the bytes and the content type we set.
    for (let i = 0; i < bodies.length; i++) {
      const id = `${result.revealTxId}i${i}`;
      const insc = await waitForOrdStockInscription(id);
      expect(insc.satpoint).toBe(`${result.revealTxId}:${i}:0`);
      expect(insc.address).toBe(recipients[i]);
      const content = await getStockOrdContent(id);
      expect(Array.from(content.bytes)).toEqual(Array.from(bodies[i]));
      expect(content.contentType).toBe('text/plain;charset=utf-8');
    }
  });

  it('shared-output: all of them ride one output, one postage apart, as ord reads it', async () => {
    const bodies = ['shared a', 'shared b'].map(enc);
    const postageSats = 700;
    const { result } = await runBatch({
      mode: 'shared-output',
      postageSats,
      inscriptions: bodies.map((body) => ({
        source: { kind: 'file', body, contentType: 'text/plain;charset=utf-8' },
      })),
    });

    for (let i = 0; i < bodies.length; i++) {
      const insc = await waitForOrdStockInscription(`${result.revealTxId}i${i}`);
      expect(insc.satpoint).toBe(`${result.revealTxId}:0:${i * postageSats}`);
    }
    // One output holding every postage together.
    const first = await waitForOrdStockInscription(`${result.revealTxId}i0`);
    expect(first.value).toBe(postageSats * bodies.length);
  });

  it('with a parent, the wallet signs twice and ord links every child to it', async () => {
    // The parent's home is the Core wallet's own taproot address, so the same
    // wallet that signs the commit can sign the reveal's parent input.
    const home = newWalletTaproot();
    const { parentId, parentRevealTxid, parentBefore } = await inscribeParentAt(home, 'batch parent');

    const bodies = ['child one', 'child two'].map(enc);
    const f = await fundUninscribed();
    const { o, result, preview, signingSteps } = await runBatchWith({
      mode: 'separate-outputs',
      parents: [{
        id: parentId,
        utxo: {
          txid: parentRevealTxid, vout: 0, value: parentBefore.value,
          scriptPubKey: home.script, tapInternalKey: home.internalKey,
        },
        returnAddress: home.address,
      }],
      inscriptions: bodies.map((body) => ({
        source: { kind: 'file', body, contentType: 'text/plain' },
      })),
    }, f);

    expect(o.getSnapshot().state).toBe('success');
    // A parent makes the reveal spend a wallet UTXO, so a second signature.
    expect(preview.walletPrompts).toBe(2);
    expect(signingSteps).toEqual([
      null,
      { step: 1, of: 2, what: 'parent-inputs' },
      { step: 2, of: 2, what: 'commit' },
      null,
    ]);

    // ord's provenance, and the parent back home with its own sats intact.
    for (let i = 0; i < bodies.length; i++) {
      const child = await waitForOrdStockInscription(`${result.revealTxId}i${i}`);
      expect(child.parents).toEqual([parentId]);
    }
    const parentAfter = await getStockOrdInscription(parentId);
    expect(parentAfter.address).toBe(home.address);
    expect(parentAfter.value).toBe(parentBefore.value);
    // The reveal returns each parent at the same index it was spent from.
    expect(parentAfter.satpoint).toBe(`${result.revealTxId}:0:0`);
  });

  it('parentIds: the orchestrator finds the parent itself and the batch still links', async () => {
    const home = newWalletTaproot();
    const { parentId, parentRevealTxid, parentBefore } = await inscribeParentAt(home, 'resolved parent');

    // Only the id is passed. The orchestrator asks ord where it sits and
    // derives the keys the reveal signs with.
    const f = await fundUninscribed();
    const { o, result, preview, signingSteps } = await runBatchWith({
      mode: 'separate-outputs',
      parentIds: [parentId],
      inscriptions: [{ source: { kind: 'file', body: enc('resolved child'), contentType: 'text/plain' } }],
    }, f, {
      ordBaseUrl: ordStockUrl(),
      ordinalsPublicKey: hex.encode(home.internalKey),
      ordinalsAddress: home.address,
    });

    expect(o.getSnapshot().state).toBe('success');
    // What it found, as a screen would show it.
    expect(o.getSnapshot().parents).toEqual([{
      id: parentId,
      address: home.address,
      value: parentBefore.value,
      outpoint: `${parentRevealTxid}:0`,
    }]);
    expect(preview.walletPrompts).toBe(2);
    expect(signingSteps).toEqual([
      null,
      { step: 1, of: 2, what: 'parent-inputs' },
      { step: 2, of: 2, what: 'commit' },
      null,
    ]);

    const child = await waitForOrdStockInscription(`${result.revealTxId}i0`);
    expect(child.parents).toEqual([parentId]);
    const parentAfter = await getStockOrdInscription(parentId);
    expect(parentAfter.address).toBe(home.address);
    expect(parentAfter.satpoint).toBe(`${result.revealTxId}:0:0`);
  });

  it('a cat on another sat of the parent coin comes home with the parent, the same cat on the same sat', async () => {
    const home = newWalletTaproot();
    const { parentId, parentRevealTxid, parentBefore } = await inscribeParentAt(home, 'parent beside a cat');
    await lockFundingWalletAssetCoins(); // the cat is paid for from the same wallet
    const cat = await seedListedCat({ ordinalsAddress: home.address, valueSats: 3_000 });

    // One coin of both, the parent's sats first: the cat sits behind them, not on the parent's sat.
    const plain = await fundUninscribed();
    const together = parentBefore.value + 3_000;
    const change = plain.utxo.value - 1_000;
    const psbt = rpc('createpsbt',
      JSON.stringify([{ txid: parentRevealTxid, vout: 0 }, { txid: cat.txid, vout: 0 }, { txid: plain.utxo.txid, vout: plain.utxo.vout }]),
      JSON.stringify([{ [home.address]: (together / 1e8).toFixed(8) }, { [plain.fundingAddr]: (change / 1e8).toFixed(8) }])).trim();
    const signed = JSON.parse(rpc('-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt', `psbt=${psbt}`, 'sign=true', 'finalize=true')) as { hex: string };
    const joined = await postTx(signed.hex);
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdStockSync(tip);
    await waitForOrdSync(tip);

    const catNow = async () => {
      const { number, address, sat, satpoint } = await getOrdInscription(cat21OrdKeyOfMint(cat.txid));
      return { number, address, sat, satpoint };
    };
    const before = await catNow();
    expect(before).toEqual({ number: cat.catNumber, address: home.address, sat: cat.sat, satpoint: `${joined}:0:${parentBefore.value}` });

    const { o, result } = await runBatchWith({
      mode: 'separate-outputs',
      parentIds: [parentId],
      inscriptions: [{ source: { kind: 'file', body: enc('child of a parent beside a cat'), contentType: 'text/plain' } }],
    }, await fundUninscribed(), {
      ordBaseUrl: ordStockUrl(), ordinalsPublicKey: hex.encode(home.internalKey), ordinalsAddress: home.address,
    });
    expect(o.getSnapshot().state).toBe('success');
    await waitForOrdSync(Number(rpc('getblockcount')));

    const parentAfter = await getStockOrdInscription(parentId);
    expect({ cat: await catNow(), parent: { address: parentAfter.address, value: parentAfter.value, satpoint: parentAfter.satpoint } }).toEqual({
      cat: { ...before, satpoint: `${result.revealTxId}:0:${parentBefore.value}` },
      parent: { address: home.address, value: together, satpoint: `${result.revealTxId}:0:0` },
    });
  });

  it('a parent on its way to another coin is refused, and found there once that is confirmed', async () => {
    const home = newWalletTaproot();
    const { parentId, parentRevealTxid, parentBefore } = await inscribeParentAt(home, 'moving parent');
    const { o } = await orchestratorFor({
      mode: 'separate-outputs',
      parentIds: [parentId],
      inscriptions: [{ source: { kind: 'file', body: enc('child of a moving parent'), contentType: 'text/plain' } }],
    }, await fundUninscribed(), {
      ordBaseUrl: ordStockUrl(), ordinalsPublicKey: hex.encode(home.internalKey), ordinalsAddress: home.address,
    });
    const reread = async () => {
      await o.refreshUtxos();
      return o.getSnapshot();
    };
    const view = (s: InscribeSnapshot) => ({ refused: s.actionInputRefusal?.code ?? null, outpoint: s.parents?.[0]?.outpoint ?? null, priced: s.simulations.length > 0 });
    expect(view(await reread())).toEqual({ refused: null, outpoint: `${parentRevealTxid}:0`, priced: true });

    // The parent goes back to the same address, first output, on a coin of the same value.
    const { psbt } = JSON.parse(rpc(
      '-rpcwallet=ordpool-e2e', '-named', 'walletcreatefundedpsbt',
      `inputs=${JSON.stringify([{ txid: parentRevealTxid, vout: 0 }])}`,
      `outputs=${JSON.stringify([{ [home.address]: (parentBefore.value / 1e8).toFixed(8) }])}`,
      `options=${JSON.stringify({ add_inputs: true, changePosition: 1, fee_rate: FEE_RATE })}`,
    )) as { psbt: string };
    const signed = JSON.parse(rpc('-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt', `psbt=${psbt}`, 'sign=true', 'finalize=true')) as { hex: string };
    const moved = await postTx(signed.hex);
    await waitForAddressTxIndexed(home.address, moved);
    expect(view(await reread())).toMatchObject({ refused: 'outpoint-spent', priced: false });

    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdStockSync(tip);
    await waitForOrdSync(tip);
    expect(view(await reread())).toEqual({ refused: null, outpoint: `${moved}:0`, priced: true });
  });

  it('the preview priced what the wallet actually spent', async () => {
    const { result, preview } = await runBatch({
      mode: 'separate-outputs',
      inscriptions: [
        { source: { kind: 'file', body: enc('priced a'), contentType: 'text/plain' } },
        { source: { kind: 'file', body: enc('priced b'), contentType: 'text/plain' } },
      ],
    });

    const commitRaw = rpc('getrawtransaction', result.commitTxId);
    const revealRaw = rpc('getrawtransaction', result.revealTxId);
    const commit = btc.Transaction.fromRaw(hex.decode(commitRaw));
    const reveal = btc.Transaction.fromRaw(hex.decode(revealRaw));

    // The preview counts every signature at its longest encoding; bitcoind
    // signs low-R and may land one or more bytes shorter. So the preview is an
    // upper bound, within one vbyte per wallet-signed input, never below.
    const witnessShape = (tx: btc.Transaction) =>
      Array.from({ length: tx.inputsLength }, (_, i) =>
        (tx.getInput(i).finalScriptWitness ?? []).map((w) => w.length).join('/'));
    const walletSigned = 1; // the commit's funding input; the reveal is signed by the ephemeral key
    const detail = JSON.stringify({
      commit: { preview: preview.commitVsize, actual: commit.vsize, witness: witnessShape(commit), raw: commitRaw },
      reveal: { preview: preview.revealVsize, actual: reveal.vsize, witness: witnessShape(reveal) },
    });
    expect({ ok: commit.vsize <= preview.commitVsize, detail }).toEqual({ ok: true, detail });
    expect({ ok: preview.commitVsize - commit.vsize <= walletSigned, detail }).toEqual({ ok: true, detail });
    expect(reveal.vsize).toBe(preview.revealVsize);
    // The commit output funds the reveal: its fee plus every postage.
    expect(Number(commit.getOutput(0).amount)).toBe(preview.revealFeeSats + preview.postageSats);
  });
});

/**
 * The parent/child proof through the API a consumer uses: setBatch with
 * parentIds, the orchestrator resolving the parent through ord, both wallet
 * signatures, and ord's own index as the judge. A single inscription with a
 * parent is a batch of one. Every value below is read back from stock ord,
 * never from what the SDK built.
 */
describe('parent and child through the orchestrator, judged by ord', () => {
  /** What ord says about the parent and its children after the reveal is mined. */
  async function ordView(parentId: string, childIds: string[]) {
    const parent = await getStockOrdInscription(parentId);
    const children = await Promise.all(childIds.map(id => waitForOrdStockInscription(id)));
    return {
      parent: { address: parent.address, sat: parent.sat, value: parent.value, satpoint: parent.satpoint, children: parent.children },
      childParents: children.map(c => c.parents),
    };
  }

  it('a single inscription with a parent: ord links both ways, the parent is back home on the same sat', async () => {
    const home = newWalletTaproot();
    const { parentId, parentBefore } = await inscribeParentAt(home, 'single parent');
    expect(typeof parentBefore.sat).toBe('number');

    // The child goes to another address than the parent's home, so a parent
    // returned to the child's address could not pass as returned home.
    const childAddress = randomP2tr();
    const { o, result, signingSteps } = await runBatchWith({
      mode: 'same-sat',
      recipient: childAddress,
      parentIds: [parentId],
      inscriptions: [{
        source: { kind: 'file', body: enc('single child'), contentType: 'text/plain' },
        note: 'a child of one parent',
      }],
    }, await fundUninscribed(), {
      ordBaseUrl: ordStockUrl(),
      ordinalsPublicKey: hex.encode(home.internalKey),
      ordinalsAddress: home.address,
    });

    expect(o.getSnapshot().state).toBe('success');
    expect(signingSteps).toEqual([
      null,
      { step: 1, of: 2, what: 'parent-inputs' },
      { step: 2, of: 2, what: 'commit' },
      null,
    ]);
    const childId = `${result.revealTxId}i0`;
    expect((await getStockOrdInscription(childId)).address).toBe(childAddress);
    expect(await ordView(parentId, [childId])).toEqual({
      parent: {
        address: home.address,
        sat: parentBefore.sat,
        value: parentBefore.value,
        satpoint: `${result.revealTxId}:0:0`,
        children: [childId],
      },
      childParents: [[parentId]],
    });
  });

  it('a batch of two with a parent: ord lists both children on the parent, in order', async () => {
    const home = newWalletTaproot();
    const { parentId, parentBefore } = await inscribeParentAt(home, 'batch parent of two');

    const childAddress = randomP2tr();
    const { result } = await runBatchWith({
      mode: 'separate-outputs',
      recipient: childAddress,
      parentIds: [parentId],
      inscriptions: ['first child', 'second child'].map((text) => ({
        source: { kind: 'file' as const, body: enc(text), contentType: 'text/plain' },
      })),
    }, await fundUninscribed(), {
      ordBaseUrl: ordStockUrl(),
      ordinalsPublicKey: hex.encode(home.internalKey),
      ordinalsAddress: home.address,
    });

    const childIds = [`${result.revealTxId}i0`, `${result.revealTxId}i1`];
    expect(await Promise.all(childIds.map(async id => (await getStockOrdInscription(id)).address))).toEqual([childAddress, childAddress]);
    expect(await ordView(parentId, childIds)).toEqual({
      parent: {
        address: home.address,
        sat: parentBefore.sat,
        value: parentBefore.value,
        satpoint: `${result.revealTxId}:0:0`,
        children: childIds,
      },
      childParents: [[parentId], [parentId]],
    });
  });

  /** Hand over a batch, wait until the snapshot reports the refusal, then try to mint anyway. */
  async function refusedBeforeSigning(batch: Parameters<InscribeMintOrchestrator['setBatch']>[0], extra: WalletExtra) {
    const { o, signingSteps } = await orchestratorFor(batch, await fundUninscribed(), extra);
    const userMessage = await new Promise<string>((resolve) => {
      const unsub = o.subscribe((s) => {
        if (s.userMessage !== null) {
          unsub();
          resolve(s.userMessage);
        }
      });
    });
    let prompts = 0;
    const minted = await o.mint((unsigned) => { prompts++; return walletSign(unsigned); }).then(() => 'minted', (e: unknown) => e);
    return { userMessage, minted, prompts, signingSteps };
  }

  it('a parent the wallet does not own is refused before anything is signed', async () => {
    const home = newWalletTaproot();
    const { parentId } = await inscribeParentAt(home, 'parent owned by someone else');
    const stranger = schnorr.getPublicKey(schnorr.utils.randomPrivateKey());

    const { userMessage, minted, prompts, signingSteps } = await refusedBeforeSigning({
      mode: 'same-sat',
      parentIds: [parentId],
      inscriptions: [{ source: { kind: 'file', body: enc('orphan'), contentType: 'text/plain' } }],
    }, { ordBaseUrl: ordStockUrl(), ordinalsPublicKey: hex.encode(stranger), ordinalsAddress: randomP2tr() });

    expect(userMessage).toBe('That parent inscription is not in your wallet, so your wallet cannot sign for it.');
    // With the refusal on the snapshot there is no coin to spend, so mint() rejects too.
    expect(minted).toBeInstanceOf(Error);
    expect({ prompts, signingSteps }).toEqual({ prompts: 0, signingSteps: [null] });
  });

  it('a child with a pointer of its own is refused before anything is signed', async () => {
    const home = newWalletTaproot();
    const { parentId } = await inscribeParentAt(home, 'parent of a refused child');

    const { userMessage, minted, prompts, signingSteps } = await refusedBeforeSigning({
      mode: 'separate-outputs',
      parentIds: [parentId],
      inscriptions: [{
        source: { kind: 'file', body: enc('refused child'), contentType: 'text/plain' },
        // The batch writes every child's pointer itself; a second one would curse it.
        envelopeFields: [{ tag: ORD_TAGS.pointer, value: new Uint8Array([1]) }],
      }],
    }, {
      ordBaseUrl: ordStockUrl(),
      ordinalsPublicKey: hex.encode(home.internalKey),
      ordinalsAddress: home.address,
    });

    // keepNumbersOnOneLine binds the number to both neighbours with no-break spaces.
    expect(userMessage).toBe('The extra field with tag\u00a02\u00a0is set twice; ord reads only the first one.');
    expect(minted).toBeInstanceOf(Error);
    expect({ prompts, signingSteps }).toEqual({ prompts: 0, signingSteps: [null] });
    // Nothing moved: ord still shows the parent where it was, without children.
    expect((await getStockOrdInscription(parentId)).children ?? []).toEqual([]);
  });
});
