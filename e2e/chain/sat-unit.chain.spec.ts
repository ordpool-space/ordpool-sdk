/**
 * @test-kind chain
 * Real:   bitcoind 30, ordpool-electrs, cat21-ord (--index-cat21), stock ord, the SDK's
 *         UtxoContentScanner as the content port
 * Faked:  nothing on the content path; keys are local and scure signs
 * Proves: 1. an SDK inscribe (lockTime 21) puts the ord inscription and a cat on the SAME sat, read
 *            from stock ord and cat21-ord;
 *         2. that output transfers; the result names every asset with that sat, and the transfer
 *            mints one more bonus cat onto it;
 *         3. a buyer's bid on it, naming the inscription and every cat on the output, is accepted
 *            by the seller, who names the same; the buyer then holds the inscription and every
 *            cat on the sat, read from both indexes, not from a return value;
 *         4. an output with a cat and an inscription on DIFFERENT sats: a transfer is refused,
 *            naming both; the accept rule refuses the inscription as unexpected when only the
 *            cat is named, and for its offset (OFA-14) when both are named.
 *
 * LOAD-BEARING for the sat rule (mapping rows OFA-04 and SEND-02 in
 * docs/ord-wallet-parity-mapping.md): the only spec that builds the shape our
 * own architecture produces and pushes it through transfer, offer and accept
 * with the REAL content port. The unit specs fake that port and cannot see a
 * rule that reads the wrong index or the wrong field. Do not delete it as
 * redundant with cat-utxo-content.spec.
 */

import { describe, expect, it, beforeAll } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { executeMint } from '../../src/cat21-core/mint.core';
import { executeTransfer, simulateTransfer } from '../../src/cat21-core/transfer.core';
import { createOffer } from '../../src/cat21-core/create-offer.core';
import { acceptOffer, readOfferCatUtxo } from '../../src/cat21-core/accept-offer.core';
import { canonicalInscriptionIds, CatUtxoRefusedError, offerAcceptRefusal, type CatUtxoContent } from '../../src/cat21-core/cat-utxo-content';
import type { BroadcastPort, ContentScanPort, SignPort, UtxosPort } from '../../src/cat21-core/ports';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Network, toScureNetwork } from '../../src/network';
import { toPaymentAddress } from '../../src/wallet/address-types';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  ELECTRS_URL,
  ORD_STOCK_URL,
  ORD_URL,
  fundCommonSats,
  getUtxos,
  mineBlocks,
  postTx,
  seedInscribedCoin,
  waitForElectrsSync,
  waitForOrdStockSync,
  waitForOrdSync,
  waitForTxConfirmed,
} from '../regtest/regtest-helpers';

const net = Network.Regtest;
const scure = toScureNetwork(net);
const FEE_RATE = 2;
const PRICE_SATS = 30_000;

interface Party {
  priv: Uint8Array;
  pub: Uint8Array;
  xonly: Uint8Array;
  payment: string;
  ordinals: string;
  ordinalsScript: Uint8Array;
}

function party(): Party {
  const priv = secp256k1.utils.randomPrivateKey();
  const pub = secp256k1.getPublicKey(priv, true);
  const xonly = pub.subarray(1, 33);
  const p2tr = btc.p2tr(xonly, undefined, scure, true);
  return { priv, pub, xonly, payment: btc.p2wpkh(pub, scure).address!, ordinals: p2tr.address!, ordinalsScript: p2tr.script };
}

function signAll(priv: Uint8Array, psbt: Uint8Array, indexes: 'all' | number[]): btc.Transaction {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true });
  const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
  for (const i of idxs) tx.signIdx(priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
  return tx;
}

