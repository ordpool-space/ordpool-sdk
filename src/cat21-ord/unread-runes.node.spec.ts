/**
 * @test-kind unit
 * Real:   Cat21AcceptBidOrchestrator, acceptBid, inspectCatUtxoViaOrd, classifyOutpoint, the bid builder and validator,
 *         a buyer's signature, the watch-only signer that hands a PSBT out
 * Faked:  fetch: both ords and electrs, in the captured shapes; the person at the wallet, the sending
 * Proves: a bid with a runestone is refused while ord has not said which runes are on the seller's coin, because the
 *         runestone can send them anywhere: nothing can be confirmed, a person and an agent are told to try again, and
 *         once ord has answered the next click goes on. Once ord has said there are none, or without a runestone, the
 *         rest of an unread coin is confirmed as ever.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { acceptBid } from '../cat21-core/accept-bid.core.js';
import type { AssetConsent } from '../cat21-core/asset-consent.js';
import { CatUtxoRefusedError, parseCatId, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { cleanOutputFixture } from '../cat21-mint/utxo-content.fixtures.js';
import { Network } from '../network.js';
import { SCAN_WITHOUT_PALINDROMES } from '../testing/content-scan.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { cat21OrdKeyOfCat } from './cat21-ord-cat-key.js';
import { inspectCatUtxoViaOrd } from './inspect-cat-utxo.js';

const ORD = 'https://ord.test';
const CAT21ORD = 'https://cat21ord.test';
const ESPLORA = 'https://esplora.test/api';
const SELLER = new Uint8Array(32).fill(2);
const BUYER = new Uint8Array(32).fill(1);
const SELLER_KEY = schnorr.getPublicKey(SELLER);
const SELLER_COIN = btc.p2tr(SELLER_KEY, undefined, btc.NETWORK);
const PAID_TO = btc.p2wpkh(secp256k1.getPublicKey(SELLER, true), btc.NETWORK).address!;
const BUYER_PUB = secp256k1.getPublicKey(BUYER, true);
const BUYER_PAYS_FROM = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVES = btc.p2tr(schnorr.getPublicKey(BUYER), undefined, btc.NETWORK).address!;
const COIN = { txid: 'a'.repeat(64), vout: 0 };
const CAT = parseCatId(COIN.txid);
const VALUE = cleanOutputFixture().ord.value!;
const PRICE = 21_000;
const RUNE = { 'UNCOMMON•GOODS': { amount: 2500, divisibility: 0, symbol: '¤' } };
/** OP_RETURN OP_13 and one push: a runestone (its content is not read). */
const RUNESTONE = hex.decode('6a5d0100');
const TRY_AGAIN = 'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.';

afterEach(() => { jest.restoreAllMocks(); });

/** What differs from two indexes that have read the coin: a body's fields, or the status of an error. */
interface Answers { ord?: object | number; cat21Ord?: object | number; inscription?: number }
/** `Output` of an ord that has not reached the coin's block: the value from the node, its own lists empty (`get_output_info`, `src/index.rs`). */
const BEHIND = { indexed: false, inscriptions: [], runes: {}, sat_ranges: null };

/** Both ords and electrs; what they answer can be changed with `now`. */
function indexes(first: Answers) {
  const state = { now: first };
  const fixture = cleanOutputFixture();
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const { ord = {}, cat21Ord = {}, inscription } = state.now;
    const cats = { cats: [cat21OrdKeyOfCat(CAT)] };
    const answer = url.includes('/outspend/') ? { spent: false }
      : url.includes('/inscription/') ? inscription ?? { satpoint: `${COIN.txid}:0:0`, sat: null, number: 1 }
        : url.startsWith(CAT21ORD) ? (typeof cat21Ord === 'number' ? cat21Ord : { ...fixture.cat21Ord, ...cats, ...cat21Ord })
          : typeof ord === 'number' ? ord : { ...fixture.ord, ...ord };
    return typeof answer === 'number' ? new Response('down', { status: answer }) : new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  });
  return state;
}
const port: CatUtxoContentPort = {
  inspectCatUtxo: (outpoint) => inspectCatUtxoViaOrd(outpoint, { ordApiUrl: ORD, cat21OrdApiUrl: CAT21ORD, esploraApiUrl: ESPLORA, contentScan: SCAN_WITHOUT_PALINDROMES }),
};

function bid(extra: Uint8Array | null): Uint8Array {
  const { psbt } = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
    sellerInput: { ...COIN, value: VALUE, scriptPubKey: SELLER_COIN.script },
    buyerInputs: [prepareBidBuyerInput({
      utxo: { txid: 'b'.repeat(64), vout: 0, value: VALUE + 100_000, status: { confirmed: true } },
      paymentPublicKey: BUYER_PUB, paymentAddress: BUYER_PAYS_FROM, isSimulation: false, network: Network.Mainnet,
    })],
    destinations: { buyerReceiveAddress: BUYER_RECEIVES, sellerPaymentAddress: PAID_TO, buyerChangeAddress: BUYER_PAYS_FROM },
    priceSats: PRICE, feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownOutputs: true });
  if (extra) tx.addOutput({ script: extra, amount: 0n });
  tx.signIdx(BUYER, 1);
  return tx.toPSBT();
}

