/**
 * The funding coin's first sat on the regtest stack: an inscribe without a
 * sat source puts its inscription there, a mint its cat. When that sat
 * already carries an inscription or a cat, the SDK reads it with the real
 * scanner (stock ord and cat21-ord), states it word for word, refuses until
 * the token of exactly that request is given, and once confirmed the
 * transaction lands and the output holds both, the old one and the new one.
 */

import { shortenIdentifier } from '../../src/format/short-id';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { executeInscribe, simulateInscribe, type InscribeCoreParams } from '../../src/cat21-core/inscribe.core';
import { executeMint, simulateMint, type MintCoreParams } from '../../src/cat21-core/mint.core';
import type { BroadcastPort, SignPort, UtxosPort } from '../../src/cat21-core/ports';
import { parseCatId } from '../../src/cat21-core/cat-id';
import { cat21OrdKeyOfCat } from '../../src/cat21-ord/cat21-ord-cat-key';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { consentRequestsOf } from '../../src/inscribe/inscribe-asset-consent';
import { fundingNoticeView } from '../../src/cat21-fee/funding-notice-view';
import { rareSatInSentence } from '../../src/cat21-fee/coin-card';
import { InscribeInputError } from '../../src/inscribe/inscribe-errors';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl,
  ordStockUrl,
  ordUrl,
  getCat21OrdOutputCats,
  getOrdInscription,
  rpc,
  getStockOrdInscription,
  getTx,
  getStockOrdOutputInscriptions,
  getUtxos,
  mineBlocks,
  postTx,
  seedInscribedCoin,
  seedListedCat,
  seedCatCoin,
  seedRareSatCoin,
  waitForEsploraSync,
  waitForOrdReady,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdSync,
  mempoolApiUrl,
} from './regtest-helpers';
import { keepNumbersOnOneLine as nb } from '../../src/format/mempool-format';

const net = Network.Regtest;
const scure = toScureNetwork(net);
const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});

