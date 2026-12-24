/**
 * @test-kind unit
 * Real:   simulateMint, simulateTransfer, simulateCreateBid, simulateInscribe,
 *         selectFunding, describeFundingPick, pickedFundingStatus
 * Faked:  the UTXO list and the content scan (ports), answering clean, named
 *         assets, unnamed assets, or throwing (a failed scan)
 * Proves: a deliberately picked funding coin goes through as `asset-notice`
 *         on every core, and the result says what the notice can truthfully
 *         say: `named-assets`, `unnamed-assets` (the scan named nothing) or
 *         `unknown-content` (the scan failed); a clean pick is `ready` with no
 *         cause; and a pick whose coin has no scan answer is dropped as
 *         `not-scanned`, never spent
 */
import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ContentScanPort, CoreFundingUtxo, UtxoClassification, UtxosPort } from './ports.js';
import { simulateMint } from './mint.core.js';
import { simulateTransfer } from './transfer.core.js';
import { simulateCreateBid } from './create-bid.core.js';
import { simulateInscribe } from './inscribe.core.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { describeFundingPick, pickedFundingStatus, unpickedFundingStatus } from './select-funding.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { AnnotatedFundingUtxo, ExpertRequiredCause, FundingRecommendation } from '../cat21-fee/funding-safety.js';
import { UtxoAssetDetail } from './ports.js';
import { inscriptionOffFirstSatPort, OFF_FIRST_SAT_ID } from './cat-utxo-content.fixtures.js';

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK).address!;
const SELLER_KEY = hex.decode('030000000000000000000000000000000000000000000000000000000000000002');

const NAMED_DETAIL: UtxoAssetDetail = { inscriptionIds: [OFF_FIRST_SAT_ID], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};

/** The one funding coin every case offers, picked explicitly. */
const COIN: CoreFundingUtxo = { txid: 'd'.repeat(64), vout: 0, value: 200_000 };
const OUTPOINT = `${COIN.txid}:${COIN.vout}`;

const utxos: UtxosPort = { spendableUtxos: async () => [{ ...COIN }] };
const scanAnswering = (answer: UtxoClassification | 'throws'): ContentScanPort => ({
  classify: async (outpoint) => {
    if (outpoint !== OUTPOINT) return 'clean';
    if (answer === 'throws') throw new Error('scan failed');
    return answer;
  },
});

/** Each core's simulate call with COIN pinned as shown, reduced to status, coin and cause. */
const CORES: Array<{
  name: string;
  run: (scan: ContentScanPort, pin: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail }) =>
    Promise<{ status: string; coin: { txid: string } | null; cause: ExpertRequiredCause | null }>;
}> = [
  {
    name: 'mint',
    run: async (scan, pin) => {
      const sim = await simulateMint({
        walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
        paymentPublicKey: PAYMENT_PUB, paymentAddress: PAYMENT_ADDR, recipientAddress: ORDINALS_ADDR,
        feeRatePerVbyte: 10, selectedFundingUtxo: { ...COIN, ...pin },
      }, { catUtxoContent: inscriptionOffFirstSatPort, utxos, scan });
      return { status: sim.status, coin: sim.fundingUtxo, cause: sim.fundingCause };
    },
  },
  {
    name: 'transfer',
    run: async (scan, pin) => {
      const sim = await simulateTransfer({
        walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
        ordinalsPublicKey: ORDINALS_PUB, ordinalsAddress: ORDINALS_ADDR,
        paymentPublicKey: PAYMENT_PUB, paymentAddress: PAYMENT_ADDR,
        catUtxo: { txid: 'a'.repeat(64), vout: 0, value: 546 },
        expectedCatId: 'a'.repeat(64), recipientAddress: ORDINALS_ADDR,
        feeRatePerVbyte: 10, selectedFundingUtxo: { ...COIN, ...pin },
      }, { catUtxoContent: oneCatUtxoPort, utxos, scan });
      return { status: sim.status, coin: sim.fundingUtxo, cause: sim.fundingCause };
    },
  },
  {
    name: 'create-bid',
    run: async (scan, pin) => {
      const sim = await simulateCreateBid({
        walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
        paymentPublicKey: PAYMENT_PUB, paymentAddress: PAYMENT_ADDR, buyerReceiveAddress: ORDINALS_ADDR,
        sellerPaymentAddress: btc.p2wpkh(SELLER_KEY, btc.NETWORK).address!,
        targetCat: { txid: 'a'.repeat(64), vout: 0, value: 546, scriptPubKey: btc.p2tr(SELLER_KEY.slice(1, 33), undefined, btc.NETWORK).script },
        expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 21_000,
        feeRatePerVbyte: 10, selectedFundingUtxo: { ...COIN, ...pin },
      }, { catUtxoContent: oneCatUtxoPort, utxos, scan });
      return { status: sim.status, coin: sim.buyerFundingUtxo, cause: sim.fundingCause };
    },
  },
  {
    name: 'inscribe',
    run: async (scan, pin) => {
      const sim = await simulateInscribe({
        walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
        paymentPublicKey: PAYMENT_PUB, paymentAddress: PAYMENT_ADDR, recipientAddress: ORDINALS_ADDR,
        body: new TextEncoder().encode('<html><!--cubes--></html>'), contentType: 'text/html;charset=utf-8',
        feeRatePerVbyte: 10, selectedFundingUtxo: { ...COIN, ...pin },
      }, { catUtxoContent: inscriptionOffFirstSatPort, utxos, scan });
      return { status: sim.status, coin: sim.fundingUtxo, cause: sim.fundingCause };
    },
  },
];

