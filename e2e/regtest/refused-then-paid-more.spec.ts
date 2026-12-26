/**
 * @test-kind chain
 * Real:   the mint, transfer and inscribe orchestrators, the CAT-21 wallet's signer, bitcoind and its refusal, esplora, cat21-ord, stock ord
 * Faked:  the wallet's window object, which signs with throwaway keys
 * Proves: a node refuses a transaction for its fee, new coins alone do not give the button back, a higher fee does,
 *         and the second click puts exactly one attempt on the chain
 */
import { afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { broadcastVia } from '../../src/cat21-broadcast/broadcast-response';
import { awaitsClick } from '../../src/cat21-core/awaits-click';
import { Cat21MintOrchestrator } from '../../src/cat21-mint/cat21-mint-orchestrator';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Cat21TransferOrchestrator } from '../../src/cat21-transfer/cat21-transfer-orchestrator';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { InscribeMintOrchestrator } from '../../src/inscribe/inscribe-mint-orchestrator';
import { esploraInscribeTransport, type PackageAcceptResult } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { openSendsWithoutNode } from '../../src/testing/open-sends';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl, mempoolApiUrl, ordStockUrl, ordUrl, fundCommonSats, getUtxos, mineBlocks, rpc, rpcJson, seedListedCat,
  waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync, waitForTxConfirmed,
} from './regtest-helpers';

const net = toScureNetwork(Network.Regtest);
const idOf = (txHex: string) => btc.Transaction.fromRaw(hex.decode(txHex), { allowUnknownOutputs: true, allowUnknownInputs: true }).id;

/** More than any fee here, so that bitcoind counts the transaction as paying less than nothing. */
const HELD_AGAINST_IT_SATS = 1_000_000;

/** A connected CAT-21 wallet with throwaway keys. */
function connectedWallet() {
  const payment = secp256k1.utils.randomPrivateKey();
  const ordinals = secp256k1.utils.randomPrivateKey();
  const paymentPublicKey = secp256k1.getPublicKey(payment, true);
  const ordinalsPublicKey = schnorr.getPublicKey(ordinals);
  const ordinalsCoin = btc.p2tr(ordinalsPublicKey, undefined, net);
  const asked: string[] = [];
  (globalThis as { window?: unknown }).window = { Cat21Provider: { isCat21: true, request: async (method: string, params: { hex: string }) => {
    asked.push(method);
    const tx = btc.Transaction.fromPSBT(hex.decode(params.hex), { allowUnknownInputs: true, allowUnknownOutputs: true });
    for (let i = 0; i < tx.inputsLength; i++) {
      const isOrdinals = hex.encode(tx.getInput(i).witnessUtxo?.script ?? new Uint8Array()) === hex.encode(ordinalsCoin.script);
      if (isOrdinals) tx.updateInput(i, { tapInternalKey: ordinalsPublicKey }, true);
      tx.signIdx(isOrdinals ? ordinals : payment, i, isOrdinals ? [btc.SigHash.DEFAULT, btc.SigHash.ALL] : [btc.SigHash.ALL]);
    }
    return { jsonrpc: '2.0', id: '1', result: { hex: hex.encode(tx.toPSBT()) } };
  } } };
  return {
    asked,
    context: {
      type: KnownOrdinalWalletType.cat21wallet,
      paymentAddress: btc.p2wpkh(paymentPublicKey, net).address!, paymentPublicKey: hex.encode(paymentPublicKey),
      ordinalsAddress: ordinalsCoin.address!, ordinalsPublicKey: hex.encode(ordinalsPublicKey),
    },
  };
}

/** The first transaction meets a bitcoind that finds its fee too low; every later one goes the usual way. */
function strictNode() {
  const refused: string[] = [];
  const refuses = (txHex: string): boolean => {
    if (refused.length > 0) return false;
    refused.push(idOf(txHex));
    rpc('prioritisetransaction', refused[0], '0', String(-HELD_AGAINST_IT_SATS));
    return true;
  };
  const viaEsplora = broadcastVia((body) => fetch(`${esploraUrl()}/tx`, { method: 'POST', body }));
  return {
    refused,
    broadcast: async (txHex: string): Promise<string> => (refuses(txHex) ? rpc('sendrawtransaction', txHex) : viaEsplora(txHex)),
    testPackage: async (hexes: string[], usual: (hexes: string[]) => Promise<readonly PackageAcceptResult[]>): Promise<readonly PackageAcceptResult[]> =>
      (refuses(hexes[0]) ? rpcJson<PackageAcceptResult[]>('testmempoolaccept', JSON.stringify(hexes)) : usual(hexes)),
  };
}

const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});