/** The refusal, or 'asked' once the seller's wallet is asked to sign. */
async function accept(extra: Uint8Array | null, assetConsents?: AssetConsent[]): Promise<CatUtxoRefusedError | 'asked'> {
  let isAsked = false;
  const err: unknown = await acceptBid({
    walletType: KnownOrdinalWalletType.xpub, network: Network.Mainnet, ordinalsAddress: SELLER_COIN.address!, ordinalsPublicKey: hex.encode(SELLER_KEY),
    bidPsbt: bid(extra), expectedSellerUtxo: COIN, expectedCatIds: [CAT], expectedInscriptionIds: [],
    floorPriceSats: PRICE, expectedSellerPaymentAddress: toPaymentAddress(PAID_TO), assetConsents,
  }, {
    catUtxoContent: port,
    broadcast: { broadcast: async () => { throw new Error('nothing is sent here'); } },
    onWalletAsked: () => { isAsked = true; },
    promptForSignedPsbt: async () => { throw new Error('the seller closed the wallet'); },
  }).then(() => null, (e: unknown) => e);
  if (isAsked) return 'asked';
  if (err instanceof CatUtxoRefusedError) return err;
  throw err;
}
const refused = async (extra: Uint8Array | null): Promise<CatUtxoRefusedError> => {
  const outcome = await accept(extra);
  if (outcome === 'asked') throw new Error('the wallet was asked');
  return outcome;
};

describe('a bid with a runestone', () => {
  it.each<[string, Answers]>([
    ['ord has not read the coin yet', { ord: BEHIND }],
    ['ord keeps no index of runes', { ord: { runes: null } }],
  ])('%s: refused, nothing to confirm, a person and an agent are told to try again', async (_, answers) => {
    indexes(answers);
    const { reason, consentRequest, userMessage, agentMessage } = await refused(RUNESTONE);
    expect({ reason, consentRequest, userMessage, agentMessage }).toEqual({ reason: 'content-unknown', consentRequest: null, userMessage: TRY_AGAIN, agentMessage: TRY_AGAIN });
  });

  it('ord gives no answer at all: refused, nothing to confirm', async () => {
    indexes({ ord: 503 });
    expect(await refused(RUNESTONE)).toMatchObject({ reason: 'content-unknown', consentRequest: null });
  });

  it.each<[string, Answers]>([
    ['cat21-ord has not read the coin yet', { cat21Ord: { indexed: false, cats: [], sat_ranges: null } }],
    ['ord keeps no index of inscriptions', { ord: { inscriptions: null } }],
    ['the place of the cat cannot be read', { inscription: 503 }],
  ])('ord says there are no runes, %s: confirmed as ever', async (_, answers) => {
    indexes(answers);
    const { consentRequest } = await refused(RUNESTONE);
    expect(consentRequest?.unchecked).toMatchObject({ destinations: [{ kind: 'buyer', address: BUYER_RECEIVES }] });
    expect(await accept(RUNESTONE, [{ token: consentRequest!.token }])).toBe('asked');
  });

  it('ord lists a rune, cat21-ord has not read the coin yet: refused, nothing to confirm', async () => {
    indexes({ ord: { runes: RUNE }, cat21Ord: { indexed: false, cats: [], sat_ranges: null } });
    expect(await refused(RUNESTONE)).toMatchObject({ reason: 'content-unknown', consentRequest: null });
  });

  it('both have read the coin and there are no runes: nothing is asked', async () => {
    indexes({});
    expect(await accept(RUNESTONE)).toBe('asked');
  });
});

it('without a runestone, ord has not read the coin yet: confirmed as ever', async () => {
  indexes({ ord: BEHIND });
  const { consentRequest } = await refused(null);
  expect(consentRequest?.unchecked).toMatchObject({ destinations: [{ kind: 'buyer', address: BUYER_RECEIVES }] });
  expect(await accept(null, [{ token: consentRequest!.token }])).toBe('asked');
});

it('the page: ord falls behind at the click and catches up. No checkbox appears, the button stays on, and the next click reaches the wallet', async () => {
  const state = indexes({});
  let asked = 0;
  const prompt = async (): Promise<string> => { asked++; throw new Error('handed out'); };
  const o = new Cat21AcceptBidOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: port, broadcast: async () => { throw new Error('nothing is sent here'); }, txStatus: async () => 'missing', network: Network.Mainnet });
  await o.setWallet({ type: KnownOrdinalWalletType.xpub, ordinalsAddress: SELLER_COIN.address!, ordinalsPublicKey: hex.encode(SELLER_KEY), paymentAddress: PAID_TO });
  o.setExpectedNames({ catIds: [CAT], inscriptionIds: [] });
  o.setExpectedCatUtxo(COIN);
  o.setExpectedSellerPaymentAddress(toPaymentAddress(PAID_TO));
  o.setFloorPriceSats(PRICE);
  const isRead = new Promise<void>((resolve) => { o.subscribe((s) => { if (s.catUtxoContent) resolve(); }); });
  o.setPastedBid(base64.encode(bid(RUNESTONE)));
  await isRead;

  state.now = { ord: BEHIND };
  await expect(o.acceptBid(prompt)).rejects.toBeInstanceOf(CatUtxoRefusedError);
  expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'preview-failed', canRetryAsIs: true, assetConsentRequest: null });
  expect(asked).toBe(0);

  state.now = {};
  await expect(o.acceptBid(prompt)).rejects.toThrow('handed out');
  expect(asked).toBe(1);
});