/** A fresh payer per case, so no other spec's coins sit at its address. */
function payer() {
  const priv = sha256(randomBytes(32));
  const pub = secp256k1.getPublicKey(priv, true);
  const address = btc.p2wpkh(pub, scure).address;
  const recipient = btc.p2tr(secp256k1.getPublicKey(sha256(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address;
  if (address === undefined || recipient === undefined) throw new Error('no address for the generated key');
  const utxos: UtxosPort = {
    spendableUtxos: async (addr) => (await getUtxos(addr)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
  };
  return { priv, pub, address, recipient, utxos };
}

const refusalOf = async (p: Promise<unknown>): Promise<InscribeInputError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(InscribeInputError);
  return err as InscribeInputError;
};

/**
 * The rare sat on a coin's first sat as the scan names it (stock ord), as a
 * sentence names it, or null when that sat is plain. A seeded coin often opens
 * on a block's first sat; the expectations follow what the index reports.
 */
async function landingRareOf(outpoint: string): Promise<string | null> {
  const answer = await scanner.classify(outpoint);
  const rare = typeof answer === 'object' ? answer.assets?.rareSats.find((r) => r.offset === 0) : undefined;
  return rare ? rareSatInSentence(rare) : null;
}

async function settle(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

describe('the funding coin\'s first sat already carries something', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('inscribe: refused until the reinscription is confirmed, then the reveal output holds both inscriptions', async () => {
    const p = payer();
    // The inscription sits on the seeded coin's first sat, and it is the only coin.
    const seeded = await seedInscribedCoin({ address: p.address, valueSats: 30_000 });
    await settle();
    // The rare sat the seeded coin opens on, if any, as the index reports it.
    const rare = await landingRareOf(`${seeded.txid}:${seeded.vout}`);

    const params = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
      walletType: KnownOrdinalWalletType.xpub,
      paymentPublicKey: p.pub,
      paymentAddress: p.address,
      recipientAddress: p.recipient,
      body: new TextEncoder().encode('a second inscription on the funding coin\'s first sat'),
      contentType: 'text/plain;charset=utf-8',
      feeRatePerVbyte: 2,
      network: net,
      fundingTopology: 'separate-payment-address',
      ...over,
    });
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const err = await refusalOf(simulateInscribe(params(), ports));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-sat-unconfirmed',
      statements: [
        nb(`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(seeded.inscriptionId)}, and both go to the recipient (${p.recipient}).`),
        ...(rare ? [nb(`I know that ${rare} goes to the recipient (${p.recipient}), together with the new inscription on its sat.`)] : []),
      ],
    });

    const result = await executeInscribe({ ...params({ assetConsents: [{ token: request.token }] }), ordinalsAddress: p.recipient }, {
      ...ports,
      transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
      promptForSignedPsbt: async (unsigned) => {
        const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
        psbt.signIdx(p.priv, 0);
        psbt.finalize();
        return base64.encode(psbt.toPSBT(0));
      },
    }, { assetSpend: 'after-notice' });
    await settle();

    const held = await getStockOrdOutputInscriptions(`${result.revealTxId}:0`);
    expect([...held].sort()).toEqual([seeded.inscriptionId, `${result.revealTxId}i0`].sort());
  }, 600_000);

  it('mint: an inscription on the first sat, minted to someone else, is refused until confirmed; then output 0 holds the inscription and the new cat', async () => {
    const p = payer();
    // The inscription sits on the seeded coin's first sat, and it is the only coin.
    const seeded = await seedInscribedCoin({ address: p.address, valueSats: 50_000 });
    await settle();
    // The rare sat the seeded coin opens on, if any, as the index reports it.
    const rare = await landingRareOf(`${seeded.txid}:${seeded.vout}`);

    const params = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: net,
      paymentPublicKey: p.pub,
      paymentAddress: p.address,
      recipientAddress: p.recipient,
      feeRatePerVbyte: 2,
      fundingTopology: 'separate-payment-address',
      ...over,
    });
    const sign: SignPort = {
      sign: async (psbt, indexes) => {
        const tx = btc.Transaction.fromPSBT(psbt);
        const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
        for (const i of idxs) tx.signIdx(p.priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        tx.finalize();
        return { hex: tx.hex, weight: tx.weight };
      },
    };
    const broadcast: BroadcastPort = { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) };
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const err = await refusalOf(simulateMint(params(), ports));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-sat-unconfirmed',
      statements: [
        nb(`I know that Inscription ${shortenIdentifier(seeded.inscriptionId)} goes to the recipient (${p.recipient}), together with the new cat on its sat.`),
        ...(rare ? [nb(`I know that ${rare} goes to the recipient (${p.recipient}), together with the new cat on its sat.`)] : []),
      ],
    });

    const out = await executeMint(params({ assetConsents: [{ token: request.token }] }), { ...ports, sign, broadcast }, { assetSpend: 'after-notice' });
    await settle();

    expect(await getStockOrdOutputInscriptions(`${out.txid}:0`)).toEqual([seeded.inscriptionId]);
    expect(await getCat21OrdOutputCats(`${out.txid}:0`)).toEqual([cat21OrdKeyOfCat(parseCatId(out.txid))]);
  }, 600_000);

  it('mint, one address for everything (Unisat): an inscription on the first sat that stays the wallet\'s own is taken without a pick, with the information line only; output 0 then holds the inscription and the new cat at that address', async () => {
    const p = payer();
    // The inscription sits on the seeded coin's first sat, and it is the only coin.
    const seeded = await seedInscribedCoin({ address: p.address, valueSats: 50_000 });
    await settle();
    // Payment, ordinals and recipient address are one and the same.
    const params: MintCoreParams = {
      walletType: KnownOrdinalWalletType.unisat, network: net, paymentPublicKey: p.pub, paymentAddress: p.address,
      recipientAddress: p.address, ownAddresses: [p.address], feeRatePerVbyte: 2, fundingTopology: 'one-address-for-everything',
    };
    const sign: SignPort = {
      sign: async (psbt, indexes) => {
        const tx = btc.Transaction.fromPSBT(psbt);
        const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
        for (const i of idxs) tx.signIdx(p.priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        tx.finalize();
        return { hex: tx.hex, weight: tx.weight };
      },
    };
    const broadcast: BroadcastPort = { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) };
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const sim = await simulateMint(params, ports);
    expect({
      status: sim.status, picked: sim.fundingUtxo && `${sim.fundingUtxo.txid}:${sim.fundingUtxo.vout}`, requests: sim.assetConsentRequests,
      info: sim.landingInfo.length, notice: fundingNoticeView(sim.fundingUtxo, { status: 'asset-notice', topology: 'one-address-for-everything' }),
    }).toEqual({ status: 'asset-notice', picked: `${seeded.txid}:${seeded.vout}`, requests: [], info: 1, notice: null });

    const out = await executeMint(params, { ...ports, sign, broadcast }, { assetSpend: 'after-notice' });
    await settle();

    const tx = await getTx(out.txid);
    expect({
      to: tx.vout[0].scriptpubkey_address,
      inscriptions: await getStockOrdOutputInscriptions(`${out.txid}:0`),
      cats: await getCat21OrdOutputCats(`${out.txid}:0`),
    }).toEqual({ to: p.address, inscriptions: [seeded.inscriptionId], cats: [cat21OrdKeyOfCat(parseCatId(out.txid))] });
  }, 600_000);

  it('mint onto a coin that opens on a rare sat, to the ordinals address of the wallet: the information line names it, the funding notice does not', async () => {
    const p = payer();
    const seeded = await seedRareSatCoin({ address: p.address, valueSats: 50_000 });
    await settle();
    const rare = await landingRareOf(`${seeded.txid}:${seeded.vout}`);
    const sim = await simulateMint({
      walletType: KnownOrdinalWalletType.cat21wallet, network: net, paymentPublicKey: p.pub, paymentAddress: p.address,
      recipientAddress: p.recipient, ownAddresses: [p.recipient], feeRatePerVbyte: 2, fundingTopology: 'separate-payment-address',
    }, { utxos: p.utxos, scan: scanner, catUtxoContent: scanner });
    expect({ rarity: seeded.rarity, requests: sim.assetConsentRequests, info: sim.landingInfo, notice: fundingNoticeView(sim.fundingUtxo, { status: 'asset-notice' }) }).toEqual({
      rarity: 'uncommon', requests: [],
      info: [nb(`The new cat is minted on ${rare}. The rare sat is not lost: it stays yours and now carries the new cat.`)],
      notice: null,
    });
  }, 600_000);

  it('mint: a cat away from the landing sat, in the last sats of the coin, would go to the miner: a box; only after it the mint goes through, and the cat sits in the coinbase of the next block', async () => {
    const p = payer();
    // 15 000 sats, the cat at 14 454: at 10 sat/vB the fee takes the coin's last sats.
    const seeded = await seedCatCoin({ ordinalsAddress: p.address, valueSats: 15_000, extras: { catOffset: 14_454 } });
    await settle();
    const params = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
      walletType: KnownOrdinalWalletType.cat21wallet, network: net, paymentPublicKey: p.pub, paymentAddress: p.address,
      recipientAddress: p.recipient, ownAddresses: [p.recipient], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
    });
    const sign: SignPort = {
      sign: async (psbt, indexes) => {
        const tx = btc.Transaction.fromPSBT(psbt);
        const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
        for (const i of idxs) tx.signIdx(p.priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        tx.finalize();
        return { hex: tx.hex, weight: tx.weight };
      },
    };
    const broadcast: BroadcastPort = { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) };
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const err = await refusalOf(simulateMint(params(), ports));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-assets-leave',
      statements: [nb(`I know that Cat #${seeded.cat.catNumber} goes to the miner as fee and is lost.`)],
    });
    await expect(executeMint(params(), { ...ports, sign, broadcast }, { assetSpend: 'after-notice' })).rejects.toMatchObject({ code: 'funding-assets-leave' });

    const out = await executeMint(params({ assetConsents: [{ token: request.token }] }), { ...ports, sign, broadcast }, { assetSpend: 'after-notice' });
    await settle();
    // A sat spent as fee lands in the coinbase of the block that mines it,
    // where the miner's reward goes.
    const block = JSON.parse(rpc('getblock', rpc('getbestblockhash').trim())) as { tx: string[] };
    const cat = await getOrdInscription(seeded.cat.id);
    expect({ mined: (JSON.parse(rpc('getrawtransaction', out.txid, '1')) as { confirmations?: number }).confirmations, catIn: cat.satpoint?.split(':')[0] }).toEqual({ mined: 1, catIn: block.tx[0] });
  }, 900_000);

  it('inscribe onto the sat of a cat, to the ordinals address of the wallet: no confirmation, told as information; afterwards the cat and the inscription share the first sat of output 0', async () => {
    const p = payer();
    const ordinals = btc.p2tr(p.pub.subarray(1, 33), undefined, scure, true).address;
    if (ordinals === undefined) throw new Error('no ordinals address');
    // The cat sits on the seeded coin's first sat, and it is the only coin.
    const seeded = await seedListedCat({ ordinalsAddress: p.address, valueSats: 30_000 });
    await settle();
    // The rare sat the seeded coin opens on, if any, as the index reports it.
    const rare = await landingRareOf(`${seeded.txid}:${seeded.vout}`);
    const POSTAGE = 2_000;

    const params: InscribeCoreParams = {
      walletType: KnownOrdinalWalletType.xpub,
      paymentPublicKey: p.pub,
      paymentAddress: p.address,
      ownAddresses: [ordinals],
      recipientAddress: ordinals,
      body: new TextEncoder().encode('an inscription on the sat of a cat'),
      contentType: 'text/plain;charset=utf-8',
      postageSats: POSTAGE,
      feeRatePerVbyte: 2,
      network: net,
      fundingTopology: 'separate-payment-address',
    };
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const sim = await simulateInscribe(params, ports);
    expect({ requests: sim.assetConsentRequests, info: sim.landingInfo }).toEqual({
      requests: [],
      info: [nb(rare
        ? `The new inscription is inscribed on the sat of Cat #${seeded.catNumber}, which is also ${rare}. Cat #${seeded.catNumber} and the rare sat are not lost: they stay yours and the sat now also carries the new inscription.`
        : `The new inscription is inscribed on the sat of Cat #${seeded.catNumber}. Cat #${seeded.catNumber} is not lost: it stays yours and now also carries the new inscription.`)],
    });

    const result = await executeInscribe({ ...params, ordinalsAddress: ordinals }, {
      ...ports,
      transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
      promptForSignedPsbt: async (unsigned) => {
        const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
        psbt.signIdx(p.priv, 0);
        psbt.finalize();
        return base64.encode(psbt.toPSBT(0));
      },
    }, { assetSpend: 'after-notice' });
    await settle();

    // Output 0 of the reveal is the chosen postage at the ordinals address,
    // and both the cat and the new inscription sit on its first sat.
    const reveal = await getTx(result.revealTxId);
    expect({ value: reveal.vout[0].value, address: reveal.vout[0].scriptpubkey_address }).toEqual({ value: POSTAGE, address: ordinals });
    const newInscription = await getStockOrdInscription(`${result.revealTxId}i0`) as Awaited<ReturnType<typeof getStockOrdInscription>> & { satpoint: string };
    const cat = await getOrdInscription(seeded.inscriptionId);
    expect({ inscription: newInscription.satpoint, cat: cat.satpoint }).toEqual({ inscription: `${result.revealTxId}:0:0`, cat: `${result.revealTxId}:0:0` });

    // The rest of the coin comes back as change to the payment address, and
    // the miners get exactly the fees the SDK priced, nothing of the coin.
    const commit = await getTx(result.commitTxId);
    const change = commit.vout.filter((o) => o.scriptpubkey_address === p.address);
    expect({ changeOutputs: change.length, changePositive: (change[0]?.value ?? 0) > 0, commitFee: commit.fee, revealFee: reveal.fee })
      .toEqual({ changeOutputs: 1, changePositive: true, commitFee: result.fees.commitFeeSats, revealFee: result.fees.revealFeeSats });
  }, 600_000);
});
