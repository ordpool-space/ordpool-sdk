/**
 * @test-kind unit
 * Real:   buildCat21TransferPsbt, buildTransfer, simulateTransfer,
 *         simulateCreateOffer, acceptOffer, buildCat21BuyOfferPsbt,
 *         validateCat21BuyOfferPsbt, recommendFunding, changeDustFloor,
 *         estimateTaprootVbytes, createBatchInscribeTransactions
 * Faked:  the cores' IO ports only: the payment wallet's UTXO list
 *         (`UtxosPort`), the funding content scan (`ContentScanPort`), the cat
 *         UTXO content (`CatUtxoContentPort`, in the shape
 *         `cat-utxo-content.fixtures.ts` documents as `inspectCatUtxoViaOrd`'s
 *         answer) and the broadcast (`BroadcastPort`)
 * Proves: the rows of `docs/ord-wallet-parity-mapping.md` that no other spec
 *         pushes through the production code, against cat21-ord
 *         f11b60730ce32461ac40ece116a29b84b618a10f. Each `describe` names its
 *         row id; each case is one variant of that row.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { acceptOffer, AcceptOfferCoreParams } from '../cat21-core/accept-offer.core.js';
import type { CatUtxoContent, CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { CreateOfferCoreParams, simulateCreateOffer } from '../cat21-core/create-offer.core.js';
import { BroadcastPort, ContentScanPort, CoreFundingUtxo, UtxosPort } from '../cat21-core/ports.js';
import { buildTransfer, simulateTransfer, TransferCoreParams } from '../cat21-core/transfer.core.js';
import { recommendFunding } from '../cat21-fee/funding-safety.js';
import { estimateTaprootVbytes } from '../cat21-fee/ord-coin-select.js';
import { prepareBuyOfferBuyerInput } from '../cat21-offer/cat21-offer-input-adapter.js';
import { buildCat21BuyOfferPsbt, validateCat21BuyOfferPsbt } from '../cat21-offer/cat21-offer.helper.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { buildCat21TransferPsbt } from '../cat21-transfer/cat21-transfer.helper.js';
import type { BatchInscribeMode } from '../inscribe/inscription-batch.helper.js';
import { createBatchInscribeTransactions } from '../inscribe/inscription-batch.helper.js';
import { Network, toScureNetwork } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

/** A satpoint for a sat in these fixtures: one satpoint per sat, the same sat the same satpoint (`<txid>:<vout>:<offset>`). */
const satpointOf = (sat: number): string => `${'f'.repeat(64)}:0:${sat}`;

// Keys: compressed secp256k1 points for P2WPKH, x-only for P2TR.
const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_P2WPKH = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_P2TR = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK);
const RECIPIENT_P2TR = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(7)), undefined, btc.NETWORK).address!;

const addressOf = (script: Uint8Array | undefined): string =>
  btc.Address(btc.NETWORK).encode(btc.OutScript.decode(script!));

const coin = (id: string, value: number): CoreFundingUtxo => ({ txid: id.repeat(64).slice(0, 64), vout: 0, value });
const utxosPort = (coins: CoreFundingUtxo[]): UtxosPort => ({ spendableUtxos: async () => coins });
const cleanScan: ContentScanPort = { classify: async () => 'clean' };
const contentPort = (content: CatUtxoContent): CatUtxoContentPort => ({ inspectCatUtxo: async () => content });
/** `oneCatUtxoPort`'s answer (cat-utxo-content.fixtures.ts): one cat, nothing else, both indexes caught up. */
const ONE_CAT: CatUtxoContent = {
  indexed: true, assets: [{ kind: 'cat', id: 'a'.repeat(64) + 'i0', number: 1, satpoint: satpointOf(1_000_000), sat: 1_000_000 }], runeNames: [],
};
const CAT_B = 'b'.repeat(64) + 'i0';
const withAssets = (...assets: CatUtxoContent['assets']): CatUtxoContent => ({ ...ONE_CAT, assets: [...ONE_CAT.assets, ...assets] });

const transferParams = (over: Partial<TransferCoreParams> = {}): TransferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsPublicKey: ORDINALS_PUB,
  ordinalsAddress: ORDINALS_P2TR.address!,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_P2WPKH,
  catUtxo: { txid: 'a'.repeat(64), vout: 0, value: 546 },
  recipientAddress: RECIPIENT_P2TR,
  feeRatePerVbyte: 10,
  ...over,
});

