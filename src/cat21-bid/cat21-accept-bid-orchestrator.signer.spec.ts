import { secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { map, type Observable, of, switchMap, throwError } from 'rxjs';

// Restores the sign+broadcast coverage (deleted spec mocked
// Cat21Service): mock the signer so acceptBid() reaches a controllable
// seller-signer (via accept-bid.core). Pins accepting->success/error + the
// broadcast wiring on a validated bid.
const mockSignBidAccept = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signBidAccept: mockSignBidAccept }),
}));

import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { buildCat21BidPsbt } from './cat21-bid.helper.js';
import { prepareBidBuyerInput } from './cat21-bid-input-adapter.js';
import {
  AcceptBidOrchestratorDeps,
  AcceptBidWalletContext,
  Cat21AcceptBidOrchestrator,
} from './cat21-accept-bid-orchestrator.js';
import { rememberOwnSpend } from '../cat21-core/own-spends.js';
import { ONE_CAT_ID, oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { normalizeInscriptionId, parseCatId } from '../cat21-core/cat-utxo-content.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { CONSENT_STALE } from '../cat21-core/asset-consent.js';
import { awaitsClick } from '../cat21-core/awaits-click.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

/**
 * A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`).
 * The coin starts at sat 1_000_000, so the cat's sat 1_000_000 sits at offset 0 and sat 1_000_400 at offset 400.
 */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat % 1_000_000}`;

const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buildBidBase64(): string {
  const buyerInput = prepareBidBuyerInput({
    utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: BUYER_PUB,
    paymentAddress: BUYER_PAYMENT,
    isSimulation: false,
    network: Network.Mainnet,
  });
  const built = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { txid: CAT.txid, vout: CAT.vout, value: CAT.value, scriptPubKey: SELLER_P2TR.script },
    buyerInputs: [buyerInput],
    destinations: { buyerReceiveAddress: BUYER_RECEIVE, sellerPaymentAddress: SELLER_PAYMENT, buyerChangeAddress: BUYER_PAYMENT },
    priceSats: PRICE,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_PRIV, 1);
  return base64.encode(tx.toPSBT());
}

const wallet: AcceptBidWalletContext = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: SELLER_P2TR.address!,
  ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
  paymentAddress: SELLER_PAYMENT,
};

const CAT_B = parseCatId('b'.repeat(64));
const INSC_C = normalizeInscriptionId('c'.repeat(64) + 'i0');
const SAME_SAT_SET = {
  indexed: true,
  assets: [
    { kind: 'cat' as const, catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
    { kind: 'inscription' as const, inscriptionId: INSC_C, number: 7, satpoint: satpointOf(1_000_000), sat: 1_000_000 },
  ],
  runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: 546,
};
const deps = (over: Partial<AcceptBidOrchestratorDeps> = {}): AcceptBidOrchestratorDeps => ({
  openSends: openSendsWithoutNode(),
  catUtxoContent: oneCatUtxoPort,
  broadcast: async (txHex) => ({ txid: txidOf(txHex), channel: 'mempool' }),
  txStatus: async () => 'missing',
  network: Network.Mainnet,
  ...over,
});

function parsed(o: Cat21AcceptBidOrchestrator): void {
  o.setWallet(wallet);
  o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
  o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
  o.setExpectedSellerPaymentAddress(toPaymentAddress(SELLER_PAYMENT));
  o.setFloorPriceSats(PRICE);
  o.setPastedBid(buildBidBase64());
}

/**
 * The settled transaction a seller wallet returns: the bid with the buyer's
 * input finalized and a key-path witness on the seller's input 0. The bytes of
 * that witness are not checked here (the mocked wallet stands in for the
 * signer); `assertSettleMatchesBid` checks that one is there.
 */
function settleHex(bidPsbt: Uint8Array, sellerWitness: Uint8Array[] = [new Uint8Array(64).fill(7)]): string {
  const tx = btc.Transaction.fromPSBT(bidPsbt);
  tx.finalizeIdx(1);
  tx.updateInput(0, { finalScriptWitness: sellerWitness }, true);
  return tx.hex;
}

describe('Cat21AcceptBidOrchestrator — seller sign + broadcast (signer mocked)', () => {
  beforeEach(() => mockSignBidAccept.mockReset());

  it('acceptBid() success: accepting -> success, stores txid + channel, wires broadcast', async () => {
    mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
      input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const o = new Cat21AcceptBidOrchestrator(deps());
    parsed(o);
    expect(o.getSnapshot().state).toBe('parsed');
    const outcome = await o.acceptBid();
    const settled = txidOf(settleHex(mockSignBidAccept.mock.calls[0][0].psbtBytes));
    expect(outcome).toEqual({ txid: settled, channel: 'mempool', catUtxoContent: await oneCatUtxoPort.inspectCatUtxo(`${CAT.txid}:${CAT.vout}`), assetConsentRequest: null, landingInfo: [], landingInfoDetails: [] });
    expect(o.getSnapshot().state).toBe('success');
    expect(o.getSnapshot().successTxId).toBe(settled);
    expect(o.getSnapshot().channel).toBe('mempool');
  });

  describe('declined in the wallet', () => {
    /** The bid is on the page, the wallet has declined it once and signs from now on. */
    async function declinedOnce(over: Partial<AcceptBidOrchestratorDeps> = {}) {
      const sent: string[] = [];
      mockSignBidAccept.mockReturnValueOnce(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
      const o = new Cat21AcceptBidOrchestrator(deps({ broadcast: async (txHex) => { sent.push(txHex); return { txid: txidOf(txHex), channel: 'mempool' }; }, ...over }));
      parsed(o);
      await expect(o.acceptBid()).rejects.toBeDefined();
      mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
        input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))));
      return { o, sent };
    }

    it('nothing is sent, the button stays, and the next click accepts the same bid', async () => {
      const { o, sent } = await declinedOnce();
      expect([awaitsClick(o.getSnapshot()), o.getSnapshot().userMessage, sent]).toEqual([true, 'The signature was declined in the wallet. Nothing was sent.', []]);
      const { txid } = await o.acceptBid();
      expect([o.getSnapshot().state, o.getSnapshot().userMessage, sent.map(txidOf)]).toEqual(['success', null, [txid]]);
      expect(mockSignBidAccept.mock.calls[1][0].psbtBytes).toEqual(mockSignBidAccept.mock.calls[0][0].psbtBytes);
    });

    it('the next click checks the coin like the first: spent in between, the wallet is not asked again, and the button goes', async () => {
      let spent = false;
      const { o, sent } = await declinedOnce({ catUtxoContent: { inspectCatUtxo: async (outpoint) => ({ ...await oneCatUtxoPort.inspectCatUtxo(outpoint), spent }) } });
      spent = true;
      await expect(o.acceptBid()).rejects.toBeDefined();
      expect([mockSignBidAccept.mock.calls.length, awaitsClick(o.getSnapshot()), sent]).toEqual([1, false, []]);
      await expect(o.acceptBid()).rejects.toThrow('No validated bid to accept');
    });
  });

  it.each([['in the browser', false], ['outside it, which got the transaction', true]])('too many transactions wait, with a wallet %s: the button stays only when nothing can be out', async (_where, isHandedOut) => {
    let refused = true;
    const sent: string[] = [];
    mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any; promptForSignedPsbt?: (u: { base64: string; hex: string }) => any }) =>
      (input.promptForSignedPsbt ? input.promptForSignedPsbt({ base64: 'cHNidA==', hex: hex.encode(input.psbtBytes) }) : of(null)).pipe(
        switchMap(() => input.broadcast(settleHex(input.psbtBytes)) as Observable<string>), map((txid: string) => ({ txId: txid }))));
    const o = new Cat21AcceptBidOrchestrator(deps({ broadcast: async (txHex) => {
      if (refused) throw new Error('sendrawtransaction RPC error: {"code":-26,"message":"too-long-mempool-chain"}');
      sent.push(txHex);
      return { txid: txidOf(txHex), channel: 'mempool' };
    } }));
    parsed(o);
    await expect(o.acceptBid(isHandedOut ? async () => 'signed' : undefined)).rejects.toThrow('too-long-mempool-chain');
    expect([o.getSnapshot().state, o.getSnapshot().failureCode, awaitsClick(o.getSnapshot())]).toEqual(['error', 'unconfirmed-chain-too-long', !isHandedOut]);
    if (isHandedOut) return;
    refused = false;
    const { txid } = await o.acceptBid();
    expect([o.getSnapshot().state, sent.map(txidOf)]).toEqual(['success', [txid]]);
  });

  describe('the cat already moves in another transaction of this page', () => {
    /** A transaction that spends the cat's coin. */
    const moved = hex.encode(btc.RawTx.encode({
      version: 2, segwitFlag: true, witnesses: [[new Uint8Array(64).fill(1)]], lockTime: 21,
      inputs: [{ txid: hex.decode(CAT.txid), index: CAT.vout, finalScriptSig: new Uint8Array(), sequence: 0xfffffffd }],
      outputs: [{ amount: 546n, script: SELLER_P2TR.script }],
    }));
    const SPENT = { failureCode: 'outpoint-spent', userMessage: 'The coin this bid asks for has already been spent, so the bid cannot be accepted.' };

    it('between the preview and the click: the bid still reads as valid, and the wallet is not asked', async () => {
      const o = new Cat21AcceptBidOrchestrator(deps());
      parsed(o);
      await new Promise((resolve) => setTimeout(resolve, 0));
      rememberOwnSpend(moved);
      expect(o.getSnapshot().state).toBe('parsed');
      await expect(o.acceptBid()).rejects.toThrow();
      expect(mockSignBidAccept).toHaveBeenCalledTimes(0);
      expect(o.getSnapshot()).toMatchObject(SPENT);
    });

    it('and the coin cannot be read: the reason is the cat that moved', async () => {
      rememberOwnSpend(moved);
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => { throw new Error('no answer'); } } }));
      parsed(o);
      await expect(o.acceptBid()).rejects.toThrow();
      expect(o.getSnapshot()).toMatchObject(SPENT);
    });

    it('while the coin is read: the wallet is not asked', async () => {
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async (outpoint) => {
        const content = await oneCatUtxoPort.inspectCatUtxo(outpoint);
        rememberOwnSpend(moved);
        return content;
      } } }));
      parsed(o);
      await expect(o.acceptBid()).rejects.toThrow();
      expect(mockSignBidAccept).toHaveBeenCalledTimes(0);
      expect(o.getSnapshot()).toMatchObject(SPENT);
    });

    it('while the wallet signs: nothing is sent', async () => {
      const broadcast = jest.fn(async () => ({ txid: 'settle-txid', channel: 'mempool' as const }));
      mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) => {
        rememberOwnSpend(moved);
        return input.broadcast(settleHex(input.psbtBytes));
      });
      const o = new Cat21AcceptBidOrchestrator(deps({ broadcast }));
      parsed(o);
      await expect(o.acceptBid()).rejects.toThrow();
      expect(broadcast).toHaveBeenCalledTimes(0);
      expect(o.getSnapshot().failureCode).toBe('accept-coin-spent');
    });
  });

  it('acceptBid() sends nothing when a browser wallet hands back a settle whose buyer signature changed', async () => {
    const broadcast = jest.fn(async () => ({ txid: 'settle-txid', channel: 'mempool' as const }));
    mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) => {
      const changed = btc.Transaction.fromRaw(hex.decode(settleHex(input.psbtBytes)));
      const [sig, pubKey] = changed.getInput(1).finalScriptWitness!; // why: settleHex finalized it
      changed.updateInput(1, { finalScriptWitness: [new Uint8Array(sig.length).fill(1), pubKey] }, true);
      return input.broadcast(changed.hex);
    });
    const o = new Cat21AcceptBidOrchestrator(deps({ broadcast }));
    parsed(o);
    await expect(o.acceptBid()).rejects.toThrow('Settle refused: the buyer input 1 signature changed after signing');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('acceptBid() with a second cat on the UTXO not named: refused before the signer, the sentence names Cat #2, the error keeps ord\'s wording', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps({
      // Both cats on the first sat (a bonus cat): only the missing name stops the accept.
      catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, assets: [{ kind: 'cat', catId: ONE_CAT_ID, number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }, { kind: 'cat', catId: CAT_B, number: 2, satpoint: satpointOf(1_000_000), sat: 1_000_000 }], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: 546 }) },
    }));
    parsed(o);
    await expect(o.acceptBid()).rejects.toMatchObject({
      reason: 'not-named', catIds: [CAT_B], inscriptionIds: [],
      consentRequest: { statements: [nb(`I know that Cat #2 goes to the buyer (${BUYER_RECEIVE}).`)] },
    });
    expect(mockSignBidAccept).not.toHaveBeenCalled();
    const s = o.getSnapshot();
    expect({ state: s.state, failureCode: s.failureCode, userMessage: s.userMessage, errorMessage: s.errorMessage }).toEqual({
      state: 'error',
      failureCode: 'cat-utxo-refused',
      userMessage: 'This coin also carries Cat #2, which is not named. Moving it would move it too.',
      errorMessage: `unexpected outgoing cat ${CAT_B}`,
    });
  });

  it('acceptBid() after the read landed signs only with the seller\'s names, never the ids it read: an unnamed inscription is refused', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(o.getSnapshot().catUtxoContent?.assets).toEqual(SAME_SAT_SET.assets);
    await expect(o.acceptBid()).rejects.toMatchObject({ reason: 'not-named', catIds: [], inscriptionIds: [INSC_C] });
    expect(mockSignBidAccept).not.toHaveBeenCalled();
  });

  it('acceptBid() without names: refused as an incomplete form, the signer is never reached', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps());
    parsed(o);
    o.setExpectedNames(null);
    await expect(o.acceptBid()).rejects.toThrow('Bid form incomplete');
    expect(mockSignBidAccept).not.toHaveBeenCalled();
  });

  it('a parsed bid reads the seller\'s cat UTXO: the snapshot names everything on the cat\'s sat before the seller signs', async () => {
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => SAME_SAT_SET } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(o.getSnapshot().state).toBe('parsed');
    expect(o.getSnapshot().catUtxoContent?.assets).toEqual(SAME_SAT_SET.assets);
    expect(mockSignBidAccept).not.toHaveBeenCalled();
  });

  it('an ord inscription on another sat: the snapshot names it in acceptRefusal before any click, refused for its offset whether named or not, nothing to confirm', async () => {
    const otherSat = { ...SAME_SAT_SET, assets: [SAME_SAT_SET.assets[0], { ...SAME_SAT_SET.assets[1], satpoint: satpointOf(1_000_400), sat: 1_000_400 }] };
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => otherSat } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const before = o.getSnapshot();
    expect({ state: before.state, assets: before.catUtxoContent?.assets, reason: before.acceptRefusal?.reason, ids: before.acceptRefusal?.inscriptionIds, request: before.assetConsentRequest }).toEqual({
      state: 'parsed', assets: otherSat.assets, reason: 'offset-not-zero', ids: [INSC_C], request: null,
    });
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    expect(o.getSnapshot().acceptRefusal).toMatchObject({ reason: 'offset-not-zero', catIds: [], inscriptionIds: [INSC_C] });
    expect(mockSignBidAccept).not.toHaveBeenCalled();
  });

  it('other names after the tick make another request: the tick does not count, a click is refused as a missing confirmation, and confirming again lets it through', async () => {
    const withRunes = { ...SAME_SAT_SET, runeNames: ['UNCOMMON•GOODS'], runeBalances: null };
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withRunes } }));
    parsed(o);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const first = o.getSnapshot().assetConsentRequest;
    if (!first) throw new Error('nothing was asked');
    o.setAssetConsents([{ token: first.token }]);
    expect(o.getSnapshot()).toMatchObject({ assetConsentGiven: true, acceptRefusal: null, consentStale: null });

    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    const second = o.getSnapshot().assetConsentRequest;
    if (!second) throw new Error('nothing was asked for the new names');
    expect(second.token).not.toBe(first.token);
    expect(o.getSnapshot()).toMatchObject({ assetConsentGiven: false, consentStale: CONSENT_STALE });

    await expect(o.acceptBid()).rejects.toMatchObject({ reason: 'runes' });
    expect(mockSignBidAccept).not.toHaveBeenCalled();
    expect(o.getSnapshot()).toMatchObject({
      state: 'error', failureCode: 'cat-utxo-refused', userMessage: CONSENT_STALE.userMessage, consentStale: CONSENT_STALE,
      assetConsentRequest: { token: second.token }, assetConsentGiven: false,
    });

    mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
      input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
    );
    o.setAssetConsents([{ token: second.token }]);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    await o.acceptBid();
    expect(mockSignBidAccept).toHaveBeenCalledTimes(1);
    expect(o.getSnapshot()).toMatchObject({ state: 'success', failureCode: null, userMessage: null });
  });

  it('a parsed bid on a cat UTXO with runes asks the seller to confirm handing them to the buyer; unconfirmed it is refused before the signer, confirmed it signs', async () => {
    const withRunes = { ...SAME_SAT_SET, runeNames: ['UNCOMMON•GOODS'], runeBalances: null };
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withRunes } }));
    parsed(o);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const before = o.getSnapshot();
    expect({ state: before.state, reason: before.acceptRefusal?.reason, statements: before.assetConsentRequest?.statements, given: before.assetConsentGiven }).toEqual({
      state: 'parsed', reason: 'runes', statements: [nb(`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the buyer (${BUYER_RECEIVE}).`)], given: false,
    });
    await expect(o.acceptBid()).rejects.toMatchObject({ reason: 'runes' });
    expect(mockSignBidAccept).not.toHaveBeenCalled();

    mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
      input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
    );
    const fresh = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withRunes } }));
    parsed(fresh);
    fresh.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const token = fresh.getSnapshot().assetConsentRequest?.token ?? '';
    fresh.setAssetConsents([{ token }]);
    expect({ refusal: fresh.getSnapshot().acceptRefusal, given: fresh.getSnapshot().assetConsentGiven }).toEqual({ refusal: null, given: true });
    await expect(fresh.acceptBid()).resolves.toMatchObject({ assetConsentRequest: { reason: 'runes', token } });
    expect(mockSignBidAccept).toHaveBeenCalledTimes(1);
  });

  it('a confirmation for a request that has since changed: the snapshot names it as stale, with its sentence; unconfirmed it is null', async () => {
    const withRunes = { ...SAME_SAT_SET, runeNames: ['UNCOMMON•GOODS'], runeBalances: null };
    const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => withRunes } }));
    parsed(o);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const fresh = o.getSnapshot().consentStale;
    o.setAssetConsents([{ token: 'f'.repeat(64) }]);
    const s = o.getSnapshot();
    expect({ fresh, stale: s.consentStale, given: s.assetConsentGiven }).toEqual({
      fresh: null, stale: { code: 'asset-consent-stale', userMessage: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.' }, given: false,
    });
  });

  describe('runes that join the coin after the seller confirmed what is on it', () => {
    const runes = (...runeNames: string[]) => ({ ...SAME_SAT_SET, runeNames, runeBalances: null });
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
    const tokens = (o: Cat21AcceptBidOrchestrator) => [{ token: o.getSnapshot().assetConsentRequest?.token ?? '' }];
    const refused = async () => {
      let content = runes('UNCOMMON•GOODS');
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => content } }));
      parsed(o);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
      await settle();
      o.setAssetConsents(tokens(o));
      content = runes('UNCOMMON•GOODS', 'DOG•GO•TO•THE•MOON');
      const refusal = await o.acceptBid().catch((err: unknown) => err);
      expect(refusal).toMatchObject({ code: 'asset-consent-stale' });
      return { o, refusal };
    };

    it('the click is refused before the wallet, the form shows the new list, and confirming it sells the cat', async () => {
      const { o } = await refused();
      expect(mockSignBidAccept).not.toHaveBeenCalled();
      const now = () => { const s = o.getSnapshot(); return { state: s.state, told: s.userMessage, given: s.assetConsentGiven, names: s.assetConsentRequest?.statements.join(' ').match(/DOG•GO•TO•THE•MOON/)?.[0] }; };
      const shown = { state: 'error', told: 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.', given: false, names: 'DOG•GO•TO•THE•MOON' };
      expect(now()).toEqual(shown);
      o.setAssetConsents(tokens(o));
      await settle();
      expect({ ...now(), refusal: o.getSnapshot().acceptRefusal, isRead: o.getSnapshot().catUtxoContent !== null }).toEqual({ ...shown, state: 'parsed', told: null, given: true, refusal: null, isRead: true });
      mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
        input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
      );
      await o.acceptBid();
      expect(o.getSnapshot().state).toBe('success');
    });

    it('a page that clears the checkbox for the new list still says why, until that list is confirmed', async () => {
      const { o } = await refused();
      const now = () => { const s = o.getSnapshot(); return [s.state, s.consentStale?.userMessage ?? null, s.assetConsentGiven]; };
      const why = 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.';
      for (const _ of [1, 2]) {
        o.setAssetConsents([]);
        await settle();
        expect(now()).toEqual(['parsed', why, false]);
      }
      o.setAssetConsents(tokens(o));
      await settle();
      expect(now()).toEqual(['parsed', null, true]);
    });

    it('another floor price ends that sentence', async () => {
      const { o } = await refused();
      o.setAssetConsents([]);
      await settle();
      o.setFloorPriceSats(1);
      await settle();
      expect([o.getSnapshot().state, o.getSnapshot().consentStale, o.getSnapshot().assetConsentGiven]).toEqual(['parsed', null, false]);
    });

    it.each<[string, (o: Cat21AcceptBidOrchestrator) => void, string, boolean]>([
      ['the wallet is gone', (o) => o.setWallet(null), 'idle', false],
      ['another account is connected', (o) => o.setWallet({ ...wallet, ordinalsAddress: BUYER_PAYMENT, paymentAddress: BUYER_PAYMENT }), 'idle', false],
      ['the form is wiped', (o) => o.reset(), 'idle', false],
      ['the floor price has changed', (o) => o.setFloorPriceSats(1), 'parsed', true],
    ])('%s when that refusal comes: the form stays as it is now', async (_name, change, state, isAsked) => {
      let content = runes('UNCOMMON•GOODS');
      let gate: Promise<void> | null = null;
      let reads = 0;
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => { reads++; const now = content; await gate; return now; } } }));
      parsed(o);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
      await settle();
      o.setAssetConsents(tokens(o));
      content = runes('UNCOMMON•GOODS', 'DOG•GO•TO•THE•MOON');
      let open = (): void => undefined;
      gate = new Promise((resolve) => { open = resolve; });
      const before = reads;
      const click = expect(o.acceptBid()).rejects.toMatchObject({ code: 'asset-consent-stale' });
      expect(reads).toBe(before + 1);
      gate = null;
      change(o);
      open();
      await click;
      await settle();
      const s = o.getSnapshot();
      expect([s.state, s.userMessage, s.assetConsentRequest !== null, s.catUtxoContent !== null]).toEqual([state, null, isAsked, isAsked]);
      expect(mockSignBidAccept).not.toHaveBeenCalled();
    });

    it('an error of the same kind after the wallet was asked is no refused coin: the failure stays on screen', async () => {
      const { o, refusal } = await refused();
      o.setAssetConsents(tokens(o));
      await settle();
      mockSignBidAccept.mockImplementation(() => throwError(() => refusal));
      await expect(o.acceptBid()).rejects.toBe(refusal);
      expect(mockSignBidAccept).toHaveBeenCalledTimes(1);
      expect([o.getSnapshot().state, o.getSnapshot().assetConsentGiven]).toEqual(['error', true]);
    });
  });

  it('a preview error: a failed read keeps its named cause; a defect with no cause is preview-failed with its sentence, never a send failure', async () => {
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
    const unread = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => { throw new Error('socket hang up'); } } }));
    parsed(unread);
    await settle();
    // A malformed answer breaks the check itself: a defect, not a cause the person can act on.
    const broken = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, assets: null, runeNames: [], runeBalances: null }) as never } }));
    parsed(broken);
    await settle();
    const a = unread.getSnapshot();
    const b = broken.getSnapshot();
    expect({ unread: { code: a.failureCode, userMessage: a.userMessage }, broken: { state: b.state, code: b.failureCode, userMessage: b.userMessage } }).toEqual({
      unread: { code: 'cat-utxo-refused', userMessage: 'This coin could not be read, so it cannot be moved safely. Try again.' },
      broken: { state: 'error', code: 'preview-failed', userMessage: 'This could not be prepared right now, so nothing is spent. Try again in a moment.' },
    });
  });

  describe('an index is silent at the click, after the coin was read and its runes were confirmed', () => {
    const NOT_NOW = 'This could not be prepared right now, so nothing is spent. Try again in a moment.';
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
    /** What the page's button asks. */
    const page = (o: Cat21AcceptBidOrchestrator) => {
      const s = o.getSnapshot();
      return { state: s.state, told: s.userMessage, button: awaitsClick(s) && s.acceptRefusal === null && s.catUtxoContent !== null && s.assetConsentGiven };
    };
    const clicked = async () => {
      const world = { isSilent: false, runeNames: ['UNCOMMON•GOODS'], reads: 0 };
      const o = new Cat21AcceptBidOrchestrator(deps({ catUtxoContent: { inspectCatUtxo: async () => {
        world.reads++;
        if (world.isSilent) throw new Error('socket hang up');
        return { ...SAME_SAT_SET, runeNames: world.runeNames, runeBalances: null };
      } } }));
      parsed(o);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [INSC_C] });
      await settle();
      o.setAssetConsents([{ token: o.getSnapshot().assetConsentRequest?.token ?? '' }]);
      expect(page(o)).toEqual({ state: 'parsed', told: null, button: true });
      world.isSilent = true;
      await expect(o.acceptBid()).rejects.toMatchObject({ reason: 'content-unknown' });
      expect(page(o)).toEqual({ state: 'error', told: NOT_NOW, button: true });
      return { o, world };
    };

    it('the next click reads the coin again and sells the cat', async () => {
      const { o, world } = await clicked();
      const before = world.reads;
      await expect(o.acceptBid()).rejects.toMatchObject({ reason: 'content-unknown' });
      expect([page(o), world.reads - before, mockSignBidAccept.mock.calls.length]).toEqual([{ state: 'error', told: NOT_NOW, button: true }, 1, 0]);
      world.isSilent = false;
      mockSignBidAccept.mockImplementation((input: { psbtBytes: Uint8Array; broadcast: (h: string) => any }) =>
        input.broadcast(settleHex(input.psbtBytes)).pipe(map((txid: string) => ({ txId: txid }))),
      );
      await o.acceptBid();
      expect([o.getSnapshot().state, mockSignBidAccept.mock.calls.length]).toEqual(['success', 1]);
    });

    it('what the coin carries has changed by the next click: refused before the wallet, and the new list is asked', async () => {
      const { o, world } = await clicked();
      Object.assign(world, { isSilent: false, runeNames: ['UNCOMMON•GOODS', 'DOG•GO•TO•THE•MOON'] });
      await expect(o.acceptBid()).rejects.toMatchObject({ code: 'asset-consent-stale' });
      expect([page(o).button, o.getSnapshot().assetConsentGiven, mockSignBidAccept.mock.calls.length]).toEqual([false, false, 0]);
      expect(o.getSnapshot().assetConsentRequest?.statements.join(' ')).toContain('DOG•GO•TO•THE•MOON');
    });

    it('the same error after the wallet was asked: the button is off', async () => {
      const { o, world } = await clicked();
      world.isSilent = true;
      const silent = await o.acceptBid().catch((err: unknown) => err);
      world.isSilent = false;
      mockSignBidAccept.mockImplementation(() => throwError(() => silent));
      await expect(o.acceptBid()).rejects.toBe(silent);
      expect([mockSignBidAccept.mock.calls.length, page(o).button]).toEqual([1, false]);
    });

    it('the box is cleared: the button is off', async () => {
      const { o } = await clicked();
      o.setAssetConsents([]);
      expect(page(o).button).toBe(false);
    });

    it('the form is checked again and that read fails too: the button is off', async () => {
      const { o } = await clicked();
      o.setFloorPriceSats(1);
      await settle();
      expect({ awaits: awaitsClick(o.getSnapshot()), again: o.getSnapshot().canRetryAsIs, state: o.getSnapshot().state }).toEqual({ awaits: false, again: false, state: 'error' });
    });
  });

  it('acceptBid() failure: the seller signer rejects -> state error', async () => {
    mockSignBidAccept.mockReturnValue(throwError(() => new Error('seller rejected')));
    const o = new Cat21AcceptBidOrchestrator(deps());
    parsed(o);
    await expect(o.acceptBid()).rejects.toThrow('seller rejected');
    expect(o.getSnapshot().state).toBe('error');
  });

  // The shape Leather and cat21-wallet reject with (captured in cat21-wallet
  // tests/specs/rpc-sip30-requests/rpc-stx-sign-transaction.spec.ts): a plain
  // JSON-RPC response object, not an Error.
  it('acceptBid() failure: a JSON-RPC rejection object from the wallet -> its message, not [object Object]', async () => {
    mockSignBidAccept.mockReturnValue(throwError(() => ({ jsonrpc: '2.0', id: 'x', error: { code: 4001, message: 'User rejected request' } })));
    const o = new Cat21AcceptBidOrchestrator(deps());
    parsed(o);
    await expect(o.acceptBid()).rejects.toBeDefined();
    expect({ state: o.getSnapshot().state, errorMessage: o.getSnapshot().errorMessage })
      .toEqual({ state: 'error', errorMessage: 'User rejected request' });
  });

  // A node's refusal as electrs relays it (Core v30.2 src/validation.cpp).
  it('acceptBid() failure: a node refusal reads as a plain sentence; the raw text stays in errorMessage', async () => {
    const raw = 'sendrawtransaction RPC error: {"code":-26,"message":"bad-txns-inputs-missingorspent"}';
    mockSignBidAccept.mockReturnValue(throwError(() => new Error(raw)));
    const o = new Cat21AcceptBidOrchestrator(deps());
    parsed(o);
    await expect(o.acceptBid()).rejects.toBeDefined();
    const snap = o.getSnapshot();
    expect({ errorMessage: snap.errorMessage, failureCode: snap.failureCode, userMessage: snap.userMessage }).toEqual({
      errorMessage: raw,
      failureCode: 'inputs-missing-or-spent',
      userMessage: 'A coin this transaction spends is already spent or no longer available. Check your wallet activity before you try again: if you sent this before, it may already be on its way.',
    });
  });
});
