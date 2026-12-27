/**
 * @test-kind unit
 * Real:   inspectCatUtxoViaOrd, readFundingLanding, previewMint, the built coin answers
 * Faked:  fetch (answering from routesForCoinAnswers), the content scan (port)
 * Proves: an inscription or a cat /output lists but the index cannot find by id (404) is read as not found, a record
 *         without a satpoint on the coin is not; the funding coin is then refused outright with its own code
 *         ('funding-inscription-not-found') and a sentence that says the index cannot find it, for a mint, an
 *         inscribe and several inscriptions; a mix with an asset that has a record but no position keeps the
 *         position sentence; previewMint hands the refusal back beside the coins, the coin marked 'hard'.
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { cat21OrdKeyOfCat } from '../cat21-ord/cat21-ord-cat-key.js';
import { inspectCatUtxoViaOrd } from '../cat21-ord/inspect-cat-utxo.js';
import { builtCoinAnswers, routesForCoinAnswers } from '../cat21-mint/coin-answers.fixtures.js';
import { normalizeInscriptionId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint } from '../cat21-core/mint.core.js';
import { shortenIdentifier } from '../cat21-fee/coin-card.js';
import { SCAN_WITHOUT_PALINDROMES as SCAN } from '../testing/content-scan.js';
import { readFundingLanding } from './inscribe-asset-consent.js';

const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21-ord.test', esploraApiUrl: 'https://electrs.test' };
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

const X = '4'.repeat(64);
const OUTPOINT = `${X}:0`;
const A = normalizeInscriptionId(`${'5'.repeat(64)}i0`);
const B = normalizeInscriptionId(`${'6'.repeat(64)}i0`);
const CAT_KEY = cat21OrdKeyOfCat(parseCatId('7'.repeat(64)));

function serve(routes: Record<string, unknown>): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const body = routes[String(input)];
    return body === undefined
      ? ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not found' } as unknown as Response)
      : ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response);
  }) as typeof fetch;
}

const notFound = (id: typeof A): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: id, number: null, satpoint: null, sat: null, notFound: true });
const noPosition = (id: typeof A): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: id, number: 1, satpoint: null, sat: null });
const reading = (assets: CatUtxoAsset[]): CatUtxoContentPort => ({ inspectCatUtxo: async () => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) });
const refusalOf = async (assets: CatUtxoAsset[], action: 'mint' | 'inscribe') => {
  try {
    await readFundingLanding({ txid: X, vout: 0 }, 0, action, reading(assets));
    return null;
  } catch (err) {
    const e = err as { code: string; userMessage: string; message: string };
    return { code: e.code, userMessage: e.userMessage.replace(/ /g, ' '), message: e.message };
  }
};

describe('an inscription /output lists that the index cannot find by id', () => {
  it('the read tells a 404 apart from a record without a position on the coin', async () => {
    const coin = builtCoinAnswers({ outpoint: OUTPOINT, value: 60_000, inscriptions: [{ id: A, offset: 0 }, { id: B, offset: 10 }] });
    const routes = routesForCoinAnswers(coin, urls);
    delete routes[`${urls.ordApiUrl}/inscription/${A}`];
    routes[`${urls.ordApiUrl}/inscription/${B}`] = { ...(routes[`${urls.ordApiUrl}/inscription/${B}`] as object), satpoint: `${'9'.repeat(64)}:0:0` };
    serve(routes);
    const content = await inspectCatUtxoViaOrd(OUTPOINT, { ...urls, contentScan: SCAN });
    expect(content.assets.map((a) => ({ id: a.kind === 'inscription' ? a.inscriptionId : null, satpoint: a.satpoint, notFound: a.notFound ?? false })))
      .toEqual([{ id: A, satpoint: null, notFound: true }, { id: B, satpoint: null, notFound: false }]);
  });

  it('a listed cat cat21-ord cannot find by id is told apart the same way', async () => {
    const coin = builtCoinAnswers({ outpoint: OUTPOINT, value: 60_000, cats: [{ key: CAT_KEY, number: 7, offset: 0 }] });
    const routes = routesForCoinAnswers(coin, urls);
    delete routes[`${urls.cat21OrdApiUrl}/inscription/${CAT_KEY}`];
    serve(routes);
    const content = await inspectCatUtxoViaOrd(OUTPOINT, { ...urls, contentScan: SCAN });
    expect(content.assets.map((a) => ({ kind: a.kind, satpoint: a.satpoint, notFound: a.notFound ?? false })))
      .toEqual([{ kind: 'cat', satpoint: null, notFound: true }]);
  });

  it('mint, inscribe and two inscriptions: refused outright with their own sentence', async () => {
    expect({
      mint: await refusalOf([notFound(A)], 'mint'),
      inscribe: (await refusalOf([notFound(A)], 'inscribe'))?.userMessage,
      two: (await refusalOf([notFound(A), notFound(B)], 'mint'))?.userMessage,
    }).toEqual({
      mint: {
        code: 'funding-inscription-not-found',
        userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(A)}, but the index cannot find it right now, so the coin is not used. Try again in a moment.`,
        message: `funding ${OUTPOINT}: inscription ${A} listed on the output, not found by id, refused`,
      },
      inscribe: `The coin paying for this inscription carries Inscription ${shortenIdentifier(A)}, but the index cannot find it right now, so the coin is not used. Try again in a moment.`,
      two: `The coin paying for this mint carries Inscription ${shortenIdentifier(A)} and Inscription ${shortenIdentifier(B)}, but the index cannot find them right now, so the coin is not used. Try again in a moment.`,
    });
  });

  it('with an asset that has a record but no position on the coin, the position sentence stays', async () => {
    expect(await refusalOf([notFound(A), noPosition(B)], 'mint')).toEqual({
      code: 'funding-sat-unconfirmed',
      userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(A)} and Inscription ${shortenIdentifier(B)}, which have no position on the coin, so it is not used.`,
      message: `funding ${OUTPOINT}: inscription ${A} and inscription ${B} has no position on it, refused`,
    });
  });

  it('previewMint hands it back beside the coins, the coin refused outright', async () => {
    const scure = toScureNetwork(Network.Mainnet);
    const PUB = secp256k1.getPublicKey(new Uint8Array(32).fill(0xab), true);
    const scan: ContentScanPort = { classify: async () => ({ verdict: 'has-assets', assets: { inscriptionIds: [A], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } as UtxoAssetDetail }) };
    const { simulation, refusal } = await previewMint({
      walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet, paymentPublicKey: PUB, paymentAddress: btc.p2wpkh(PUB, scure).address!,
      recipientAddress: btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!,
      ownAddresses: [], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address',
    }, { utxos: { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] }, scan, catUtxoContent: reading([notFound(A)]) });
    expect({ code: refusal?.code, kind: simulation.recommendation.recommended?.landingRefusal?.kind, usable: simulation.recommendedUsable, requests: simulation.assetConsentRequests })
      .toEqual({ code: 'funding-inscription-not-found', kind: 'hard', usable: false, requests: [] });
  });
});