const offerParams = (over: Partial<CreateOfferCoreParams> = {}): CreateOfferCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  paymentPublicKey: PAYMENT_PUB,
  paymentAddress: PAYMENT_P2WPKH,
  buyerReceiveAddress: ORDINALS_P2TR.address!,
  sellerPaymentAddress: RECIPIENT_P2TR,
  targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: ORDINALS_P2TR.script },
  priceSats: 21_000,
  feeRatePerVbyte: 10,
  ...over,
});

// ---- CONST-02: ord's default send trims a cat above MAX_POSTAGE (20000,
// transaction_builder.rs:138, strip_value :383-412); the SDK has no cap and
// preserves every size (SEND-05).
describe('CONST-02: no MAX_POSTAGE trim, the cat UTXO keeps its size', () => {
  // 64591 and 45370145 are cat UTXOs on mainnet (cat21-ord /output reads in
  // the mapping inputs, PROD-02); 20001 is the first size ord trims.
  it.each([20_001, 64_591, 45_370_145])('PRESERVE keeps a %i-sat cat whole at output 0', (value) => {
    const built = buildCat21TransferPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Mainnet,
      catUtxo: { txid: 'a'.repeat(64), vout: 0, value, scriptPubKey: ORDINALS_P2TR.script, tapInternalKey: ORDINALS_PUB },
      fundingInputs: [{ txid: 'b'.repeat(64), vout: 0, value: 50_000, scriptPubKey: btc.p2wpkh(PAYMENT_PUB).script }],
      destinations: { recipientAddress: RECIPIENT_P2TR, senderChangeAddress: PAYMENT_P2WPKH },
      feeSats: 1_100,
    });
    expect(btc.Transaction.fromPSBT(built.psbt).getOutput(0).amount).toBe(BigInt(value));
  });
});

// ---- FEE-02: ord's FeeRate accepts 0 (fee_rate.rs:16-25); the SDK refuses it.
describe('FEE-02: a fee rate of 0 is refused before anything is built', () => {
  it.each([
    ['transfer', () => simulateTransfer(transferParams({ feeRatePerVbyte: 0 }), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan })],
    ['offer-create', () => simulateCreateOffer(offerParams({ feeRatePerVbyte: 0 }), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan })],
  ] as const)('%s at 0 sat/vB answers insufficient', async (_op, run) => {
    await expect(run()).resolves.toMatchObject({ status: 'insufficient' });
  });
});

// ---- DUST-01c: an address getMinimumUtxoSize does not classify gets the
// conservative 546 floor instead of its rust-bitcoin `minimal_non_dust`.
describe('DUST-01c: unclassified address forms fall back to the 546 floor', () => {
  it.each([
    // BIP-350 valid witness v2 address (test vector).
    ['witness v2', 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs'],
    ['uppercase bech32 P2WPKH', PAYMENT_P2WPKH.toUpperCase()],
    ['uppercase bech32m P2TR', ORDINALS_P2TR.address!.toUpperCase()],
  ])('%s: changeDustFloor is 546', (_name, address) => {
    expect(changeDustFloor(address)).toBe(546);
  });
});

// ---- SEL-03: ord's add_value loops over several cardinals
// (transaction_builder.rs:337-362); every SDK operation funds from ONE coin.
describe('SEL-03: one funding coin, never two that only cover together', () => {
  it('two clean coins that cover only together answer insufficient', () => {
    const r = recommendFunding(
      [
        { txid: '1'.repeat(64), vout: 0, value: 600, bucket: 'clean' },
        { txid: '2'.repeat(64), vout: 0, value: 600, bucket: 'clean' },
      ],
      1_000,
    );
    expect(r.status).toBe('insufficient');
  });
});

// ---- SEND-02: ord refuses to send an output with additional inscriptions
// (transaction_builder.rs:214-225). The transfer core reads the cat UTXO and
// refuses before any coin is chosen.
describe('SEND-02: the transfer core refuses a cat UTXO ord would not send', () => {
  it.each<[string, CatUtxoContent, string]>([
    ['cats on two sats', withAssets({ kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(1_000_061), sat: 1_000_061 }), 'multiple-cats'],
    ['an ord inscription on another sat than the cat', withAssets({ kind: 'inscription', id: 'c'.repeat(64) + 'i0', number: 7, satpoint: satpointOf(1_000_400), sat: 1_000_400 }), 'additional-inscriptions'],
    ['no cat at all', { ...ONE_CAT, assets: [] }, 'no-cat'],
    ['an index that has not caught up', { ...ONE_CAT, indexed: false }, 'content-unknown'],
  ])('%s: simulateTransfer throws CatUtxoRefusedError', async (_name, content, reason) => {
    await expect(simulateTransfer(transferParams(), {
      catUtxoContent: contentPort(content), utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan,
    })).rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason });
  });
});

