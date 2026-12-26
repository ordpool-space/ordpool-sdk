/**
 * @test-kind unit
 * Real:   Cat21MintOrchestrator, Cat21TransferOrchestrator, Cat21CreateBidOrchestrator,
 *         InscribeMintOrchestrator, Cat21AcceptBidOrchestrator (their setters), sameInput
 * Faked:  getUtxos / scan / broadcast / inscribe transport (IO ports)
 * Proves: every setter given a value equal to the current one (a fresh object
 *         with the same fields, a fresh byte array with the same content) is a
 *         no-op: no snapshot emission, the preview stays current, no recompute;
 *         a different value marks the preview stale. A page that re-sets an
 *         input on render or right before a click therefore no longer turns
 *         the click into a preview-stale refusal.
 */
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ContentScanPort } from './ports.js';
import { sameInput } from './orchestrator-support.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const SELLER_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PAYMENT_ADDR = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
const OTHER_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

const COIN: TxnOutput = { txid: 'a'.repeat(64), vout: 0, status: { confirmed: true }, value: 1_000_000 };
const getUtxos = async (): Promise<TxnOutput[]> => [COIN];
const scan: ContentScanPort = { classify: async () => 'clean' };
const wallet = {
  type: KnownOrdinalWalletType.cat21wallet,
  ordinalsAddress: ORDINALS_ADDR,
  paymentAddress: PAYMENT_ADDR,
  paymentPublicKey: PAYMENT_PUB,
};
const common = { getUtxos, scan, network: Network.Mainnet, fundingTopology: 'derive' as const };

interface Observed {
  subscribe(fn: (s: { previewUpToDate?: boolean }) => void): () => void;
  getSnapshot(): { previewUpToDate?: boolean };
}

/** Resolve once the preview is current. */
function current(o: Observed): Promise<void> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (s.previewUpToDate) { queueMicrotask(() => unsub()); resolve(); } });
  });
}

/** Snapshot emissions caused synchronously by `act`; an emission on subscribe is the baseline. */
function emissionsOf(o: Observed, act: () => void): number {
  let n = 0;
  const unsub = o.subscribe(() => { n++; });
  const baseline = n;
  act();
  unsub();
  return n - baseline;
}

const catHolding = () => ({ catNumber: 42, catId: 'a'.repeat(64), txid: 'f'.repeat(64), vout: 0, value: 546 });
const targetCat = () => ({
  catNumber: 42, txid: 'f'.repeat(64), vout: 0, value: 546,
  scriptPubKey: btc.p2tr(hex.decode(SELLER_XONLY), undefined, btc.NETWORK).script,
});
const content = (text: string) => ({
  source: { kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain' },
  metadata: new Uint8Array([1, 2, 3]),
});
const batch = (text: string) => ({
  mode: 'separate-outputs' as const,
  inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain' } }],
});

type Case = [name: string, start: () => Promise<Observed>, same: (o: never) => void, different: (o: never) => void];

const CASES: Case[] = [
  ['Cat21MintOrchestrator.setFeeRate', async () => {
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: unreadCatUtxoPort, ...common, broadcast: async () => 'x' });
    await o.setWallet(wallet); o.setFeeRate(5); await current(o); return o;
  }, (o: Cat21MintOrchestrator) => o.setFeeRate(5), (o: Cat21MintOrchestrator) => o.setFeeRate(6)],
  ...(['setCatUtxo', 'setRecipientAddress', 'setFeeRate', 'setTargetPostageSats'] as const).map((setter): Case => [
    `Cat21TransferOrchestrator.${setter}`,
    async () => {
      const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...common, broadcast: async () => 'x' });
      await o.setWallet({ ...wallet, ordinalsPublicKey: ORDINALS_XONLY });
      o.setCatUtxo(catHolding()); o.setRecipientAddress(ORDINALS_ADDR); o.setTargetPostageSats(600); o.setFeeRate(5);
      await current(o); return o;
    },
    (o: Cat21TransferOrchestrator) => ({
      setCatUtxo: () => o.setCatUtxo(catHolding()),
      setRecipientAddress: () => o.setRecipientAddress(ORDINALS_ADDR),
      setFeeRate: () => o.setFeeRate(5),
      setTargetPostageSats: () => o.setTargetPostageSats(600),
    })[setter](),
    (o: Cat21TransferOrchestrator) => ({
      setCatUtxo: () => o.setCatUtxo({ ...catHolding(), value: 600 }),
      setRecipientAddress: () => o.setRecipientAddress(OTHER_ADDR),
      setFeeRate: () => o.setFeeRate(6),
      setTargetPostageSats: () => o.setTargetPostageSats(700),
    })[setter](),
  ]),
  ...(['setTargetCat', 'setPriceSats', 'setSellerPaymentAddress', 'setBuyerReceiveAddress', 'setFeeRate'] as const).map((setter): Case => [
    `Cat21CreateBidOrchestrator.${setter}`,
    async () => {
      const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...common });
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setTargetCat(targetCat()); o.setSellerPaymentAddress(PAYMENT_ADDR); o.setPriceSats(21_000); o.setFeeRate(5);
      await current(o); return o;
    },
    (o: Cat21CreateBidOrchestrator) => ({
      setTargetCat: () => o.setTargetCat(targetCat()),
      setPriceSats: () => o.setPriceSats(21_000),
      setSellerPaymentAddress: () => o.setSellerPaymentAddress(PAYMENT_ADDR),
      setBuyerReceiveAddress: () => o.setBuyerReceiveAddress(o.getSnapshot().buyerReceiveAddress),
      setFeeRate: () => o.setFeeRate(5),
    })[setter](),
    (o: Cat21CreateBidOrchestrator) => ({
      setTargetCat: () => o.setTargetCat({ ...targetCat(), value: 600 }),
      setPriceSats: () => o.setPriceSats(22_000),
      setSellerPaymentAddress: () => o.setSellerPaymentAddress(OTHER_ADDR),
      setBuyerReceiveAddress: () => o.setBuyerReceiveAddress(OTHER_ADDR),
      setFeeRate: () => o.setFeeRate(6),
    })[setter](),
  ]),
  ...(['setFeeRate', 'setContent'] as const).map((setter): Case => [
    `InscribeMintOrchestrator.${setter}`,
    async () => {
      const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: unreadCatUtxoPort,  ...common, transport: recordingInscribeTransport() });
      await o.setWallet(wallet); o.setContent(content('hello')); o.setFeeRate(5);
      await current(o); return o;
    },
    (o: InscribeMintOrchestrator) => ({ setFeeRate: () => o.setFeeRate(5), setContent: () => o.setContent(content('hello')) })[setter](),
    (o: InscribeMintOrchestrator) => ({ setFeeRate: () => o.setFeeRate(6), setContent: () => o.setContent(content('hello!')) })[setter](),
  ]),
  ['InscribeMintOrchestrator.setBatch', async () => {
    const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: unreadCatUtxoPort,  ...common, transport: recordingInscribeTransport() });
    await o.setWallet(wallet); o.setBatch(batch('one')); o.setFeeRate(5);
    await current(o); return o;
  }, (o: InscribeMintOrchestrator) => o.setBatch(batch('one')), (o: InscribeMintOrchestrator) => o.setBatch(batch('two'))],
];