interface Form {
  setFeeRate(rate: number): void;
  refreshUtxos(): Promise<void>;
  getSnapshot(): { state: string; failureCode: string | null; previewUpToDate: boolean; canRetryAsIs: boolean; resolvedFundingStatus: string | null; userMessage: string | null };
  subscribe(l: () => void): () => void;
}
const shown = (o: Form) => { const { state, failureCode, canRetryAsIs } = o.getSnapshot(); return { state, failureCode, button: awaitsClick({ state, failureCode, canRetryAsIs }) }; };

async function priced(o: Form): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no price; last snapshot: ${JSON.stringify(shown(o))}`)), 60_000);
    o.subscribe(() => { const s = o.getSnapshot(); if (s.previewUpToDate && s.resolvedFundingStatus === 'ready') { clearTimeout(timer); resolve(); } });
  });
}

type Wallet = ReturnType<typeof connectedWallet>;
type Started = { o: Form; click(): Promise<unknown>; txids(): string[] };
const FLOWS: Array<{ name: string; refusedAs: string; txCount: number; start(w: Wallet, node: ReturnType<typeof strictNode>): Promise<Started> }> = [
  { name: 'mint', refusedAs: 'fee-below-relay-minimum', txCount: 1, start: async (w, node) => {
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), getUtxos, scan: scanner, catUtxoContent: scanner, network: Network.Regtest, fundingTopology: 'derive', broadcast: node.broadcast, txStatus: esploraTxStatus([esploraUrl()]), history: memoryWalletHistory() });
    await o.setWallet(w.context);
    return { o, click: () => o.mint(), txids: () => [o.getSnapshot().successTxId!] };
  } },
  { name: 'transfer', refusedAs: 'fee-below-relay-minimum', txCount: 1, start: async (w, node) => {
    const cat = await seedListedCat({ ordinalsAddress: w.context.ordinalsAddress, valueSats: 3_000 });
    const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), getUtxos, scan: scanner, catUtxoContent: scanner, network: Network.Regtest, fundingTopology: 'derive', broadcast: node.broadcast, txStatus: esploraTxStatus([esploraUrl()]), history: memoryWalletHistory() });
    await o.setWallet(w.context);
    o.setCatUtxo({ txid: cat.txid, vout: cat.vout, value: cat.value, catNumber: cat.catNumber, catId: cat.txid });
    o.setRecipientAddress(btc.p2tr(schnorr.getPublicKey(secp256k1.utils.randomPrivateKey()), undefined, net).address!);
    return { o, click: () => o.transfer(), txids: () => [o.getSnapshot().successTxId!] };
  } },
  { name: 'inscribe', refusedAs: 'package-rejected', txCount: 2, start: async (w, node) => {
    const transport = esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() });
    const o = new InscribeMintOrchestrator({
      openSends: openSendsWithoutNode(), getUtxos, scan: scanner, catUtxoContent: scanner, network: Network.Regtest, fundingTopology: 'derive',
      transport: { ...transport, testPackage: (hexes) => node.testPackage([...hexes], (h) => transport.testPackage(h)) },
    });
    await o.setWallet(w.context);
    o.setContent({ source: { kind: 'file', body: new TextEncoder().encode(`paid more, ${w.context.ordinalsAddress}`), contentType: 'text/plain;charset=utf-8' } });
    return { o: o as unknown as Form, click: () => o.mint(), txids: () => { const r = o.getSnapshot().successResult!; return [r.commitTxId, r.revealTxId]; } };
  } },
];

describe('refused for its fee, then paid more', () => {
  beforeAll(async () => { await waitForOrdReady(); await waitForOrdStockReady(); });
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it.each(FLOWS)('$name: the second click sends, and only that attempt is on the chain', async ({ refusedAs, txCount, start }) => {
    const w = connectedWallet();
    const node = strictNode();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const { o, click, txids } = await start(w, node);
    o.setFeeRate(1);
    await priced(o);

    await expect(click()).rejects.toThrow(/min relay fee not met/);
    const refused = { state: 'error', failureCode: refusedAs, button: false };
    expect(shown(o)).toEqual(refused);
    await o.refreshUtxos();
    expect(shown(o)).toEqual(refused);

    o.setFeeRate(3);
    await priced(o);
    expect([shown(o), o.getSnapshot().userMessage]).toEqual([{ state: 'ready', failureCode: null, button: true }, null]);
    await click();
    const sent = txids();
    expect([shown(o).state, w.asked, sent.length, node.refused.length]).toEqual(['success', ['signPsbt', 'signPsbt'], txCount, 1]);

    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    for (const txid of sent) await waitForTxConfirmed(txid);
    expect(await esploraTxStatus([esploraUrl()])(node.refused[0])).toBe('missing');
    // The one coin of the wallet paid once: what is left is the change of the attempt that went out.
    expect((await getUtxos(w.context.paymentAddress)).map((u) => u.txid)).toEqual([sent[0]]);
  });
});
