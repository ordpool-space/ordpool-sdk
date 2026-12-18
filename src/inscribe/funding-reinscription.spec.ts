/**
 * @test-kind unit
 * Real:   readFundingReinscription, simulateInscribe and executeInscribe,
 *         simulateMint and executeMint (consentedMint), recommendFunding,
 *         asset-consent.ts
 * Faked:  the content scan and the coin read (ContentScanPort,
 *         CatUtxoContentPort), the wallet's signature, the broadcast
 * Proves: without a sat source an inscribe puts its inscription onto the
 *         funding coin's first sat (or the one at satOffset), and a mint puts
 *         its cat onto the funding coin's first sat. What already sits there,
 *         a cat or an ord inscription, is read with its position, stated
 *         word for word, and refused until the token of exactly that request
 *         is passed; a coin that could not be read is unchecked, never clean.
 *         Among the coins with named assets, one with an inscription or a cat
 *         is recommended only when no other covers.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContent, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { BroadcastPort, ContentScanPort, SignPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { executeInscribe, simulateInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { executeMint, simulateMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { recommendFunding, type AnnotatedFundingUtxo } from '../cat21-fee/funding-safety.js';
import { consentRequestsOf, readFundingReinscription } from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const paymentAddress = btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scure, true).address!;
/** Someone else's addresses (the x-only keys of 1G and 2G). */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const FOREIGN_2 = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;

const FUNDING_TXID = 'd'.repeat(64);
const FUNDING = `${FUNDING_TXID}:0`;
const OTHER = normalizeInscriptionId(`${'b'.repeat(64)}i0`);
const CAT_ID = parseCatId('a'.repeat(64));
const satpoint = (offset: number) => `${FUNDING}:${offset}`;
const inscriptionAt = (offset: number): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: OTHER, number: 7, satpoint: satpoint(offset), sat: null });
const catAt = (offset: number): CatUtxoAsset => ({ kind: 'cat', catId: CAT_ID, number: 42, satpoint: satpoint(offset), sat: null });

const NOTHING: UtxoAssetDetail = {
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], incomplete: false,
};
/** The scan names what the coin carries, so it stands behind a notice. */
const scanNaming = (detail: Partial<UtxoAssetDetail>): ContentScanPort => ({
  classify: async (outpoint) => outpoint === FUNDING ? { verdict: 'has-assets', assets: { ...NOTHING, ...detail } } : 'clean',
});
const readSaying = (content: Partial<CatUtxoContent> | Error): CatUtxoContentPort & { reads: string[] } => {
  const reads: string[] = [];
  return {
    reads,
    inspectCatUtxo: async (outpoint) => {
      reads.push(outpoint);
      if (content instanceof Error) throw content;
      return { indexed: true, assets: [], runeNames: [], runeBalances: null, ...content };
    },
  };
};
const refusalOf = async (p: Promise<unknown>): Promise<InscribeInputError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(InscribeInputError);
  return err as InscribeInputError;
};

describe('readFundingReinscription reads what sits on the sat the new inscription or cat goes onto', () => {
  const coin = { txid: FUNDING_TXID, vout: 0, bucket: 'assets' };

  it('a clean coin is not read and leaves nothing', async () => {
    const port = readSaying(new Error('must not be read'));
    expect(await readFundingReinscription({ ...coin, bucket: 'clean' }, 0, 'inscribe', port)).toBeNull();
    expect(port.reads).toEqual([]);
  });

  it('an inscription at the offset is placed on the chosen sat, named as ord names it', async () => {
    const leaving = await readFundingReinscription(coin, 0, 'inscribe', readSaying({ assets: [inscriptionAt(0)] }));
    expect(leaving && { role: leaving.role, outpoint: leaving.outpoint, placed: leaving.placed, unchecked: leaving.unchecked, code: leaving.refusal.code })
      .toEqual({ role: 'funding', outpoint: FUNDING, placed: [{ text: `Inscription ${OTHER}`, offset: 0n, onChosenSat: true }], unchecked: false, code: 'funding-reinscription-unconfirmed' });
  });

  it('the offset is the one asked for: an inscription at 1000 counts for satOffset 1000, not for 0', async () => {
    const port = readSaying({ assets: [inscriptionAt(1_000)] });
    expect((await readFundingReinscription(coin, 1_000, 'inscribe', port))?.placed).toEqual([{ text: `Inscription ${OTHER}`, offset: 1_000n, onChosenSat: true }]);
    expect(await readFundingReinscription(coin, 0, 'inscribe', port)).toBeNull();
  });

  it('a mint names a cat and an ord inscription on its first sat alike', async () => {
    const leaving = await readFundingReinscription(coin, 0, 'mint', readSaying({ assets: [catAt(0), inscriptionAt(0)] }));
    expect(leaving?.placed.map((p) => p.text)).toEqual(['Cat #42', `Inscription ${OTHER}`]);
  });

  it('a failed read, a coin an index has not caught up with and an asset without a position are unchecked, never clean', async () => {
    const answers: Array<Partial<CatUtxoContent> | Error> = [
      new Error('ord down'),
      { indexed: false },
      { assets: [{ ...inscriptionAt(0), satpoint: null }] },
    ];
    for (const answer of answers) {
      const leaving = await readFundingReinscription(coin, 0, 'inscribe', readSaying(answer));
      expect(leaving && { unchecked: leaving.unchecked, placed: leaving.placed, code: leaving.refusal.code })
        .toEqual({ unchecked: true, placed: [], code: 'funding-reinscription-unconfirmed' });
    }
  });
});

