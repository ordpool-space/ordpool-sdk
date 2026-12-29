/**
 * @test-kind chain
 * Real:   bitcoind 30, the chosen Esplora server, cat21-ord (--index-cat21), stock ord, the SDK's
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
 * own architecture produces and pushes it through transfer, bid and accept
 * with the REAL content port. The unit specs fake that port and cannot see a
 * rule that reads the wrong index or the wrong field. Do not delete it as
 * redundant with cat-utxo-content.spec.
 */

import { describe, expect, it, beforeAll } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../../src/format/short-id';
import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { executeMint } from '../../src/cat21-core/mint.core';
import { executeTransfer, simulateTransfer } from '../../src/cat21-core/transfer.core';
import { createBid } from '../../src/cat21-core/create-bid.core';
import { acceptBid, readBidCatUtxo } from '../../src/cat21-core/accept-bid.core';
import {
  CatUtxoRefusedError,
  bidAcceptRefusal,
  normalizeInscriptionId,
  parseCatId,
  type CatId,
  type CatUtxoAsset,
  type CatUtxoContent,
  type InscriptionId,
} from '../../src/cat21-core/cat-utxo-content';
import { cat21OrdKeyOfCat, catIdOfCat21OrdKey } from '../../src/cat21-ord/cat21-ord-cat-key';
import type { BroadcastPort, ContentScanPort, SignPort, UtxosPort } from '../../src/cat21-core/ports';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { Network, toScureNetwork } from '../../src/network';
import { toPaymentAddress } from '../../src/wallet/address-types';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  ordStockUrl,
  ordUrl,
  fundCommonSats,
  getUtxos,
  mineBlocks,
  postTx,
  seedInscribedCoin,
  waitForEsploraSync,
  waitForOrdStockSync,
  waitForOrdSync,
  waitForTxConfirmed,
  mempoolApiUrl,
} from '../regtest/regtest-helpers';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { keepNumbersOnOneLine as nb } from '../../src/format/mempool-format';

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

/**
 * What the two indexes say sits on an output: every cat (by cat id, read
 * from cat21-ord's keys) and every ord inscription, each with its sat.
 */
async function onOutput(outpoint: string): Promise<{ cats: Array<{ catId: CatId; sat: number }>; inscriptions: Array<{ id: InscriptionId; sat: number }> }> {
  const catOut = await ordJson<{ cats: string[] }>(ordUrl(), `/output/${outpoint}`);
  const ordOut = await ordJson<{ inscriptions: string[] }>(ordStockUrl(), `/output/${outpoint}`);
  const cats = await Promise.all(catOut.cats.map(catIdOfCat21OrdKey).map(async (catId) => (
    { catId, sat: (await ordJson<{ sat: number }>(ordUrl(), `/inscription/${cat21OrdKeyOfCat(catId)}`)).sat }
  )));
  const inscriptions = await Promise.all(ordOut.inscriptions.map(normalizeInscriptionId).map(async (id) => (
    { id, sat: (await ordJson<{ sat: number }>(ordStockUrl(), `/inscription/${id}`)).sat }
  )));
  return { cats, inscriptions };
}

/** An asset's id as its own list names it: a cat by cat id, an inscription by inscription id. */
const idOf = (a: CatUtxoAsset): string => (a.kind === 'cat' ? a.catId : a.inscriptionId);

async function confirm(txid: string): Promise<void> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForTxConfirmed(txid);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

