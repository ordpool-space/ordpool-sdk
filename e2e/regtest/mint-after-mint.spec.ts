/**
 * @test-kind chain
 * Real:   the mint orchestrator, the content scan against stock ord and cat21-ord, the watch-only signer, bitcoind, electrs
 * Faked:  the person at the wallet, who signs with a throwaway key; in the first case the coin list is the one from before the first mint
 * Proves: two mints in a row from one page are two transactions beside each other, and both cats exist; a wallet
 *         with one coin is told to wait, and the block that brings its change frees the second mint without a click
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { broadcastVia } from '../../src/cat21-broadcast/broadcast-response';
import type { TxnOutput } from '../../src/cat21-mint/cat21.service.types';
import { Cat21MintOrchestrator, type MintSnapshot } from '../../src/cat21-mint/cat21-mint-orchestrator';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  cat21OrdKeyOfMint, electrsUrl, mempoolApiUrl, ordStockUrl, ordUrl, fundCommonSats, getUtxos, mineBlocks, waitForCatAtAddress, waitForElectrsSync,
  waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from './regtest-helpers';

const net = toScureNetwork(Network.Regtest);
const FEE_RATE = 2;

function newWallet() {
  const key = secp256k1.utils.randomPrivateKey();
  const paymentPublicKey = secp256k1.getPublicKey(key, true);
  const ordinalsPublicKey = schnorr.getPublicKey(secp256k1.utils.randomPrivateKey());
  return {
    context: {
      type: KnownOrdinalWalletType.xpub, paymentAddress: btc.p2wpkh(paymentPublicKey, net).address!, paymentPublicKey: hex.encode(paymentPublicKey),
      ordinalsAddress: btc.p2tr(ordinalsPublicKey, undefined, net).address!, ordinalsPublicKey: hex.encode(ordinalsPublicKey),
    },
    sign: async (unsigned: { base64: string }): Promise<string> => {
      const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true, allowUnknownOutputs: true });
      tx.sign(key, [btc.SigHash.ALL]);
      tx.finalize();
      return base64.encode(tx.toPSBT());
    },
  };
}

const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});
const pageWith = (coinsOf: (address: string) => Promise<TxnOutput[]>) => new Cat21MintOrchestrator({
  getUtxos: coinsOf, scan: scanner, catUtxoContent: scanner, network: Network.Regtest, fundingTopology: 'derive',
  broadcast: broadcastVia((body) => fetch(`${electrsUrl()}/tx`, { method: 'POST', body })), txStatus: esploraTxStatus([electrsUrl()]), history: memoryWalletHistory(),
});

/** Resolves with the first snapshot that fits; fails with the last one seen. */
function until(o: Cat21MintOrchestrator, what: string, fits: (s: MintSnapshot) => boolean, withinMs = 60_000): Promise<MintSnapshot> {
  return new Promise((resolve, reject) => {
    let last: MintSnapshot | undefined;
    const timer = setTimeout(() => reject(new Error(`${what} not reached; last state ${last?.state}, funding ${last?.resolvedFundingStatus}, ${last?.errorMessage}`)), withinMs);
    o.subscribe((s) => { last = s; if (fits(s)) { clearTimeout(timer); resolve(s); } });
  });
}
const canMint = (s: MintSnapshot) => s.state === 'ready' && s.previewUpToDate && s.resolvedFundingStatus === 'ready';

async function mineAndIndex(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

describe('a second mint right after the first', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('the coin list has not moved on yet: the same fee rate, another coin, two cats', async () => {
    const w = newWallet();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    await fundCommonSats(w.context.paymentAddress, 0.0012);
    const before = await getUtxos(w.context.paymentAddress);
    const o = pageWith(async () => before);
    await o.setWallet(w.context);
    o.setFeeRate(FEE_RATE);
    await until(o, 'the first mint', canMint);
    const first = await o.mint(w.sign);
    o.reset();
    o.setFeeRate(FEE_RATE);
    await until(o, 'the second mint', canMint);
    const second = await o.mint(w.sign);
    await mineAndIndex();
    expect(second.txId).not.toBe(first.txId);
    for (const { txId } of [first, second]) await waitForCatAtAddress(cat21OrdKeyOfMint(txId), w.context.ordinalsAddress);
  }, 300_000);

  it('one coin only: the page waits for its change, and the block frees it', async () => {
    const w = newWallet();
    await fundCommonSats(w.context.paymentAddress, 0.001);
    const o = pageWith(getUtxos);
    await o.setWallet(w.context);
    o.setFeeRate(FEE_RATE);
    await until(o, 'the first mint', canMint);
    const first = await o.mint(w.sign);
    o.reset();
    o.setFeeRate(FEE_RATE);
    const waiting = await until(o, 'the wait for a block', (s) => s.insufficientFunds?.kind === 'waiting-for-block');
    expect([waiting.state, waiting.resolvedFundingUtxo]).toEqual(['ready', null]);
    await mineAndIndex();
    const free = await until(o, 'the change of the first mint', canMint, 120_000);
    expect(free.resolvedFundingUtxo?.txid).toBe(first.txId);
    const second = await o.mint(w.sign);
    await mineAndIndex();
    for (const { txId } of [first, second]) await waitForCatAtAddress(cat21OrdKeyOfMint(txId), w.context.ordinalsAddress);
  }, 300_000);
});
