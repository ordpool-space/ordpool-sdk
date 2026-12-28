/**
 * Fractional fee rates against bitcoind v30.2, end to end.
 *
 * A fee estimator recommends rates such as 0.85, 1.83 or 3.51 sat/vB, and
 * Bitcoin Core relays down to 0.1 sat/vB. The SDK rounds every fee in sats up
 * (`feeSatsAtRate`), because Core computes the fee it requires with
 * `EvaluateFeeUp`: a fee rounded to the nearest sat can land under the minimum
 * relay fee at 0.1 sat/vB, and for an inscribe that would be the pre-signed
 * reveal, refused after the commit is out.
 *
 * Each case broadcasts for real and asserts what the node holds: the tx is in
 * the mempool, and the fee it pays is at least vsize x rate in whole sats, by
 * the node's own vsize.
 */

import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { describe, expect, it, beforeAll } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { base58, base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { executeMint } from '../../src/cat21-core/mint.core';
import { computePsbtVsize } from '../../src/cat21-fee/compute-psbt-vsize.helper';
import { feeSatsAtRate } from '../../src/cat21-fee/fee-sats';
import { prepareTransferCatInput, prepareTransferFundingInput } from '../../src/cat21-transfer/cat21-transfer-input-adapter';
import { buildCat21TransferPsbt } from '../../src/cat21-transfer/cat21-transfer.helper';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { BroadcastPort, ContentScanPort, SignPort, UtxosPort } from '../../src/cat21-core/ports';
import { broadcastCommitAndReveal, esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { Network, toScureNetwork } from '../../src/network';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl,
  ordStockUrl,
  ordUrl,
  fundCommonSats,
  fundUninscribed,
  getFundedAccount,
  getUtxos,
  mineBlocks,
  postTx,
  rpc,
  waitForEsploraSync,
  mempoolApiUrl,
  waitForRelay,
} from './regtest-helpers';

const net = Network.Regtest;
const scure = toScureNetwork(net);

/** What the node's mempool says about a tx: its vsize and the fee it pays, in sats. */
function mempoolEntry(txid: string): { vsize: number; feeSats: number } {
  waitForRelay();
  const e = JSON.parse(rpc('getmempoolentry', txid)) as { vsize: number; fees: { base: number } };
  return { vsize: e.vsize, feeSats: Math.round(e.fees.base * 1e8) };
}

/** The fee is at least vsize x rate, compared in millisats so no float enters. */
function coversRate(entry: { vsize: number; feeSats: number }, rate: number): boolean {
  return entry.feeSats * 1000 >= Math.round(rate * 1000) * entry.vsize;
}

/** Regtest WIF to the raw 32-byte private key (version byte 0xef, compressed). */
function wifToPrivateKey(wif: string): Uint8Array {
  return base58.decode(wif).slice(1, 33);
}

describe('fractional fee rates on regtest (bitcoind v30.2)', () => {
  beforeAll(async () => {
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
  });

  describe.each([1.5, 0.1])('mint at %s sat/vB', (rate) => {
    it('executeMint broadcasts, the node accepts it, and the fee covers the rate', async () => {
      const priv = wifToPrivateKey(getFundedAccount().wif);
      const pub = secp256k1.getPublicKey(priv, true);
      // A fresh payment key per case, so the two cases never share a coin.
      const payPriv = secp256k1.utils.randomPrivateKey();
      const payPub = secp256k1.getPublicKey(payPriv, true);
      const paymentAddress = btc.p2wpkh(payPub, scure).address!;
      const ordinalsAddress = btc.p2tr(pub.subarray(1, 33), undefined, scure, true).address!;
      await fundCommonSats(paymentAddress, 0.01);

      const utxos: UtxosPort = {
        spendableUtxos: async (addr) => (await getUtxos(addr)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
      };
      const scan: ContentScanPort = { classify: async () => 'clean' };
      const sign: SignPort = {
        sign: async (psbt, indexes) => {
          const tx = btc.Transaction.fromPSBT(psbt);
          const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
          for (const i of idxs) tx.signIdx(payPriv, i, [btc.SigHash.ALL]);
          tx.finalize();
          return { hex: tx.hex, weight: tx.weight };
        },
      };
      const broadcast: BroadcastPort = { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) };

      const out = await executeMint(
        {
          walletType: KnownOrdinalWalletType.cat21wallet,
          network: net,
          paymentPublicKey: payPub,
          paymentAddress,
          recipientAddress: ordinalsAddress,
          feeRatePerVbyte: rate,
        },
        { utxos, scan, catUtxoContent: new UtxoContentScanner({ mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES }), sign, broadcast },
        { assetSpend: 'after-notice' },
      );

      const entry = mempoolEntry(out.txid);
      expect({ txid: out.txid, covers: coversRate(entry, rate) }).toEqual({ txid: out.txid, covers: true });
      const tip = mineBlocks(1);
      await waitForEsploraSync(tip);
    });
  });

  it('a Taproot coin moved with a P2PKH coin paying is accepted at 0.1 sat/vB', async () => {
    const rate = 0.1;
    const priv = secp256k1.utils.randomPrivateKey();
    const pub = secp256k1.getPublicKey(priv, true);
    const taproot = btc.p2tr(pub.subarray(1, 33), undefined, scure, true).address!;
    const legacy = btc.p2pkh(pub, scure).address!;
    const change = btc.p2wpkh(pub, scure).address!;
    await fundCommonSats(taproot, 0.0001);
    await fundCommonSats(legacy, 0.001);
    const [moved] = await getUtxos(taproot);
    const [payer] = await getUtxos(legacy);
    const payerHex = rpc('getrawtransaction', payer.txid);

    const build = (recipientAddress: string, feeSats: number, isSimulation: boolean) => {
      const own = { paymentPublicKey: pub, isSimulation, network: net };
      return buildCat21TransferPsbt({
        walletType: KnownOrdinalWalletType.unisat,
        network: net,
        catUtxo: prepareTransferCatInput({ ...own, utxo: { ...moved, status: { confirmed: true } }, paymentAddress: taproot }),
        fundingInputs: [prepareTransferFundingInput({ ...own, utxo: { ...payer, status: { confirmed: true }, transactionHex: payerHex }, paymentAddress: legacy })],
        destinations: { recipientAddress, senderChangeAddress: change },
        feeSats,
      });
    };
    const freshTaproot = () => btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scure, true).address!;
    const measured = computePsbtVsize({ psbt: build(freshTaproot(), 1_000, true).psbt, network: scure });
    const feeSats = feeSatsAtRate(measured, rate);

    // About every second ECDSA signature has 71 bytes instead of 72. Only the longest one fills the measured size, so
    // another recipient is taken until the signature has 72.
    let signed: btc.Transaction;
    let signature: Uint8Array;
    do {
      signed = btc.Transaction.fromPSBT(build(freshTaproot(), feeSats, false).psbt);
      signed.sign(priv);
      signed.finalize();
      [signature] = btc.Script.decode(signed.getInput(1).finalScriptSig!) as Uint8Array[];
    } while (signature.length !== 72);

    const entry = mempoolEntry(await postTx(signed.hex));
    expect({ measured, ...entry, covers: coversRate(entry, rate) }).toEqual({ measured: 291, vsize: 291, feeSats: 30, covers: true });
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
  });

  describe.each([1.5, 0.1])('inscribe at %s sat/vB', (rate) => {
    it('commit and reveal go out as a package, the node accepts both, and each fee covers the rate', async () => {
      const f = await fundUninscribed();
      const built = createInscribeTransactions({
        paymentOutput: { ...f.utxo, status: { confirmed: true } },
        paymentPublicKey: f.fundingPubkey,
        paymentAddress: f.fundingAddr,
        recipientAddress: btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scure, true).address!,
        body: new TextEncoder().encode(`fractional fee rate ${rate}`),
        contentType: 'text/plain;charset=utf-8',
        feeRatePerVbyte: rate,
        network: net,
      });
      const processed = JSON.parse(rpc(
        '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
        `psbt=${base64.encode(built.commitPsbt)}`, 'sign=true', 'finalize=true',
      )) as { complete: boolean; hex: string };
      expect(processed.complete).toBe(true);

      await broadcastCommitAndReveal(esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }), {
        commitHex: processed.hex,
        revealHex: built.revealHex,
        commitTxId: built.commitTxid,
        revealTxId: built.revealTxid,
        commitAddress: built.commitAddress,
        inscriptionCount: 1,
        recipients: [],
        payer: built.commitAddress,
        ordinalsAddress: built.commitAddress,
        walletType: KnownOrdinalWalletType.xverse,
        oneTimeKey: hex.encode(built.ephemeral.privKey),
      });

      const commit = mempoolEntry(built.commitTxid);
      const reveal = mempoolEntry(built.revealTxid);
      expect({ commit: coversRate(commit, rate), reveal: coversRate(reveal, rate) }).toEqual({ commit: true, reveal: true });
      const tip = mineBlocks(1);
      await waitForEsploraSync(tip);
    });
  });
});
