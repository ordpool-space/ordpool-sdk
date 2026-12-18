/**
 * @test-kind unit
 * Real:   estimateMintBeforeConnect, estimateInscribeBeforeConnect, and the
 *         connected flows they must agree with (simulateMint, simulateInscribe)
 * Faked:  the connected flows' UTXO and scan ports: one clean coin, the same
 *         one the estimate is built on
 * Proves: before a wallet is connected, every surface gets the price the
 *         connected flow would quote for the shared synthetic wallet (P2WPKH
 *         payment holding 0.1 BTC, P2TR recipient), with the form's choices
 *         (rate, tip, postage, commit rate, content) carried into the number
 */
import { describe, expect, it } from '@jest/globals';

import { simulateInscribe } from '../cat21-core/inscribe.core.js';
import { simulateMint } from '../cat21-core/mint.core.js';
import { ContentScanPort, UtxosPort } from '../cat21-core/ports.js';
import { estimateMintBeforeConnect } from '../cat21-mint/mint-pre-connect-estimate.js';
import { estimateInscribeBeforeConnect } from '../inscribe/inscribe-pre-connect-estimate.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { preConnectWallet } from './pre-connect-funding.js';
import { unreadCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';

const TIP_ADDR = 'bc1p33wm0auhr9kkahzd6l0kqj85af4cswn276hsxg6zpz85xe2r0y8syx4e5t';
const BODY = new TextEncoder().encode('<html><!--cubes--></html>');
const CONTENT_TYPE = 'text/html;charset=utf-8';

/** The connected flow's ports for a wallet that holds exactly the pre-connect coin. */
function walletWithThePreConnectCoin(): { utxos: UtxosPort; scan: ContentScanPort; catUtxoContent: CatUtxoContentPort } {
  const { fundingUtxo } = preConnectWallet(Network.Mainnet);
  return {
    catUtxoContent: unreadCatUtxoPort,
    utxos: { spendableUtxos: async () => [{ txid: fundingUtxo.txid, vout: fundingUtxo.vout, value: fundingUtxo.value }] },
    scan: { classify: async () => 'clean' },
  };
}

describe('preConnectWallet', () => {
  it('is a native segwit payer holding all 21 000 000 BTC that inscribes and mints to a taproot address', () => {
    const wallet = preConnectWallet(Network.Mainnet);
    expect([wallet.paymentAddress, wallet.recipientAddress, wallet.fundingUtxo.value]).toEqual([
      'bc1q0xcqpzrky6eff2g52qdye53xkk9jxkvrh6yhyw',
      'bc1p33wm0auhr9kkahzd6l0kqj85af4cswn276hsxg6zpz85xe2r0y8syx4e5t',
      21_000_000 * 100_000_000,
    ]);
  });
});

describe('the pre-connect coin\'s value is not part of the price', () => {
  // The estimate is the with-change price: any coin that leaves change pays
  // the same, so the synthetic coin's value is a size that leaves change, not
  // a claim about what people hold.
  const wallet = preConnectWallet(Network.Mainnet);
  const holding = (value: number) => ({
    catUtxoContent: unreadCatUtxoPort,
    utxos: { spendableUtxos: async () => [{ txid: 'e'.repeat(64), vout: 0, value }] },
    scan: { classify: async () => 'clean' as const },
  });
  const who = {
    walletType: KnownOrdinalWalletType.unisat,
    network: Network.Mainnet,
    paymentPublicKey: wallet.paymentPublicKey,
    paymentAddress: wallet.paymentAddress,
    recipientAddress: wallet.recipientAddress,
    feeRatePerVbyte: 10,
  };

  it('a mint from a 0.0001, 0.1 or 10 BTC coin costs what the estimate says', async () => {
    const totals = await Promise.all([10_000, 10_000_000, 1_000_000_000].map(async (value) => {
      const sim = await simulateMint(who, holding(value));
      return sim.changeSats === null ? null : value - sim.changeSats;
    }));
    expect(totals).toEqual(Array(3).fill(estimateMintBeforeConnect({ feeRatePerVbyte: 10, network: Network.Mainnet }).totalSats));
  });

  it('an inscription from a 0.0001, 0.1 or 10 BTC coin needs what the estimate says', async () => {
    const totals = await Promise.all([10_000, 10_000_000, 1_000_000_000].map(async (value) =>
      (await simulateInscribe({ ...who, body: BODY, contentType: CONTENT_TYPE }, holding(value))).fundingRequirementSats));
    expect(totals).toEqual(Array(3).fill(estimateInscribeBeforeConnect({
      feeRatePerVbyte: 10, body: BODY, contentType: CONTENT_TYPE, network: Network.Mainnet,
    }).totalSats));
  });
});

describe('estimateMintBeforeConnect', () => {
  it.each([
    ['10 sat/vB', 10, undefined],
    ['the 0.1 sat/vB relay floor', 0.1, undefined],
    ['a fractional rate', 2.7, undefined],
    ['a tip output', 10, { address: TIP_ADDR, valueSats: 1_000 }],
  ])('%s: the price the connected mint quotes for the same wallet', async (_name, rate, tip) => {
    const wallet = preConnectWallet(Network.Mainnet);
    const connected = await simulateMint({
      walletType: KnownOrdinalWalletType.unisat,
      network: Network.Mainnet,
      paymentPublicKey: wallet.paymentPublicKey,
      paymentAddress: wallet.paymentAddress,
      recipientAddress: wallet.recipientAddress,
      feeRatePerVbyte: rate,
      tip,
    }, walletWithThePreConnectCoin());
    if (connected.feeSats === null || connected.changeSats === null) {
      throw new Error(`the connected mint did not build: ${connected.status}`);
    }

    const estimate = estimateMintBeforeConnect({ feeRatePerVbyte: rate, network: Network.Mainnet, tip });

    expect(estimate).toEqual({
      isEstimate: true,
      totalSats: 21_000_000 * 100_000_000 - connected.changeSats,
      networkFeeSats: connected.feeSats,
      catSats: 546,
      tipSats: tip?.valueSats ?? 0,
      vsize: connected.vsize,
    });
  });

  it('at 10 sat/vB a mint costs 546 + 1530 sats for 153 vB', () => {
    expect(estimateMintBeforeConnect({ feeRatePerVbyte: 10, network: Network.Mainnet })).toEqual({
      isEstimate: true, totalSats: 2076, networkFeeSats: 1530, catSats: 546, tipSats: 0, vsize: 153,
    });
  });

  it('a rate that is not positive is refused, never quoted', () => {
    expect(() => estimateMintBeforeConnect({ feeRatePerVbyte: 0, network: Network.Mainnet }))
      .toThrow('feeRatePerVbyte must be positive');
  });
});

describe('estimateInscribeBeforeConnect', () => {
  it.each([
    ['10 sat/vB', 10],
    ['the 0.1 sat/vB relay floor', 0.1],
    ['a fractional rate', 2.7],
  ])('%s: the funding requirement the connected inscribe quotes for the same wallet', async (_name, rate) => {
    const wallet = preConnectWallet(Network.Mainnet);
    const connected = await simulateInscribe({
      walletType: KnownOrdinalWalletType.unisat,
      network: Network.Mainnet,
      paymentPublicKey: wallet.paymentPublicKey,
      paymentAddress: wallet.paymentAddress,
      recipientAddress: wallet.recipientAddress,
      body: BODY,
      contentType: CONTENT_TYPE,
      feeRatePerVbyte: rate,
    }, walletWithThePreConnectCoin());

    const estimate = estimateInscribeBeforeConnect({
      feeRatePerVbyte: rate, body: BODY, contentType: CONTENT_TYPE, network: Network.Mainnet,
    });

    expect([estimate.isEstimate, estimate.totalSats, estimate.simulation.fundingRequirementSats])
      .toEqual([true, connected.fundingRequirementSats, connected.fundingRequirementSats]);
  });

  it('the form\'s postage, tip and commit rate each move the price by what they cost', () => {
    const base = { feeRatePerVbyte: 10, body: BODY, contentType: CONTENT_TYPE, network: Network.Mainnet };
    const plain = estimateInscribeBeforeConnect(base);
    const morePostage = estimateInscribeBeforeConnect({ ...base, postageSats: plain.simulation.commitOutputValueSats });
    const tipped = estimateInscribeBeforeConnect({ ...base, tip: { address: TIP_ADDR, value: 1_000 } });
    const cheaperCommit = estimateInscribeBeforeConnect({ ...base, commitFeeRatePerVbyte: 1 });

    const postage = plain.simulation.commitOutputValueSats - plain.simulation.revealFeeSats;
    expect({
      morePostage: morePostage.totalSats - plain.totalSats,
      tipped: tipped.totalSats - plain.totalSats - tipped.simulation.revealFeeSats + plain.simulation.revealFeeSats,
      cheaperCommit: plain.totalSats - cheaperCommit.totalSats,
    }).toEqual({
      morePostage: plain.simulation.commitOutputValueSats - postage,
      tipped: 1_000,
      cheaperCommit: plain.simulation.commitFeeSats - cheaperCommit.simulation.commitFeeSats,
    });
    expect(cheaperCommit.simulation.commitFeeSats).toBe(plain.simulation.commitVsize);
  });

  it('an inscription costing more than any wallet holds is still quoted', () => {
    // 350 kB at 1000 sat/vB: the commit output alone is 88 140 546 sats.
    const heavy = estimateInscribeBeforeConnect({
      feeRatePerVbyte: 1000, body: new Uint8Array(350_000), contentType: 'image/png', network: Network.Mainnet,
    });
    expect(heavy.simulation.commitOutputValueSats).toBe(88_140_546);
  });

  it('a bigger file costs more', () => {
    const base = { feeRatePerVbyte: 10, contentType: CONTENT_TYPE, network: Network.Mainnet };
    const small = estimateInscribeBeforeConnect({ ...base, body: new Uint8Array(100) });
    const large = estimateInscribeBeforeConnect({ ...base, body: new Uint8Array(1_100) });
    expect(large.totalSats - small.totalSats).toBe(large.simulation.revealFeeSats - small.simulation.revealFeeSats);
    // Witness bytes weigh 1 WU each: 1000 more body bytes; the body's pushes
    // grow from one OP_PUSHDATA1 (2 bytes) to 520 + 520 + 60 as two
    // OP_PUSHDATA2 and one direct push (3 + 3 + 1); the script's witness
    // length prefix grows from 1 byte to 3 once it passes 252 bytes.
    expect(large.simulation.revealWeight - small.simulation.revealWeight).toBe(1000 + (7 - 2) + (3 - 1));
  });
});

describe('pre-connect estimates through the package entries', () => {
  it('the main entry carries both, the wallet-free inscribe-fee entry carries the inscribe one', async () => {
    // Read by name, so a missing export fails here at run time.
    const main: Record<string, unknown> = await import('../index.js');
    const inscribeFee: Record<string, unknown> = await import('../inscribe-fee/index.js');
    expect([
      main['estimateMintBeforeConnect'], main['estimateInscribeBeforeConnect'], main['preConnectWallet'],
      inscribeFee['estimateInscribeBeforeConnect'], inscribeFee['PRE_CONNECT_FUNDING_SATS'],
    ]).toEqual([
      estimateMintBeforeConnect, estimateInscribeBeforeConnect, preConnectWallet,
      estimateInscribeBeforeConnect, 21_000_000 * 100_000_000,
    ]);
  });
});
