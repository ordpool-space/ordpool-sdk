/**
 * @test-kind unit
 * Real:   readFundingLanding, simulateInscribe and executeInscribe,
 *         simulateMint and executeMint (consentedMint), recommendFunding,
 *         asset-consent.ts
 * Faked:  the content scan and the coin read (ContentScanPort,
 *         CatUtxoContentPort), the wallet's signature, the broadcast
 * Proves: without a sat source an inscribe puts its inscription onto the
 *         funding coin's first sat (or the one at satOffset), and a mint puts
 *         its cat onto the funding coin's first sat. What already sits there,
 *         a cat or an ord inscription, is read with its position. Where that
 *         sat stays the wallet's own it is told as information and never
 *         gates; where it leaves it is stated word for word and refused until
 *         the token of exactly that request is passed (a reinscription only
 *         for an inscription onto an ord inscription). A coin that could not
 *         be read is unchecked, never clean; a mint onto a cat is refused.
 *         Among the coins with named assets, one with an inscription or a cat
 *         is recommended only when no other covers.
 */
import { shortenIdentifier } from '../cat21-fee/coin-card.js';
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
import { consentRequestsOf, readFundingLanding } from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';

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
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
};
/** The scan names what the coin carries, so it stands behind a notice. */
const scanNaming = (detail: Partial<UtxoAssetDetail>): ContentScanPort => ({
  classify: async (outpoint) => outpoint === FUNDING ? { verdict: 'has-assets', assets: { ...NOTHING, ...detail } } : 'clean',
});
/** The scan's detail for the assets the read places: both read the same ord. */
const detailOf = (assets: CatUtxoAsset[]): Partial<UtxoAssetDetail> => ({
  inscriptionIds: assets.flatMap((a) => (a.kind === 'inscription' ? [a.inscriptionId] : [])),
  catIds: assets.flatMap((a) => (a.kind === 'cat' ? [a.catId] : [])),
  cats: assets.flatMap((a) => (a.kind === 'cat' ? [{ catId: a.catId, number: a.number, sat: a.sat }] : [])),
});
const readSaying = (content: Partial<CatUtxoContent> | Error): CatUtxoContentPort & { reads: string[] } => {
  const reads: string[] = [];
  return {
    reads,
    inspectCatUtxo: async (outpoint) => {
      reads.push(outpoint);
      if (content instanceof Error) throw content;
      return { indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, ...content };
    },
  };
};
const refusalOf = async (p: Promise<unknown>): Promise<InscribeInputError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(InscribeInputError);
  return err as InscribeInputError;
};