// ---- SEND-04: ord's default send self-funds from the cat when it covers
// dust + fee (transaction_builder.rs:318-364); the transfer core always needs
// a funding coin, even for a SHRINK whose freed surplus pays the fee.
describe('SEND-04: a SHRINK still needs a coin in the payment wallet', () => {
  it('a 30000-sat cat shrunk to 20000 with an empty payment wallet answers insufficient', async () => {
    const sim = await simulateTransfer(
      transferParams({ catUtxo: { txid: 'a'.repeat(64), vout: 0, value: 30_000 }, targetPostageSats: 20_000 }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([]), scan: cleanScan },
    );
    expect(sim.status).toBe('insufficient');
  });
});

// ---- SEND-10: ord sends change to its own change address
// (transaction_builder.rs:170-182); the SDK sends it to the payment address.
describe('SEND-10: transfer change goes to the payment address', () => {
  it.each([
    ['separate payment address (P2WPKH payment, P2TR ordinals)', transferParams()],
    ['one address for everything (P2TR)', transferParams({ paymentPublicKey: ORDINALS_PUB, paymentAddress: ORDINALS_P2TR.address! })],
  ])('%s', (_name, params) => {
    const built = buildTransfer(params, coin('c', 100_000), 2_000, true);
    expect(addressOf(btc.Transaction.fromPSBT(built.psbt).getOutput(1).script)).toBe(params.paymentAddress);
  });
});