describe('inscribe without a sat source: the funding coin\'s sat', () => {
  const params = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
    walletType: KnownOrdinalWalletType.xpub,
    paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
    paymentAddress,
    recipientAddress: FOREIGN,
    body: new TextEncoder().encode('onto the funding coin'),
    contentType: 'text/plain',
    postageSats: 600,
    feeRatePerVbyte: 3,
    network: NETWORK,
    fundingTopology: 'separate-payment-address',
    ...over,
  });
  const ports = (assets: CatUtxoAsset[]) => ({
    utxos: { spendableUtxos: async () => [{ txid: FUNDING_TXID, vout: 0, value: 100_000 }] },
    scan: scanNaming({ inscriptionIds: [OTHER] }),
    catUtxoContent: readSaying({ assets }),
  });
  const SENTENCE = `I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${OTHER}, and both go to the recipient.`;

  it('simulate refuses with the reinscription stated; with its token it is ready and carries the request', async () => {
    const err = await refusalOf(simulateInscribe(params(), ports([inscriptionAt(0)])));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, role: request.role, reason: request.reason, statements: request.statements }).toEqual({
      code: 'funding-reinscription-unconfirmed', role: 'funding', reason: 'reinscription', statements: [SENTENCE],
    });
    const sim = await simulateInscribe(params({ assetConsents: [{ token: request.token }] }), ports([inscriptionAt(0)]));
    expect({ status: sim.status, requests: sim.assetConsentRequests }).toEqual({ status: 'asset-notice', requests: [request] });
  });

  it('back to the wallet\'s own payment address: still stated, without where both go', async () => {
    const err = await refusalOf(simulateInscribe(params({ recipientAddress: paymentAddress }), ports([inscriptionAt(0)])));
    expect(consentRequestsOf(err)[0].statements).toEqual([
      `I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${OTHER}.`,
    ]);
  });

  it('satOffset moves the sat: an inscription at 1000 is a reinscription for satOffset 1000 and none for the first sat', async () => {
    const err = await refusalOf(simulateInscribe(params({ satOffset: 1_000 }), ports([inscriptionAt(1_000)])));
    expect(consentRequestsOf(err)[0].statements).toEqual([SENTENCE]);
    const sim = await simulateInscribe(params(), ports([inscriptionAt(1_000)]));
    expect(sim.assetConsentRequests).toEqual([]);
  });

  it('execute reaches the wallet only with the token of this request; a token for another recipient does not fit', async () => {
    const [request] = consentRequestsOf(await refusalOf(simulateInscribe(params(), ports([inscriptionAt(0)]))));
    const prompt = jest.fn(async (u: { base64: string }) => {
      const psbt = btc.Transaction.fromPSBT(base64.decode(u.base64));
      psbt.signIdx(PAYMENT_PRIV, 0);
      psbt.finalize();
      return base64.encode(psbt.toPSBT(0));
    });
    const run = (over: Partial<InscribeCoreParams>) =>
      executeInscribe(params(over), { ...ports([inscriptionAt(0)]), transport: recordingInscribeTransport(), promptForSignedPsbt: prompt }, { assetSpend: 'after-notice' });

    expect((await refusalOf(run({}))).code).toBe('funding-reinscription-unconfirmed');
    expect((await refusalOf(run({ recipientAddress: FOREIGN_2, assetConsents: [{ token: request.token }] }))).code).toBe('funding-reinscription-unconfirmed');
    expect(prompt).not.toHaveBeenCalled();
    await run({ assetConsents: [{ token: request.token }] });
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('a coin that could not be read is refused as unchecked', async () => {
    const err = await refusalOf(simulateInscribe(params(), { ...ports([]), catUtxoContent: readSaying(new Error('ord down')) }));
    expect({ code: err.code, unchecked: consentRequestsOf(err)[0].unchecked !== null }).toEqual({ code: 'funding-reinscription-unconfirmed', unchecked: true });
  });
});

