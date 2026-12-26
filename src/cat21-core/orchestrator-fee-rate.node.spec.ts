/**
 * @test-kind unit
 * Real:   Cat21MintOrchestrator, InscribeMintOrchestrator, Cat21TransferOrchestrator,
 *         Cat21CreateBidOrchestrator (setFeeRate), isRelayableFeeRate
 * Faked:  getUtxos / scan / broadcast / inscribe transport (IO ports, never reached by setFeeRate)
 * Proves: every orchestrator takes a fractional fee rate from the minimum relay
 *         fee up (0.1, 0.85, 1.501, 3.51 sat/vB) and ignores one below it, so
 *         the person-facing path holds the same fee-rate floor as the
 *         operation gates the agent path calls
 */
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { describe, expect, it } from '@jest/globals';

import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { ContentScanPort } from './ports.js';
import { oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const getUtxos = async (): Promise<TxnOutput[]> => [];
const scan: ContentScanPort = { classify: async () => 'clean' };
const common = { getUtxos, scan, network: Network.Mainnet, fundingTopology: 'derive' as const };

interface FeeRateTarget {
  setFeeRate(rate: number): void;
  getSnapshot(): { feeRate: number | null };
}

const ORCHESTRATORS: Array<[string, () => FeeRateTarget]> = [
  ['Cat21MintOrchestrator', () => new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: unreadCatUtxoPort, ...common, broadcast: async () => 'unused' })],
  ['InscribeMintOrchestrator', () => new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), catUtxoContent: unreadCatUtxoPort,  ...common, transport: recordingInscribeTransport() })],
  ['Cat21TransferOrchestrator', () => new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...common, broadcast: async () => 'unused' })],
  ['Cat21CreateBidOrchestrator', () => new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, ...common })],
];

describe.each(ORCHESTRATORS)('%s.setFeeRate', (_name, make) => {
  it('takes every fractional rate from the minimum relay fee up', () => {
    const o = make();
    const seen: Array<number | null> = [];
    for (const rate of [0.1, 0.85, 1.501, 3.51]) {
      o.setFeeRate(rate);
      seen.push(o.getSnapshot().feeRate);
    }
    expect(seen).toEqual([0.1, 0.85, 1.501, 3.51]);
  });

  it('ignores a rate below the minimum relay fee, zero and a non-finite rate', () => {
    const o = make();
    o.setFeeRate(1.5);
    for (const rate of [0.09, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) o.setFeeRate(rate);
    expect(o.getSnapshot().feeRate).toBe(1.5);
  });
});