/** GET JSON from an ord instance. */
async function ordJson<T>(base: string, path: string): Promise<T> {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${base}${path} answered ${res.status}`);
  return res.json() as Promise<T>;
}

/** What the two indexes say sits on an output: every cat and ord inscription with its sat. */
async function onOutput(outpoint: string): Promise<{ cats: Array<{ id: string; sat: number }>; inscriptions: Array<{ id: string; sat: number }> }> {
  const catOut = await ordJson<{ cats: string[] }>(ORD_URL, `/output/${outpoint}`);
  const ordOut = await ordJson<{ inscriptions: string[] }>(ORD_STOCK_URL, `/output/${outpoint}`);
  const cats = await Promise.all(catOut.cats.map(async (id) => ({ id, sat: (await ordJson<{ sat: number }>(ORD_URL, `/inscription/${id}`)).sat })));
  const inscriptions = await Promise.all(ordOut.inscriptions.map(async (id) => ({ id, sat: (await ordJson<{ sat: number }>(ORD_STOCK_URL, `/inscription/${id}`)).sat })));
  return { cats, inscriptions };
}

async function confirm(txid: string): Promise<void> {
  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  await waitForTxConfirmed(txid);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

describe('sat unit on regtest: an inscription and its cats move together through transfer, offer and accept', () => {
  const seller = party();
  const buyer = party();
  let scanner: UtxoContentScanner;
  const utxos: UtxosPort = {
    spendableUtxos: async (addr) => (await getUtxos(addr)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
  };
  let scan: ContentScanPort;
  const broadcast: BroadcastPort = { broadcast: async (hexTx) => ({ txid: await postTx(hexTx), channel: 'mempool' }) };
  const signWith = (p: Party): SignPort => ({
    sign: async (psbt, indexes) => {
      const tx = signAll(p.priv, psbt, indexes);
      tx.finalize();
      return { hex: tx.hex, weight: tx.weight };
    },
  });

  /** The inscribed output the flow moves: `${txid}:0`. */
  let unitOutpoint: { txid: string; vout: number; value: number };
  let unitSat: number;
  let inscription: string;

  beforeAll(async () => {
    scanner = new UtxoContentScanner({ mempoolApiUrl: ELECTRS_URL, cat21ApiUrl: '', ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL });
    scan = { classify: (outpoint) => scanner.classify(outpoint) };
    await fundCommonSats(seller.payment, 1);
    await fundCommonSats(buyer.payment, 1);
  });

  it('1. an SDK inscribe (lockTime 21) puts the ord inscription and a cat on the same sat', async () => {
    const [funding] = await getUtxos(seller.payment);
    const inscribed = createInscribeTransactions({
      paymentOutput: { txid: funding.txid, vout: funding.vout, value: funding.value, status: { confirmed: true } },
      paymentPublicKey: seller.pub,
      paymentAddress: seller.payment,
      recipientAddress: seller.ordinals,
      body: new TextEncoder().encode(`sat unit ${hex.encode(seller.xonly).slice(0, 8)}`),
      contentType: 'text/plain;charset=utf-8',
      feeRatePerVbyte: FEE_RATE,
      network: net,
    });
    expect(btc.Transaction.fromRaw(hex.decode(inscribed.revealHex)).lockTime).toBe(21);

    const commit = signAll(seller.priv, inscribed.commitPsbt, [0]);
    commit.finalize();
    expect(await postTx(commit.hex)).toBe(inscribed.commitTxid);
    await confirm(inscribed.commitTxid);
    expect(await postTx(inscribed.revealHex)).toBe(inscribed.revealTxid);
    await confirm(inscribed.revealTxid);

    const outpoint = `${inscribed.revealTxid}:0`;
    const content = await onOutput(outpoint);
    inscription = `${inscribed.revealTxid}i0`;
    expect(content.inscriptions.map((i) => i.id)).toEqual([inscription]);
    expect(content.cats.length).toBeGreaterThan(0);
    unitSat = content.inscriptions[0].sat;
    expect(new Set([...content.cats.map((c) => c.sat), unitSat])).toEqual(new Set([unitSat]));
    const [out] = (await getUtxos(seller.ordinals)).filter((u) => u.txid === inscribed.revealTxid && u.vout === 0);
    unitOutpoint = { txid: out.txid, vout: out.vout, value: out.value };
  });

  it('2. the transfer goes through, names every asset with the one sat, and mints one more bonus cat onto it', async () => {
    const before = await onOutput(`${unitOutpoint.txid}:${unitOutpoint.vout}`);
    const params = {
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: net,
      ordinalsPublicKey: seller.xonly,
      ordinalsAddress: seller.ordinals,
      paymentPublicKey: seller.pub,
      paymentAddress: seller.payment,
      catUtxo: unitOutpoint,
      recipientAddress: seller.ordinals,
      feeRatePerVbyte: FEE_RATE,
    };
    const ports = { utxos, scan, catUtxoContent: scanner };

    const sim = await simulateTransfer(params, ports);
    expect(sim.status).toBe('ready');
    // Same sat is the same satpoint, as ord decides it.
    expect(new Set(sim.catUtxoContent.assets.map((a) => a.satpoint))).toEqual(new Set([`${unitOutpoint.txid}:${unitOutpoint.vout}:0`]));
    expect(sim.catUtxoContent.assets.map((a) => [a.kind, a.id, a.sat]).sort()).toEqual(
      [...before.cats.map((c) => ['cat', c.id, unitSat]), ['inscription', inscription, unitSat]].sort(),
    );

    const out = await executeTransfer(params, { ...ports, sign: signWith(seller), broadcast }, { assetSpend: 'refuse' });
    await confirm(out.txid);

    const after = await onOutput(`${out.txid}:0`);
    expect(after.inscriptions).toEqual([{ id: inscription, sat: unitSat }]);
    expect(after.cats.length).toBe(before.cats.length + 1);
    expect(new Set(after.cats.map((c) => c.sat))).toEqual(new Set([unitSat]));
    unitOutpoint = { txid: out.txid, vout: 0, value: unitOutpoint.value };
  });

  it('3. a buyer bids on the unit, the seller accepts, and the buyer holds the inscription and every cat on the sat', async () => {
    const before = await onOutput(`${unitOutpoint.txid}:${unitOutpoint.vout}`);
    // ord's accept rule: everything on the output is named, the bonus cats
    // included, each id once. The lockTime-21 reveal is a cat AND the ord
    // inscription under one id (`<reveal txid>i0`), so the list of what is on
    // the coin carries that id twice and is deduplicated before it names.
    expect(before.cats.map((c) => c.id)).toContain(inscription);
    const named = canonicalInscriptionIds([...before.cats.map((c) => c.id), inscription]);
    expect(named.length).toBe(before.cats.length);
    const bid = await createOffer(
      {
        walletType: KnownOrdinalWalletType.cat21wallet,
        network: net,
        paymentPublicKey: buyer.pub,
        paymentAddress: buyer.payment,
        buyerReceiveAddress: buyer.ordinals,
        sellerPaymentAddress: seller.payment,
        targetCat: { ...unitOutpoint, scriptPubKey: seller.ordinalsScript },
        expectedInscriptionIds: named,
        priceSats: PRICE_SATS,
        feeRatePerVbyte: FEE_RATE,
      },
      {
        utxos, scan, catUtxoContent: scanner,
        signOffer: { signBuyerInputs: async (psbt, idx) => signAll(buyer.priv, psbt, idx).toPSBT() },
      },
      { assetSpend: 'refuse' },
    );
    expect(bid.catUtxoContent.assets.length).toBe(before.cats.length + 1);

    const acceptParams = {
      walletType: KnownOrdinalWalletType.xpub,
      network: net,
      ordinalsAddress: seller.ordinals,
      ordinalsPublicKey: hex.encode(seller.xonly),
      offerPsbt: bid.offerPsbt,
      expectedSellerUtxo: { txid: unitOutpoint.txid, vout: unitOutpoint.vout },
      expectedInscriptionIds: named,
      floorPriceSats: PRICE_SATS,
      expectedSellerPaymentAddress: toPaymentAddress(seller.payment),
    };
    const shown = await readOfferCatUtxo(acceptParams, scanner);
    expect(new Set(shown.assets.map((a) => a.sat))).toEqual(new Set([unitSat]));

    const accepted = await acceptOffer(acceptParams, {
      broadcast,
      catUtxoContent: scanner,
      promptForSignedPsbt: async (unsigned) => {
        // The seller's wallet adds its own key-path data to its input, as a
        // watch-only wallet does from its derivation, then signs input 0 only.
        const withKey = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true });
        withKey.updateInput(0, { tapInternalKey: seller.xonly }, true);
        const tx = signAll(seller.priv, withKey.toPSBT(), [0]);
        tx.finalizeIdx(0);
        return base64.encode(tx.toPSBT());
      },
    });
    await confirm(accepted.txid);

    const held = await onOutput(`${accepted.txid}:0`);
    expect((await getUtxos(buyer.ordinals)).some((u) => u.txid === accepted.txid && u.vout === 0)).toBe(true);
    expect(held.inscriptions).toEqual([{ id: inscription, sat: unitSat }]);
    expect(held.cats.length).toBe(before.cats.length + 1);
    expect(new Set(held.cats.map((c) => c.sat))).toEqual(new Set([unitSat]));
  });

  it('4. a cat and an ord inscription on DIFFERENT sats of one output: a transfer is refused naming both, an accept refuses the inscription away from offset 0', async () => {
    // A plain cat (mint) and a stock-ord inscription without a cat, both at the
    // seller's ordinals address, merged into one output by a lockTime-0 tx: the
    // cat lands at offset 0, the inscription at offset 546.
    const mint = await executeMint(
      { walletType: KnownOrdinalWalletType.cat21wallet, network: net, paymentPublicKey: seller.pub, paymentAddress: seller.payment, recipientAddress: seller.ordinals, feeRatePerVbyte: FEE_RATE },
      { utxos, scan, sign: signWith(seller), broadcast },
      { assetSpend: 'refuse' },
    );
    await confirm(mint.txid);
    const inscribedCoin = await seedInscribedCoin({ address: seller.ordinals, valueSats: 546 });
    const [fee] = await getUtxos(seller.payment);

    const merge = new btc.Transaction({ lockTime: 0 });
    merge.addInput({ txid: mint.txid, index: 0, witnessUtxo: { script: seller.ordinalsScript, amount: 546n }, tapInternalKey: seller.xonly });
    merge.addInput({ txid: inscribedCoin.txid, index: inscribedCoin.vout, witnessUtxo: { script: seller.ordinalsScript, amount: BigInt(inscribedCoin.value) }, tapInternalKey: seller.xonly });
    merge.addInput({ txid: fee.txid, index: fee.vout, witnessUtxo: { script: btc.p2wpkh(seller.pub, scure).script, amount: BigInt(fee.value) } });
    merge.addOutputAddress(seller.ordinals, BigInt(546 + inscribedCoin.value), scure);
    merge.addOutputAddress(seller.payment, BigInt(fee.value - 2_000), scure);
    for (let i = 0; i < 3; i++) merge.signIdx(seller.priv, i);
    merge.finalize();
    const mergeTxid = await postTx(merge.hex);
    await confirm(mergeTxid);

    const both = await onOutput(`${mergeTxid}:0`);
    expect(both.cats.length).toBe(1);
    expect(both.inscriptions.map((i) => i.id)).toEqual([inscribedCoin.inscriptionId]);
    expect(both.cats[0].sat).not.toBe(both.inscriptions[0].sat);

    const err = await simulateTransfer(
      {
        walletType: KnownOrdinalWalletType.cat21wallet, network: net,
        ordinalsPublicKey: seller.xonly, ordinalsAddress: seller.ordinals,
        paymentPublicKey: seller.pub, paymentAddress: seller.payment,
        catUtxo: { txid: mergeTxid, vout: 0, value: 546 + inscribedCoin.value },
        recipientAddress: buyer.ordinals, feeRatePerVbyte: FEE_RATE,
      },
      { utxos, scan, catUtxoContent: scanner },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    expect((err as CatUtxoRefusedError).reason).toBe('additional-inscriptions');
    const named = ((err as CatUtxoRefusedError).content as CatUtxoContent).assets.map((a) => [a.kind, a.id, a.sat]);
    expect(named.sort()).toEqual([
      ['cat', both.cats[0].id, both.cats[0].sat],
      ['inscription', inscribedCoin.inscriptionId, both.inscriptions[0].sat],
    ].sort());

    // The accept side lists both. Named only the cat, ord's rule refuses the
    // inscription as unexpected; named both, the inscription at offset 546 is
    // refused for its position (OFA-14), and the cat at offset 0 is not.
    const shown = await readOfferCatUtxo({ expectedSellerUtxo: { txid: mergeTxid, vout: 0 }, expectedInscriptionIds: null }, scanner);
    await expect(readOfferCatUtxo({ expectedSellerUtxo: { txid: mergeTxid, vout: 0 }, expectedInscriptionIds: [both.cats[0].id] }, scanner))
      .rejects.toMatchObject({ reason: 'unexpected-inscriptions', inscriptionIds: [inscribedCoin.inscriptionId] });
    expect(shown.assets.map((a) => a.id).sort()).toEqual([both.cats[0].id, inscribedCoin.inscriptionId].sort());
    expect(offerAcceptRefusal(shown, [both.cats[0].id])).toMatchObject({
      reason: 'unexpected-inscriptions', inscriptionIds: [inscribedCoin.inscriptionId],
    });
    expect(offerAcceptRefusal(shown, [both.cats[0].id, inscribedCoin.inscriptionId])).toMatchObject({
      reason: 'offset-not-zero', inscriptionIds: [inscribedCoin.inscriptionId],
    });
  });
});