describe('mint: the new cat goes onto the funding coin\'s first sat', () => {
  const PAYMENT_PUB = secp256k1.getPublicKey(PAYMENT_PRIV, true);
  const mintPayment = btc.p2wpkh(PAYMENT_PUB, scure).address!;
  const params = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: NETWORK,
    paymentPublicKey: PAYMENT_PUB,
    paymentAddress: mintPayment,
    recipientAddress: FOREIGN,
    feeRatePerVbyte: 10,
    fundingTopology: 'separate-payment-address',
    ...over,
  });
  const ports = (assets: CatUtxoAsset[]) => ({
    utxos: { spendableUtxos: async () => [{ txid: FUNDING_TXID, vout: 0, value: 50_000 }] },
    scan: scanNaming({ inscriptionIds: [OTHER], catIds: [CAT_ID], cats: [{ catId: CAT_ID, number: 42 }] }),
    catUtxoContent: readSaying({ assets }),
  });
  const signer = () => {
    const calls: unknown[] = [];
    return { calls, port: { sign: async (_p: Uint8Array, i: 'all' | number[]) => { calls.push(i); return { hex: 'mintsigned', weight: 500 }; } } as SignPort };
  };
  const broadcast: BroadcastPort = { broadcast: async () => ({ txid: 'mint-txid', channel: 'mempool' as const }) };

  it('a cat on the first sat: "… already carries Cat #42", refused until confirmed', async () => {
    const err = await refusalOf(simulateMint(params(), ports([catAt(0)])));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, role: request.role, action: request.action, statements: request.statements }).toEqual({
      code: 'funding-reinscription-unconfirmed', role: 'funding', action: 'mint',
      statements: ['I know that the new cat goes onto a sat that already carries Cat #42, and both go to the recipient.'],
    });
    const sim = await simulateMint(params({ assetConsents: [{ token: request.token }] }), ports([catAt(0)]));
    expect(sim.assetConsentRequests).toEqual([request]);
  });

  it('an ord inscription on the first sat: "… already carries Inscription <id>"', async () => {
    const [request] = consentRequestsOf(await refusalOf(simulateMint(params(), ports([inscriptionAt(0)]))));
    expect(request.statements).toEqual([`I know that the new cat goes onto a sat that already carries Inscription ${OTHER}, and both go to the recipient.`]);
  });

  it('assets elsewhere on the coin: nothing to confirm', async () => {
    expect((await simulateMint(params(), ports([catAt(1_000), inscriptionAt(2_000)]))).assetConsentRequests).toEqual([]);
  });

  it('execute signs nothing without the token and signs once with it', async () => {
    const [request] = consentRequestsOf(await refusalOf(simulateMint(params(), ports([catAt(0)]))));
    const sign = signer();
    const run = (over: Partial<MintCoreParams>) =>
      executeMint(params(over), { ...ports([catAt(0)]), sign: sign.port, broadcast }, { assetSpend: 'after-notice' });
    expect((await refusalOf(run({}))).code).toBe('funding-reinscription-unconfirmed');
    expect(sign.calls).toEqual([]);
    await run({ assetConsents: [{ token: request.token }] });
    expect(sign.calls).toHaveLength(1);
  });
});

describe('the recommendation keeps inscriptions and cats for last', () => {
  const named = (id: string, value: number, detail: Partial<UtxoAssetDetail>): AnnotatedFundingUtxo =>
    ({ txid: id.repeat(64), vout: 0, value, bucket: 'assets', assets: { ...NOTHING, ...detail } });
  const runeCoin = named('1', 60_000, { runeNames: ['UNCOMMON•GOODS'] });
  const inscribedCoin = named('2', 20_000, { inscriptionIds: [OTHER] });
  const catCoin = named('3', 21_000, { catIds: [CAT_ID] });

  it('a coin carrying only other named assets is recommended over a better-fitting one with an inscription or a cat', () => {
    const rec = recommendFunding([inscribedCoin, catCoin, runeCoin], 10_000, undefined, 'separate-payment-address');
    expect(rec.recommended?.txid).toBe(runeCoin.txid);
  });

  it('when only a coin with an inscription or a cat covers, it is still the recommendation, with its assets named', () => {
    const only = recommendFunding([inscribedCoin, catCoin], 10_000, undefined, 'separate-payment-address');
    expect({ txid: only.recommended?.txid, status: only.status }).toEqual({ txid: inscribedCoin.txid, status: 'asset-notice' });
  });
});