describe('sat unit on regtest: an inscription and its cats move together through transfer, bid and accept', () => {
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
  let inscription: InscriptionId;
  /** The lockTime-21 reveal's own cat: its id is the reveal txid. */
  let revealCat: CatId;

  beforeAll(async () => {
    scanner = new UtxoContentScanner({ mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES });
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
    inscription = normalizeInscriptionId(`${inscribed.revealTxid}i0`);
    revealCat = parseCatId(inscribed.revealTxid);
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
      expectedCatId: revealCat,
      recipientAddress: seller.ordinals,
      feeRatePerVbyte: FEE_RATE,
    };
    const ports = { utxos, scan, catUtxoContent: scanner };

    await expect(simulateTransfer({ ...params, expectedCatId: 'ab'.repeat(32) }, ports)).rejects.toMatchObject({ reason: 'not-on-input', consentRequest: null });
    const sim = await simulateTransfer(params, ports);
    expect(sim.status).toBe('ready');
    // Same sat is the same satpoint, as ord decides it.
    expect(new Set(sim.catUtxoContent.assets.map((a) => a.satpoint))).toEqual(new Set([`${unitOutpoint.txid}:${unitOutpoint.vout}:0`]));
    expect(sim.catUtxoContent.assets.map((a) => [a.kind, idOf(a), a.sat]).sort()).toEqual(
      [...before.cats.map((c) => ['cat', c.catId, unitSat]), ['inscription', inscription, unitSat]].sort(),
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
    // included. The lockTime-21 reveal is a cat AND an ord inscription, so it
    // is named in both lists: its txid as a cat, `<reveal txid>i0` as an
    // inscription.
    expect(before.cats.map((c) => c.catId)).toContain(revealCat);
    const expectedCatIds = before.cats.map((c) => c.catId);
    const expectedInscriptionIds = [inscription];
    const bid = await createBid(
      {
        walletType: KnownOrdinalWalletType.cat21wallet,
        network: net,
        paymentPublicKey: buyer.pub,
        paymentAddress: buyer.payment,
        buyerReceiveAddress: buyer.ordinals,
        sellerPaymentAddress: seller.payment,
        targetCat: { ...unitOutpoint, scriptPubKey: seller.ordinalsScript },
        expectedCatIds,
        expectedInscriptionIds,
        priceSats: PRICE_SATS,
        feeRatePerVbyte: FEE_RATE,
      },
      {
        utxos, scan, catUtxoContent: scanner,
        signBid: { signBuyerInputs: async (psbt, idx) => signAll(buyer.priv, psbt, idx).toPSBT() },
      },
      { assetSpend: 'refuse' },
    );
    expect(bid.catUtxoContent.assets.length).toBe(before.cats.length + 1);

    const acceptParams = {
      walletType: KnownOrdinalWalletType.xpub,
      network: net,
      ordinalsAddress: seller.ordinals,
      ordinalsPublicKey: hex.encode(seller.xonly),
      bidPsbt: bid.bidPsbt,
      expectedSellerUtxo: { txid: unitOutpoint.txid, vout: unitOutpoint.vout },
      expectedCatIds,
      expectedInscriptionIds,
      floorPriceSats: PRICE_SATS,
      expectedSellerPaymentAddress: toPaymentAddress(seller.payment),
    };
    const shown = await readBidCatUtxo(acceptParams, scanner, 'accept');
    expect(new Set(shown.assets.map((a) => a.sat))).toEqual(new Set([unitSat]));

    const accepted = await acceptBid(acceptParams, {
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

  it('4. a cat and an ord inscription on DIFFERENT sats of one output: a transfer is refused naming both, an accept refuses the inscription away from offset 0, and the confirmed transfer moves both to the recipient', async () => {
    // A plain cat (mint) and a stock-ord inscription without a cat, both at the
    // seller's ordinals address, merged into one output by a lockTime-0 tx: the
    // cat lands at offset 0, the inscription at offset 546.
    const mint = await executeMint(
      { walletType: KnownOrdinalWalletType.cat21wallet, network: net, paymentPublicKey: seller.pub, paymentAddress: seller.payment, recipientAddress: seller.ordinals, feeRatePerVbyte: FEE_RATE },
      { utxos, scan, catUtxoContent: scanner, sign: signWith(seller), broadcast },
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
    const otherInscription = normalizeInscriptionId(inscribedCoin.inscriptionId);
    expect(both.inscriptions.map((i) => i.id)).toEqual([otherInscription]);
    expect(both.cats[0].sat).not.toBe(both.inscriptions[0].sat);

    const err = await simulateTransfer(
      {
        walletType: KnownOrdinalWalletType.cat21wallet, network: net,
        ordinalsPublicKey: seller.xonly, ordinalsAddress: seller.ordinals,
        paymentPublicKey: seller.pub, paymentAddress: seller.payment,
        catUtxo: { txid: mergeTxid, vout: 0, value: 546 + inscribedCoin.value },
        expectedCatId: mint.txid,
        recipientAddress: buyer.ordinals, feeRatePerVbyte: FEE_RATE,
      },
      { utxos, scan, catUtxoContent: scanner },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CatUtxoRefusedError);
    expect((err as CatUtxoRefusedError).reason).toBe('additional-inscriptions');
    const named = ((err as CatUtxoRefusedError).content as CatUtxoContent).assets.map((a) => [a.kind, idOf(a), a.sat]);
    expect(named.sort()).toEqual([
      ['cat', both.cats[0].catId, both.cats[0].sat],
      ['inscription', otherInscription, both.inscriptions[0].sat],
    ].sort());

    // The accept side lists both. The inscription at offset 546 is refused for
    // its position (OFA-14), named or not: no confirmation lifts that, so it
    // is reported before the missing name. ord's own rule (`bidAcceptRefusal`)
    // still answers unexpected first.
    const seller0 = { txid: mergeTxid, vout: 0 };
    const shown = await readBidCatUtxo({ expectedSellerUtxo: seller0, expectedCatIds: null, expectedInscriptionIds: null }, scanner, 'accept');
    await expect(readBidCatUtxo({ expectedSellerUtxo: seller0, expectedCatIds: [both.cats[0].catId], expectedInscriptionIds: [] }, scanner, 'accept'))
      .rejects.toMatchObject({ reason: 'offset-not-zero', catIds: [], inscriptionIds: [otherInscription] });
    expect(shown.assets.map(idOf).sort()).toEqual([both.cats[0].catId, otherInscription].sort());
    expect(bidAcceptRefusal(shown, { catIds: [both.cats[0].catId], inscriptionIds: [] })).toMatchObject({
      reason: 'not-named', catIds: [], inscriptionIds: [otherInscription],
    });
    expect(bidAcceptRefusal(shown, { catIds: [both.cats[0].catId], inscriptionIds: [otherInscription] })).toMatchObject({
      reason: 'offset-not-zero', catIds: [], inscriptionIds: [otherInscription],
    });

    // The transfer's refusal carries what a person confirms: the inscription
    // on the other sat goes to the recipient's output. Confirmed with that
    // request's token, the transfer is built, signed and lands: the recipient
    // holds the cat and the inscription.
    const request = (err as CatUtxoRefusedError).consentRequest;
    expect(request && { reason: request.reason, statements: request.statements, vout: request.items.map((i) => i.destination.vout) }).toEqual({
      reason: 'additional-inscriptions',
      statements: [nb(`I know that Inscription ${shortenIdentifier(otherInscription)} goes to the recipient (${buyer.ordinals}).`)],
      vout: [0],
    });
    const moved = await executeTransfer(
      {
        walletType: KnownOrdinalWalletType.cat21wallet, network: net,
        ordinalsPublicKey: seller.xonly, ordinalsAddress: seller.ordinals,
        paymentPublicKey: seller.pub, paymentAddress: seller.payment,
        catUtxo: { txid: mergeTxid, vout: 0, value: 546 + inscribedCoin.value },
        expectedCatId: mint.txid,
        recipientAddress: buyer.ordinals, feeRatePerVbyte: FEE_RATE,
        assetConsents: [{ token: request?.token ?? '' }],
      },
      { utxos, scan, catUtxoContent: scanner, sign: signWith(seller), broadcast },
      { assetSpend: 'refuse' },
    );
    await confirm(moved.txid);
    const received = await onOutput(`${moved.txid}:0`);
    expect({ inscriptions: received.inscriptions.map((i) => i.id), cats: received.cats.length >= 1 })
      .toEqual({ inscriptions: [otherInscription], cats: true });
  });
});