describe('readFundingLanding reads what sits on the sat the new inscription or cat goes onto', () => {
  const coin = { txid: FUNDING_TXID, vout: 0, bucket: 'assets' };

  it('a clean coin is not read and leaves nothing', async () => {
    const port = readSaying(new Error('must not be read'));
    expect(await readFundingLanding({ ...coin, bucket: 'clean' }, 0, 'inscribe', port)).toBeNull();
    expect(port.reads).toEqual([]);
  });

  it('an inscription at the offset is placed on the chosen sat, named as ord names it', async () => {
    const leaving = await readFundingLanding(coin, 0, 'inscribe', readSaying({ assets: [inscriptionAt(0)] }));
    expect(leaving && { role: leaving.role, outpoint: leaving.outpoint, placed: leaving.placed, unchecked: leaving.unchecked, code: leaving.refusal.code })
      .toEqual({ role: 'funding', outpoint: FUNDING, placed: [{ kind: 'inscription', id: OTHER, link: { kind: 'inscription', ref: OTHER }, text: `Inscription ${OTHER}`, offset: 0n, onChosenSat: true }], unchecked: false, code: 'funding-sat-unconfirmed' });
  });

  it('the offset is the one asked for: an inscription at 1000 counts for satOffset 1000, not for 0', async () => {
    const port = readSaying({ assets: [inscriptionAt(1_000)] });
    expect((await readFundingLanding(coin, 1_000, 'inscribe', port))?.placed).toEqual([{ kind: 'inscription', id: OTHER, link: { kind: 'inscription', ref: OTHER }, text: `Inscription ${OTHER}`, offset: 1_000n, onChosenSat: true }]);
    // For the first sat the inscription is read too, as away from the landing sat.
    expect((await readFundingLanding(coin, 0, 'inscribe', port))?.placed.map((p) => p.onChosenSat)).toEqual([false]);
  });

  it('a mint names an ord inscription on its first sat', async () => {
    const leaving = await readFundingLanding(coin, 0, 'mint', readSaying({ assets: [inscriptionAt(0)] }));
    expect(leaving?.placed).toEqual([{ kind: 'inscription', id: OTHER, link: { kind: 'inscription', ref: OTHER }, text: `Inscription ${OTHER}`, offset: 0n, onChosenSat: true }]);
  });

  it('a mint onto a sat that already carries a cat is refused outright', async () => {
    const err = await refusalOf(readFundingLanding(coin, 0, 'mint', readSaying({ assets: [catAt(0), inscriptionAt(0)] })));
    expect({ code: err.code, requests: consentRequestsOf(err), userMessage: err.userMessage }).toEqual({
      code: 'funding-sat-unconfirmed', requests: [],
      userMessage: 'The coin paying for this mint carries Cat #42\u00a0on the sat the new cat goes onto, so it is not used.',
    });
  });

  it('a failed read and a coin an index has not caught up with are unchecked, never clean', async () => {
    const answers: Array<Partial<CatUtxoContent> | Error> = [
      new Error('ord down'),
      { indexed: false },
    ];
    for (const answer of answers) {
      const leaving = await readFundingLanding(coin, 0, 'inscribe', readSaying(answer));
      expect(leaving && { unchecked: leaving.unchecked, placed: leaving.placed, code: leaving.refusal.code })
        .toEqual({ unchecked: true, placed: [], code: 'funding-sat-unconfirmed' });
    }
  });
  it('an asset without a position is refused outright: no request, nothing to confirm', async () => {
    const err = await refusalOf(readFundingLanding(coin, 0, 'mint', readSaying({ assets: [catAt(5), { ...inscriptionAt(0), satpoint: null }] })));
    expect({ code: err.code, requests: consentRequestsOf(err), userMessage: err.userMessage }).toEqual({
      code: 'funding-sat-unconfirmed', requests: [],
      userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(OTHER)}, which has no position on the coin, so it is not used.`,
    });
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
    scan: scanNaming(detailOf(assets)),
    catUtxoContent: readSaying({ assets }),
  });
  const SENTENCE = nb(`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(OTHER)}, and both go to the recipient (${FOREIGN}).`);

  it('simulate refuses with the reinscription stated; with its token it is ready and carries the request', async () => {
    const err = await refusalOf(simulateInscribe(params(), ports([inscriptionAt(0)])));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, role: request.role, reason: request.reason, statements: request.statements, userMessage: err.userMessage }).toEqual({
      code: 'funding-sat-unconfirmed', role: 'funding', reason: 'reinscription', statements: [SENTENCE],
      // userMessage keeps a number and the next word on one line (keepNumbersOnOneLine): a non-breaking space.
      userMessage: `The coin paying for this inscription carries Inscription ${shortenIdentifier(OTHER)}\u00a0on the sat the new inscription goes onto. Confirm it below to use this coin.`,
    });
    const sim = await simulateInscribe(params({ assetConsents: [{ token: request.token }] }), ports([inscriptionAt(0)]));
    expect({ status: sim.status, requests: sim.assetConsentRequests }).toEqual({ status: 'asset-notice', requests: [request] });
  });

  it('back to the wallet\'s own payment address: no request, told as information, and the inscribe goes on', async () => {
    const sim = await simulateInscribe(params({ recipientAddress: paymentAddress }), ports([inscriptionAt(0)]));
    expect({ status: sim.status, requests: sim.assetConsentRequests, info: sim.landingInfo }).toEqual({
      status: 'asset-notice', requests: [],
      info: [`The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(OTHER)}. Both stay yours.`],
    });
  });

  it('a cat on the first sat, inscribed to the wallet\'s ordinals address: no request, the cat is not lost', async () => {
    const sim = await simulateInscribe(params({ recipientAddress: FOREIGN_2, ownAddresses: [FOREIGN_2] }), ports([catAt(0)]));
    expect({ status: sim.status, requests: sim.assetConsentRequests, info: sim.landingInfo }).toEqual({
      status: 'asset-notice', requests: [],
      info: ['The new inscription is inscribed on the sat of Cat #42. Cat #42\u00a0is not lost: it stays yours and now also carries the new inscription.'],
    });
  });

  it('a cat on the first sat, inscribed to someone else: confirmed, and not as a reinscription', async () => {
    const err = await refusalOf(simulateInscribe(params(), ports([catAt(0)])));
    const [request] = consentRequestsOf(err);
    expect({ reason: request.reason, statements: request.statements }).toEqual({
      reason: 'funding-sat-unconfirmed',
      statements: [nb(`I know that Cat #42 goes to the recipient (${FOREIGN}), together with the new inscription on its sat.`)],
    });
  });

  it('the information is never a gate: the wallet signs with no confirmation given', async () => {
    const prompt = jest.fn(async (u: { base64: string }) => {
      const psbt = btc.Transaction.fromPSBT(base64.decode(u.base64));
      psbt.signIdx(PAYMENT_PRIV, 0);
      psbt.finalize();
      return base64.encode(psbt.toPSBT(0));
    });
    await executeInscribe({ ...params({ recipientAddress: paymentAddress }), ordinalsAddress: 'bc1pown' }, { ...ports([inscriptionAt(0)]), transport: recordingInscribeTransport(), promptForSignedPsbt: prompt }, { assetSpend: 'after-notice' });
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('satOffset moves the sat: an inscription at 1000 is a reinscription for satOffset 1000; for the first sat it is no reinscription, and it lands in the reveal fee, so it needs a box', async () => {
    const err = await refusalOf(simulateInscribe(params({ satOffset: 1_000 }), ports([inscriptionAt(1_000)])));
    expect(consentRequestsOf(err)[0].statements).toEqual([SENTENCE]);
    // The commit output carries sat 1000 into the reveal, whose sats past the postage are its fee.
    const atFirst = await refusalOf(simulateInscribe(params(), ports([inscriptionAt(1_000)])));
    expect(consentRequestsOf(atFirst)[0].statements).toEqual([nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the miner as fee and is lost.`)]);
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
      executeInscribe({ ...params(over), ordinalsAddress: 'bc1pown' }, { ...ports([inscriptionAt(0)]), transport: recordingInscribeTransport(), promptForSignedPsbt: prompt }, { assetSpend: 'after-notice' });

    expect((await refusalOf(run({}))).code).toBe('funding-sat-unconfirmed');
    // The token was given for the request to FOREIGN: for FOREIGN_2 it matches no request, which is said as such.
    expect((await refusalOf(run({ recipientAddress: FOREIGN_2, assetConsents: [{ token: request.token }] }))).code).toBe('asset-consent-stale');
    expect(prompt).not.toHaveBeenCalled();
    await run({ assetConsents: [{ token: request.token }] });
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('a coin that could not be read is refused as unchecked', async () => {
    // A scan that names no inscription or cat: nothing says what is on the coin.
    const err = await refusalOf(simulateInscribe(params(), { ...ports([]), scan: scanNaming({ runeNames: ['UNCOMMONGOODS'] }), catUtxoContent: readSaying(new Error('ord down')) }));
    expect({ code: err.code, unchecked: consentRequestsOf(err)[0].unchecked !== null }).toEqual({ code: 'funding-sat-unconfirmed', unchecked: true });
  });

  it('an unchecked coin names the miner once, though its sats pay the commit fee and the reveal fee', async () => {
    const unread = { ...ports([]), scan: scanNaming({ runeNames: ['UNCOMMONGOODS'] }), catUtxoContent: readSaying(new Error('ord down')) };
    const toOwn = consentRequestsOf(await refusalOf(simulateInscribe(params({ recipientAddress: paymentAddress }), unread)))[0];
    const toForeign = consentRequestsOf(await refusalOf(simulateInscribe(params(), unread)))[0];
    expect({ own: toOwn.statements, ownFees: toOwn.unchecked?.destinations.filter((d) => d.kind === 'fee').length, foreign: toForeign.statements }).toEqual({
      own: [nb('I know that the contents of this coin could not be checked, and whatever is on it goes to the miner as fee, where it is lost.')],
      ownFees: 1,
      foreign: [
        nb(`I know that Rune UNCOMMONGOODS (amount unknown) goes to the recipient (${FOREIGN}).`),
        nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`),
      ],
    });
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
    scan: scanNaming(detailOf(assets)),
    catUtxoContent: readSaying({ assets }),
  });
  const signer = () => {
    const calls: unknown[] = [];
    return { calls, port: { sign: async (_p: Uint8Array, i: 'all' | number[]) => { calls.push(i); return { hex: 'mintsigned', weight: 500 }; } } as SignPort };
  };
  const broadcast: BroadcastPort = { broadcast: async () => ({ txid: 'mint-txid', channel: 'mempool' as const }) };

  it('a cat on the first sat: refused outright, no request', async () => {
    const err = await refusalOf(simulateMint(params(), ports([catAt(0)])));
    expect({ code: err.code, requests: consentRequestsOf(err) }).toEqual({ code: 'funding-sat-unconfirmed', requests: [] });
  });

  it('an ord inscription on the first sat, minted to someone else: the inscription is stated by its id, refused until confirmed', async () => {
    const err = await refusalOf(simulateMint(params(), ports([inscriptionAt(0)])));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, role: request.role, action: request.action, reason: request.reason, statements: request.statements, userMessage: err.userMessage }).toEqual({
      code: 'funding-sat-unconfirmed', role: 'funding', action: 'mint', reason: 'funding-sat-unconfirmed',
      statements: [nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the recipient (${FOREIGN}), together with the new cat on its sat.`)],
      userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(OTHER)}\u00a0on the sat the new cat goes onto. Confirm it below to use this coin.`,
    });
    const sim = await simulateMint(params({ assetConsents: [{ token: request.token }] }), ports([inscriptionAt(0)]));
    expect(sim.assetConsentRequests).toEqual([request]);
  });

  it('an ord inscription on the first sat, minted to the wallet\'s ordinals address: no request, the inscription is not lost', async () => {
    const sim = await simulateMint(params({ recipientAddress: FOREIGN_2, ownAddresses: [FOREIGN_2] }), ports([inscriptionAt(0)]));
    expect({ requests: sim.assetConsentRequests, info: sim.landingInfo }).toEqual({
      requests: [],
      info: [`The new cat is minted on the sat of Inscription ${shortenIdentifier(OTHER)}. It is not lost: it stays yours and now also carries the new cat.`],
    });
  });

  it('an unchecked coin: the one transaction names the recipient and the miner once each', async () => {
    const err = await refusalOf(simulateMint(params(), { ...ports([]), scan: scanNaming({ runeNames: ['UNCOMMONGOODS'] }), catUtxoContent: readSaying(new Error('ord down')) }));
    expect(consentRequestsOf(err)[0].statements).toEqual([
      nb(`I know that Rune UNCOMMONGOODS (amount unknown) goes to the recipient (${FOREIGN}).`),
      nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`),
    ]);
  });

  it('assets elsewhere on the coin: nothing to confirm', async () => {
    expect((await simulateMint(params(), ports([catAt(1_000), inscriptionAt(2_000)]))).assetConsentRequests).toEqual([]);
  });

  it('execute signs nothing without the token and signs once with it', async () => {
    const [request] = consentRequestsOf(await refusalOf(simulateMint(params(), ports([inscriptionAt(0)]))));
    const sign = signer();
    const run = (over: Partial<MintCoreParams>) =>
      executeMint(params(over), { ...ports([inscriptionAt(0)]), sign: sign.port, broadcast }, { assetSpend: 'after-notice' });
    expect((await refusalOf(run({}))).code).toBe('funding-sat-unconfirmed');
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
