/**
 * @test-kind unit
 * Real:   Cat21MintOrchestrator, InscribeMintOrchestrator, Cat21TransferOrchestrator, Cat21AcceptBidOrchestrator, the PSBT builders
 * Faked:  the coin list, the content scan and the coin read, answering in the ports' declared types
 * Proves: a confirmation belongs to the request on screen: after another account, another coin or a reset the same
 *         request is asked again; a new calculation that ends with the same request keeps the confirmation, also one
 *         given while it runs
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import type { AssetConsentRequest } from './asset-consent.js';
import { parseCatId } from './cat-id.js';
import type { CatUtxoAsset, CatUtxoContentPort } from './cat-utxo-content.js';
import { normalizeInscriptionId } from './inscription-id.js';
import type { ContentScanPort } from './ports.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PUBS = ['0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b', '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'];
const walletOf = (pub: string) => ({
  type: KnownOrdinalWalletType.cat21wallet, paymentPublicKey: pub, ordinalsPublicKey: pub.slice(2),
  paymentAddress: btc.p2wpkh(hex.decode(pub), btc.NETWORK).address!, ordinalsAddress: btc.p2tr(hex.decode(pub.slice(2)), undefined, btc.NETWORK).address!,
});
const [FIRST, SECOND] = PUBS.map(walletOf);
const FOREIGN = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, btc.NETWORK).address!;

/** Two coins that cover every action here, each with an inscription of its own on its last sat. */
const [COIN, OTHER_COIN]: TxnOutput[] = ['a', 'b'].map((c) => ({ txid: c.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } }));
const inscriptionOn = (outpoint: string) => normalizeInscriptionId(`${outpoint.slice(0, 64)}i0`);
const CAT = { txid: 'f'.repeat(64), vout: 0, value: 546, catNumber: 1, catId: '9'.repeat(64) };
const OTHER_CAT = { ...CAT, txid: 'e'.repeat(64) };
const CAT_ID = parseCatId('9'.repeat(64));
const isCat = (outpoint: string) => [CAT, OTHER_CAT].some((c) => outpoint.startsWith(c.txid));
/** `beside`: how far from the cat's sat the inscription on its coin sits. */
const assetsOn = (outpoint: string, beside: number): CatUtxoAsset[] => (isCat(outpoint)
  ? [{ kind: 'cat', catId: CAT_ID, number: 1, satpoint: `${outpoint}:0`, sat: null }, { kind: 'inscription', inscriptionId: inscriptionOn(outpoint), number: 7, satpoint: `${outpoint}:${beside}`, sat: null }]
  : [{ kind: 'inscription', inscriptionId: inscriptionOn(outpoint), number: 7, satpoint: `${outpoint}:199999`, sat: null }]);
const reading = (beside: number): CatUtxoContentPort => ({
  inspectCatUtxo: async (outpoint) => ({ indexed: true, assets: assetsOn(outpoint, beside), runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: 546 }),
});
const naming: ContentScanPort = {
  classify: async (outpoint) => ({ verdict: 'has-assets', assets: { inscriptionIds: [inscriptionOn(outpoint)], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } }),
};
const deps = (scan: ContentScanPort, beside = 0) => ({
  openSends: openSendsWithoutNode(),
  getUtxos: async () => [COIN, OTHER_COIN], scan, network: Network.Mainnet, fundingTopology: 'derive' as const, catUtxoContent: reading(beside),
  broadcast: async () => 'txid', txStatus: async () => 'missing' as const, history: memoryWalletHistory(), transport: recordingInscribeTransport(),
});

/** A signed bid on `cat`, which belongs to FIRST. */
function bidOn(cat: { txid: string; vout: number; value: number }): string {
  const key = new Uint8Array(32).fill(0x22);
  const pub = secp256k1.getPublicKey(key, true);
  const payment = btc.p2wpkh(pub, btc.NETWORK).address!;
  const { psbt } = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
    sellerInput: { txid: cat.txid, vout: cat.vout, value: cat.value, scriptPubKey: btc.p2tr(hex.decode(FIRST.ordinalsPublicKey), undefined, btc.NETWORK).script },
    buyerInputs: [prepareBidBuyerInput({ utxo: { ...COIN, value: 100_000 }, paymentPublicKey: pub, paymentAddress: payment, isSimulation: false, network: Network.Mainnet })],
    destinations: { buyerReceiveAddress: FOREIGN, sellerPaymentAddress: FIRST.paymentAddress, buyerChangeAddress: payment },
    priceSats: 21_000, feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(psbt);
  tx.signIdx(key, 1);
  return base64.encode(tx.toPSBT());
}

interface Page {
  connect(wallet: typeof FIRST | null): Promise<void>;
  /** Fills the form as a person does, with the coin the request is about. */
  fill(): void;
  otherCoin(): void;
  recalculate(): void;
  reset(): void;
  confirm(tokens: string[]): void;
  /** The requests on screen, whether they are confirmed, and whether the calculation is finished. */
  look(): { requests: AssetConsentRequest[]; given: boolean; settled: boolean };
}
const listed = (request: AssetConsentRequest | null) => (request ? [request] : []);