// ---- SEND-12: ord sizes every input as a taproot key-path spend
// (transaction_builder.rs:451-475); the transfer core measures the real inputs.
describe('SEND-12: the transfer fee is sized on the real input types', () => {
  it('all taproot: the measured vsize equals ord\'s all-taproot estimate', async () => {
    const sim = await simulateTransfer(
      transferParams({ paymentPublicKey: ORDINALS_PUB, paymentAddress: ORDINALS_P2TR.address! }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    expect(sim.vsize).toBe(estimateTaprootVbytes(2, [34, 34]));
  });

  it('P2WPKH payment input: the measured vsize exceeds ord\'s all-taproot estimate', async () => {
    const sim = await simulateTransfer(
      transferParams(),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    expect(sim.vsize).toBeGreaterThan(estimateTaprootVbytes(2, [34, 22]));
  });
});

// ---- OFC-07: ord gives the seller input a P2WPKH-shaped witness for any
// seller (offer/create.rs:81-106); the SDK sizes it by the seller's script.
describe('OFC-07: the offer fee is sized on the seller input\'s real type', () => {
  it('a P2TR seller input weighs less than a P2WPKH one', async () => {
    const run = (scriptPubKey: Uint8Array) => simulateCreateOffer(
      offerParams({ targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey } }),
      { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: cleanScan },
    );
    const p2tr = await run(ORDINALS_P2TR.script);
    const p2wpkh = await run(btc.p2wpkh(PAYMENT_PUB).script);
    expect(p2wpkh.vsize! - p2tr.vsize!).toBeGreaterThan(0);
  });
});

// ---- Offer accept fixtures: a real buyer-signed offer.
const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const SELLER_P2TR = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK);
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;
const BUYER_PRIV = hex.decode('0101010101010101010101010101010101010101010101010101010101010101');
const BUYER_PUB = secp256k1.getPublicKey(BUYER_PRIV, true);
const BUYER_PAYMENT = btc.p2wpkh(BUYER_PUB, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_PUB.slice(1, 33), undefined, btc.NETWORK).address!;
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const PRICE = 21_000;

function buyerSignedOffer(sighashField: 'absent' | 'SIGHASH_ALL'): Uint8Array {
  const buyerInput = prepareBuyOfferBuyerInput({
    utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: BUYER_PUB,
    paymentAddress: BUYER_PAYMENT,
    isSimulation: false,
    network: Network.Mainnet,
  });
  const built = buildCat21BuyOfferPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { txid: CAT.txid, vout: CAT.vout, value: CAT.value, scriptPubKey: SELLER_P2TR.script },
    buyerInputs: [buyerInput],
    destinations: { buyerReceiveAddress: BUYER_RECEIVE, sellerPaymentAddress: SELLER_PAYMENT, buyerChangeAddress: BUYER_PAYMENT },
    priceSats: PRICE,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  if (sighashField === 'SIGHASH_ALL') tx.updateInput(1, { sighashType: btc.SigHash.ALL });
  tx.signIdx(BUYER_PRIV, 1, [btc.SigHash.ALL]);
  return tx.toPSBT();
}

// ---- OFA-01: ord's accept bails on ANY sighash field (offer/accept.rs:32-40);
// the SDK validator also accepts the field set to SIGHASH_ALL.
describe('OFA-01: the seller validator accepts an absent or SIGHASH_ALL sighash field', () => {
  it.each(['absent', 'SIGHASH_ALL'] as const)('buyer input sighash field %s: the offer validates', (field) => {
    const v = validateCat21BuyOfferPsbt({
      psbt: buyerSignedOffer(field),
      expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
      floorPriceSats: PRICE,
      expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
      network: Network.Mainnet,
    });
    expect(v.ok).toBe(true);
  });
});

// ---- OFA-04 / OFA-11: ord's accept refuses more than one inscription on the
// outgoing input and an input with none (offer/accept.rs:66-84). acceptOffer
// reads the cat UTXO and refuses before the seller is prompted; cats on the
// SAME sat are one unit and pass.
describe('OFA-04 / OFA-11: acceptOffer reads the seller cat UTXO before signing', () => {
  const acceptParams = (): AcceptOfferCoreParams => ({
    walletType: KnownOrdinalWalletType.xpub,
    network: Network.Mainnet,
    ordinalsAddress: SELLER_P2TR.address!,
    ordinalsPublicKey: hex.encode(SELLER_KEY.slice(1, 33)),
    offerPsbt: buyerSignedOffer('absent'),
    expectedSellerUtxo: { txid: CAT.txid, vout: CAT.vout },
    floorPriceSats: PRICE,
    expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
  });
  const broadcast: BroadcastPort = { broadcast: async () => ({ txid: 'settle-txid', channel: 'mempool' }) };

  it.each<[string, CatUtxoContent, string]>([
    ['cats on two sats', withAssets({ kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(1_000_061), sat: 1_000_061 }), 'multiple-cats'],
    ['an ord inscription on another sat than the cat', withAssets({ kind: 'inscription', id: 'c'.repeat(64) + 'i0', number: 7, satpoint: satpointOf(1_000_400), sat: 1_000_400 }), 'additional-inscriptions'],
    ['no cat at all', { ...ONE_CAT, assets: [] }, 'no-cat'],
  ])('%s: refused, the seller is never prompted', async (_name, content, reason) => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    await expect(acceptOffer(acceptParams(), { catUtxoContent: contentPort(content), broadcast, promptForSignedPsbt: prompt }))
      .rejects.toMatchObject({ name: 'CatUtxoRefusedError', reason });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a cat and its bonus cat on the same sat: the seller is prompted', async () => {
    const prompt = jest.fn((u: { base64: string; hex: string }) => Promise.resolve(u.base64));
    const sameSat: CatUtxoContent = withAssets({ kind: 'cat', id: CAT_B, number: 2, satpoint: satpointOf(1_000_000), sat: 1_000_000 });
    await acceptOffer(acceptParams(), { catUtxoContent: contentPort(sameSat), broadcast, promptForSignedPsbt: prompt })
      .catch(() => undefined);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

// ---- INS-06: ord's reveal inputs signal RBF (batch/plan.rs:718-736); every
// SDK reveal input is final. The single and child reveals are pinned in their
// own specs; this is the batch reveal (built by the child-reveal builder).
describe('INS-06: a batch reveal never signals RBF', () => {
  const scureNetwork = toScureNetwork(Network.Mainnet);
  const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
  const enc = (s: string) => new TextEncoder().encode(s);

  it.each<BatchInscribeMode>(['separate-outputs', 'shared-output', 'same-sat'])('%s: every reveal input is 0xffffffff', (mode) => {
    const r = createBatchInscribeTransactions({
      mode,
      inscriptions: [
        { body: enc('one'), contentType: 'text/plain;charset=utf-8' },
        { body: enc('two'), contentType: 'text/plain;charset=utf-8' },
      ],
      recipientAddress: RECIPIENT_P2TR,
      paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 1_000_000, status: { confirmed: true } },
      paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
      paymentAddress: btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scureNetwork, true).address!,
      feeRatePerVbyte: 3,
      network: Network.Mainnet,
    });
    const reveal = btc.Transaction.fromRaw(hex.decode(r.revealHex));
    expect(Array.from({ length: reveal.inputsLength }, (_, i) => reveal.getInput(i).sequence)).toEqual([0xffffffff]);
  });
});
