import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { attachDummyBuyerSig } from '../testing/fixtures.js';
import { ContentScanPort, CoreFundingUtxo, BidCreateSignPort, UtxosPort } from './ports.js';
import { CreateBidCoreParams, createBid, simulateCreateBid } from './create-bid.core.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';

// Plain NODE unit test — no jsdom.

const BUYER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000001');
const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');
const BUYER_PAYMENT = btc.p2wpkh(BUYER_KEY, btc.NETWORK).address!;
const BUYER_RECEIVE = btc.p2tr(BUYER_KEY.slice(1, 33), undefined, btc.NETWORK).address!;
const SELLER_PAYMENT = btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!;
const SELLER_CAT_SCRIPT = btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK).script;

const coin = (id: string, value: number): CoreFundingUtxo => ({ txid: id.repeat(64).slice(0, 64), vout: 0, value });
const op = (u: { txid: string; vout: number }) => `${u.txid}:${u.vout}`;

const params = (over: Partial<CreateBidCoreParams> = {}): CreateBidCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  paymentPublicKey: BUYER_KEY,
  paymentAddress: BUYER_PAYMENT,
  buyerReceiveAddress: BUYER_RECEIVE,
  sellerPaymentAddress: SELLER_PAYMENT,
  targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: SELLER_CAT_SCRIPT },
  expectedCatIds: [ONE_CAT_ID],
  expectedInscriptionIds: [],
  priceSats: 21_000,
  feeRatePerVbyte: 10,
  ...over,
});

const utxosPort = (coins: CoreFundingUtxo[]): UtxosPort => ({ spendableUtxos: async () => coins });
const scanPort = (verdicts: Record<string, 'clean' | 'has-assets'> = {}): ContentScanPort => ({
  classify: async (outpoint) => verdicts[outpoint] ?? 'clean',
});
const signBidPort = () => {
  const calls: number[][] = [];
  const port: BidCreateSignPort = {
    signBuyerInputs: async (psbt, indexes) => { calls.push(indexes); return attachDummyBuyerSig(psbt, BUYER_KEY, 1); },
  };
  return { calls, port };
};

describe('create-bid.core — simulateCreateBid', () => {
  it('AUTO: a clean covering coin => ready with change', async () => {
    const clean = coin('c', 100_000);
    const sim = await simulateCreateBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([clean]), scan: scanPort() });
    expect(sim.status).toBe('ready');
    expect(sim.buyerFundingUtxo?.txid).toBe(clean.txid);
    expect(sim.changeSats).toBeGreaterThan(0);
    expect(sim.feeSats).toBeGreaterThan(0);
  });

  it('names the seller it trades with: the payment address and the cat UTXO address', async () => {
    const sim = await simulateCreateBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: scanPort() });

    expect(sim.counterpartyAddresses).toEqual([
      SELLER_PAYMENT,
      btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK).address!,
    ]);
  });

  it('funds price + the cat REAL value + fee on a NON-546 cat (ord parity)', async () => {
    const clean = coin('c', 100_000);
    const sim = await simulateCreateBid(params({ targetCat: { txid: 'a'.repeat(64), vout: 0, value: 9_000, scriptPubKey: SELLER_CAT_SCRIPT } }), {
      catUtxoContent: oneCatUtxoPort,
      utxos: utxosPort([clean]),
      scan: scanPort(),
    });
    expect(sim.status).toBe('ready');
    // change + price + cat value (9000) + fee == funding, proving no 546 hardcode.
    expect((sim.changeSats ?? 0) + 21_000 + 9_000 + (sim.feeSats ?? 0)).toBe(100_000);
  });

  it('EXPERT-REQUIRED: only an asset coin covers', async () => {
    const asset = coin('d', 100_000);
    const sim = await simulateCreateBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: 'has-assets' }) });
    expect(sim.status).toBe('expert-required');
  });

  it('INSUFFICIENT: coin too small for price + cat + fee', async () => {
    const sim = await simulateCreateBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 900)]), scan: scanPort() });
    expect(sim.status).toBe('insufficient');
  });
});