const PAGES: Array<[string, () => Page]> = [
  ['mint', () => {
    const o = new Cat21MintOrchestrator(deps(naming));
    let rate = 10;
    return {
      connect: (w) => o.setWallet(w), fill: () => { o.setFeeRate(rate); o.setSelectedUtxo(COIN); }, otherCoin: () => o.setSelectedUtxo(OTHER_COIN),
      recalculate: () => o.setFeeRate(++rate), reset: () => o.reset(), confirm: (t) => o.setAssetConsents(t.map((token) => ({ token }))),
      look: () => { const s = o.getSnapshot(); return { requests: s.assetConsentRequests, given: s.assetConsentGiven, settled: s.previewUpToDate }; },
    };
  }],
  ['inscribe', () => {
    const o = new InscribeMintOrchestrator(deps(naming));
    let rate = 10;
    return {
      connect: (w) => o.setWallet(w),
      fill: () => { o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello'), contentType: 'text/plain' }, recipient: FOREIGN }); o.setFeeRate(rate); o.setSelectedUtxo(COIN); },
      otherCoin: () => o.setSelectedUtxo(OTHER_COIN), recalculate: () => o.setFeeRate(++rate), reset: () => o.reset(), confirm: (t) => o.setAssetConsents(t.map((token) => ({ token }))),
      look: () => { const s = o.getSnapshot(); return { requests: s.assetConsentRequests, given: s.assetConsentGiven, settled: s.previewUpToDate }; },
    };
  }],
  ['transfer', () => {
    const o = new Cat21TransferOrchestrator(deps({ classify: async () => 'clean' }, 400));
    let rate = 10;
    return {
      connect: (w) => o.setWallet(w), fill: () => { o.setCatUtxo(CAT); o.setRecipientAddress(FOREIGN); o.setFeeRate(rate); }, otherCoin: () => o.setCatUtxo(OTHER_CAT),
      recalculate: () => o.setFeeRate(++rate), reset: () => o.reset(), confirm: (t) => o.setAssetConsents(t.map((token) => ({ token }))),
      look: () => { const s = o.getSnapshot(); return { requests: listed(s.assetConsentRequest), given: s.assetConsentGiven, settled: s.previewUpToDate }; },
    };
  }],
  ['accept a bid', () => {
    const o = new Cat21AcceptBidOrchestrator({ ...deps(naming), broadcast: async () => ({ txid: 'txid', channel: 'mempool' as const }) });
    let floor = 1_000;
    const show = (cat: typeof CAT) => {
      o.setExpectedCatUtxo(cat);
      o.setExpectedNames({ catIds: [CAT_ID], inscriptionIds: [] });
      o.setExpectedSellerPaymentAddress(toPaymentAddress(FIRST.paymentAddress));
      o.setFloorPriceSats(floor);
      o.setPastedBid(bidOn(cat));
    };
    return {
      connect: async (w) => o.setWallet(w), fill: () => show(CAT), otherCoin: () => show(OTHER_CAT), recalculate: () => o.setFloorPriceSats(++floor), reset: () => o.reset(),
      confirm: (t) => o.setAssetConsents(t.map((token) => ({ token }))),
      look: () => { const s = o.getSnapshot(); return { requests: listed(s.assetConsentRequest), given: s.assetConsentGiven, settled: s.catUtxoContent !== null }; },
    };
  }],
];

/** Runs until the page has finished calculating and asks something. */
async function asked(page: Page): Promise<string[]> {
  for (let i = 0; i < 20_000; i++) {
    await new Promise((r) => setTimeout(r, 0));
    const { requests, settled } = page.look();
    if (settled && requests.length > 0) return requests.map((r) => r.token);
  }
  throw new Error('nothing was asked');
}
async function confirmed(page: Page): Promise<string[]> {
  await page.connect(FIRST);
  page.fill();
  const tokens = await asked(page);
  expect(page.look().given).toBe(false);
  page.confirm(tokens);
  expect(await asked(page)).toEqual(tokens);
  expect(page.look().given).toBe(true);
  return tokens;
}

describe.each(PAGES)('%s: a confirmation belongs to the request on screen', (_name, open) => {
  const returns: Array<[string, (page: Page) => Promise<void>]> = [
    ['disconnected and connected again', async (p) => { await p.connect(null); await p.connect(FIRST); p.fill(); }],
    ['another account and back', async (p) => { await p.connect(SECOND); await p.connect(FIRST); p.fill(); }],
    ['another coin and back', async (p) => { p.otherCoin(); await asked(p); p.fill(); }],
    ['a reset and the same form again', async (p) => { p.reset(); p.fill(); }],
  ];

  it.each(returns)('%s: the same request is asked again', async (_what, leaveAndReturn) => {
    const page = open();
    const tokens = await confirmed(page);
    await leaveAndReturn(page);
    expect(await asked(page)).toEqual(tokens);
    expect(page.look().given).toBe(false);
  });

  it('a new calculation that ends with the same request keeps the confirmation', async () => {
    const page = open();
    const tokens = await confirmed(page);
    page.recalculate();
    expect(await asked(page)).toEqual(tokens);
    expect(page.look().given).toBe(true);
  });

  it('a confirmation given while the calculation runs stays, and the request stays on screen meanwhile', async () => {
    const page = open();
    await page.connect(FIRST);
    page.fill();
    const tokens = await asked(page);
    page.recalculate();
    expect(page.look().requests.map((r) => r.token)).toEqual(tokens);
    page.confirm(tokens);
    expect(await asked(page)).toEqual(tokens);
    expect(page.look().given).toBe(true);
  });
});