describe.each(CASES)('%s', (_name, start, same, different) => {
  it('the same value again (a fresh, equal object) is a no-op: no emission, the preview stays current', async () => {
    const o = await start();
    const emitted = emissionsOf(o, () => same(o as never));
    expect({ emitted, previewUpToDate: o.getSnapshot().previewUpToDate }).toEqual({ emitted: 0, previewUpToDate: true });
  });

  it('a different value marks the preview stale', async () => {
    const o = await start();
    different(o as never);
    expect(o.getSnapshot().previewUpToDate).toBe(false);
  });
});

describe('Cat21AcceptBidOrchestrator setters', () => {
  const make = () => {
    const o = new Cat21AcceptBidOrchestrator({ txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, network: Network.Mainnet, broadcast: async () => 'x' } as never);
    o.setFloorPriceSats(21_000);
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setExpectedCatUtxo({ txid: 'f'.repeat(64), vout: 0 });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(PAYMENT_ADDR));
    o.setPastedBid('not-a-psbt');
    return o;
  };

  it.each([
    ['setFloorPriceSats', (o: Cat21AcceptBidOrchestrator) => o.setFloorPriceSats(21_000)],
    ['setExpectedCatUtxo', (o: Cat21AcceptBidOrchestrator) => o.setExpectedCatUtxo({ txid: 'f'.repeat(64), vout: 0 })],
    ['setExpectedSellerPaymentAddress', (o: Cat21AcceptBidOrchestrator) => o.setExpectedSellerPaymentAddress(toPaymentAddress(PAYMENT_ADDR))],
    ['setPastedBid', (o: Cat21AcceptBidOrchestrator) => o.setPastedBid('  not-a-psbt ')],
  ] as const)('%s with the same value emits nothing', (_n, call) => {
    const o = make();
    expect(emissionsOf(o as unknown as Observed, () => call(o))).toBe(0);
  });

  it('a different value emits', () => {
    const o = make();
    expect(emissionsOf(o as unknown as Observed, () => o.setFloorPriceSats(22_000))).toBeGreaterThan(0);
  });
});

describe('sameInput', () => {
  it.each([
    [new Uint8Array([1, 2]), new Uint8Array([1, 2]), true],
    [new Uint8Array([1, 2]), new Uint8Array([1, 3]), false],
    [{ a: 1, b: undefined }, { a: 1 }, true],
    [{ a: [1, { c: 2n }] }, { a: [1, { c: 2n }] }, true],
    [{ a: [1, { c: 2n }] }, { a: [1, { c: 3n }] }, false],
    [[1, 2], [1, 2, 3], false],
    [null, {}, false],
    ['x', 'x', true],
  ])('%p vs %p -> %p', (a, b, expected) => {
    expect(sameInput(a, b)).toBe(expected);
  });
});