const CASES: Array<{
  name: string;
  scan: UtxoClassification | 'throws';
  pin: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail };
  status: 'ready' | 'asset-notice';
  cause: ExpertRequiredCause | null;
}> = [
  { name: 'a clean coin', scan: 'clean', pin: { bucket: 'clean' }, status: 'ready', cause: null },
  { name: 'a coin with named assets', scan: { verdict: 'has-assets', assets: NAMED_DETAIL }, pin: { bucket: 'assets', assets: NAMED_DETAIL }, status: 'asset-notice', cause: 'named-assets' },
  { name: 'a coin whose assets the scan could not name', scan: 'has-assets', pin: { bucket: 'assets' }, status: 'asset-notice', cause: 'unnamed-assets' },
  { name: 'a coin whose scan failed', scan: 'throws', pin: { bucket: 'failed' }, status: 'asset-notice', cause: 'unknown-content' },
];

describe.each(CORES)('$name: a deliberately picked funding coin says why it is not plain bitcoin', ({ run }) => {
  it.each(CASES)('$name: $status, cause $cause', async ({ scan, pin, status, cause }) => {
    const r = await run(scanAnswering(scan), pin);
    expect(r.coin?.txid).toBe(COIN.txid);
    expect(r.status).toBe(status);
    expect(r.cause).toBe(cause);
  });
});

describe('describeFundingPick: a pinned coin is spent only on a finished scan', () => {
  const rec = (bucket: UtxoScanBucket): FundingRecommendation<AnnotatedFundingUtxo> => ({
    status: 'scanning', recommended: null, candidates: [{ ...COIN, bucket }],
  });

  it.each(['unscanned', 'scanning'] as const)('a %s coin is dropped as not-scanned, even when it was pinned in that state', (bucket) => {
    const { pick, droppedSelection } = describeFundingPick(rec(bucket), 1_000, { ...COIN, bucket });
    expect(pick).toBeNull();
    expect(droppedSelection).toEqual({ txid: COIN.txid, vout: COIN.vout, reason: 'not-scanned' });
  });

  it('pickedFundingStatus refuses a coin without a scan answer', () => {
    expect(() => pickedFundingStatus({ bucket: 'scanning' })).toThrow('a coin whose scan has no answer (scanning) is never a pick');
  });
});

describe('unpickedFundingStatus: why no coin resolves', () => {
  it.each([
    ['insufficient', 'insufficient'],
    ['scanning', 'scanning'],
    ['expert-required', 'expert-required'],
    ['asset-notice', 'expert-required'],
    ['auto', 'expert-required'],
  ] as const)('%s => %s', (status, expected) => {
    expect(unpickedFundingStatus(status)).toBe(expected);
  });
});