describe('create-bid.core — createBid', () => {
  it('buyer-signs inputs [1] and returns the bid PSBT (no broadcast)', async () => {
    const signBid = signBidPort();
    const artifact = await createBid(params(), {
      catUtxoContent: oneCatUtxoPort,
      utxos: utxosPort([coin('c', 100_000)]),
      scan: scanPort(),
      signBid: signBid.port,
    },
      { assetSpend: 'after-notice' });
    expect(signBid.calls).toEqual([[1]]); // buyer input index; input 0 stays for the seller
    const bid = btc.Transaction.fromPSBT(artifact.bidPsbt);
    expect(bid.getInput(1).finalScriptWitness).toEqual([new Uint8Array(71).fill(1), BUYER_KEY]);
    expect(bid.getInput(1).partialSig).toBeUndefined();
    expect(bid.getInput(0).finalScriptWitness).toBeUndefined();
    expect(artifact.feeSats).toBeGreaterThan(0);
  });

  it.each([
    ['P2TR', SELLER_CAT_SCRIPT], ['P2WPKH', btc.p2wpkh(SELLER_KEY).script],
    ['P2SH-P2WPKH', btc.p2sh(btc.p2wpkh(SELLER_KEY)).script], ['P2PKH', btc.p2pkh(SELLER_KEY).script],
  ])('a cat on a %s coin: the lowest rate nodes relay is enough, half of it is refused before the wallet is asked', async (_, scriptPubKey) => {
    const targetCat = { txid: 'a'.repeat(64), vout: 0, value: 9_000, scriptPubKey };
    const at = (feeRatePerVbyte: number) => {
      const signBid = signBidPort();
      const ports = { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', 100_000)]), scan: scanPort(), signBid: signBid.port };
      return { done: createBid(params({ targetCat, feeRatePerVbyte }), ports, { assetSpend: 'after-notice' }), calls: signBid.calls };
    };
    const lowest = at(0.1);
    await expect(lowest.done).resolves.toMatchObject({ changeSats: 100_000 - 21_000 - 9_000 - (await lowest.done).feeSats });
    expect(lowest.calls).toEqual([[1]]);
    const half = at(0.05);
    await expect(half.done).rejects.toThrow(/^This bid could not be mined \(fee-below-minimum: fee \d+, size \d+ vB\), so nothing was signed\.$/);
    expect(half.calls).toEqual([]);
  });

  it('EXPERT-REQUIRED: refuses, does not sign', async () => {
    const asset = coin('d', 100_000);
    const signBid = signBidPort();
    await expect(
      createBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([asset]), scan: scanPort({ [op(asset)]: 'has-assets' }), signBid: signBid.port }, { assetSpend: 'after-notice' }),
    ).rejects.toThrow(/Select a funding UTXO/);
    expect(signBid.calls).toHaveLength(0);
  });

  it('EXPERT OVERRIDE: an explicit pick of the asset coin, shown with its assets, is honoured', async () => {
    const asset = coin('d', 100_000);
    const signBid = signBidPort();
    const artifact = await createBid(params({ selectedFundingUtxo: { ...asset, bucket: 'assets' } }), {
      catUtxoContent: oneCatUtxoPort,
      utxos: utxosPort([asset]),
      scan: scanPort({ [op(asset)]: 'has-assets' }),
      signBid: signBid.port,
    },
      { assetSpend: 'after-notice' });
    expect(signBid.calls).toHaveLength(1);
    expect(artifact.buyerFundingUtxo.txid).toBe(asset.txid);
  });
});

describe('simulateCreateBid: the spent coin carries what it pays over the rate', () => {
  it('the result, the coin\'s candidateFees row and the definition agree, for a coin with change and one that folds it', async () => {
    // Seam: a consumer reads the figure off the result for the coin it spends,
    // and the picker reads it off that coin's row. Both must be the one
    // definition, or the card and the summary disagree about the same coin.
    const run = (value: number) => simulateCreateBid(params(), { catUtxoContent: oneCatUtxoPort, utxos: utxosPort([coin('c', value)]), scan: scanPort() });
    const roomy = await run(100_000);
    // Sized so the change would be one sat under the payment address's floor.
    const folds = await run(100_000 - (roomy.changeSats ?? 0) + changeDustFloor(BUYER_PAYMENT) - 1);
    const view = (r: typeof roomy) => ({
      result: r.absorbedSubDustSats,
      row: r.candidateFees[0]?.absorbedSubDustSats,
      definition: (r.feeSats ?? 0) - feeSatsAtRate(r.vsize ?? 0, 10),
    });
    const folded = view(folds).result ?? 0;
    expect({ roomy: view(roomy), folds: view(folds), foldPositive: folded > 0, changeBack: folds.changeSats }).toEqual({
      roomy: { result: 0, row: 0, definition: 0 },
      folds: { result: folded, row: folded, definition: folded },
      foldPositive: true,
      changeBack: 0,
    });
  });
});

describe('create-bid.core: the cat being bid on never funds the bid', () => {
  // The seller's cat is input 0. If the buyer's wallet also lists that
  // outpoint, offering it as funding would spend it twice.
  it('is no candidate, even as the largest clean coin in the list', async () => {
    const target = params().targetCat;
    const other = coin('c', 100_000);
    const sim = await simulateCreateBid(params(), {
      catUtxoContent: oneCatUtxoPort,
      utxos: utxosPort([{ txid: target.txid, vout: target.vout, value: 500_000 }, other]),
      scan: scanPort(),
    });
    expect(sim.recommendation.candidates.map(op)).toEqual([op(other)]);
    expect(sim.buyerFundingUtxo && op(sim.buyerFundingUtxo)).toBe(op(other));
  });
});
