/**
 * @test-kind unit
 * Real:   readPayingCoins, the four core actions, the pick, the several-coins choice, the amount that is missing
 * Faked:  the coin list, the content scan, the coin read, the signer, the broadcast
 * Proves: a legacy coin whose details do not hold, or could not be held against its previous transaction, stays in
 *         the list and pays for nothing: not on its own, not by a deliberate pick, not among several, not in an amount;
 *         a deliberate pick is refused with the reason of the coin
 */
import { describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { insufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { assertPinnedFundingResolved } from '../cat21-fee/funding-selection-changed-error.js';
import { recommendMultiInputFunding } from '../cat21-fee/multi-input-funding.js';
import { transactionPaying } from '../cat21-script/previous-transaction.fixtures.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { readPayingCoins } from './coin-details.js';
import { createBid, simulateCreateBid } from './create-bid.core.js';
import { executeInscribe, simulateInscribe } from './inscribe.core.js';
import { executeMint, simulateMint } from './mint.core.js';
import type { CoreFundingUtxo } from './ports.js';
import { describeFundingPick, recommendAvoidingConfirmation, selectFunding } from './select-funding.js';
import { executeTransfer, simulateTransfer } from './transfer.core.js';

const PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const XONLY = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const ORDINALS = btc.p2tr(XONLY, undefined, btc.NETWORK);
const payer = { paymentAddress: btc.p2pkh(PUB, btc.NETWORK).address!, network: Network.Mainnet };

const coin = (value: number): CoreFundingUtxo => ({ ...transactionPaying([{ script: btc.p2pkh(PUB, btc.NETWORK).script, amount: BigInt(value) }]), vout: 0, value });
const GOOD = coin(300_000);
const REFUSED: Array<[string, string, CoreFundingUtxo]> = [
  ['another amount than its transaction says', 'coin-details-differ', { ...coin(100_000), value: 200_000 }],
  ['no previous transaction', 'coin-details-unread', { ...coin(200_000), transactionHex: undefined }],
];
const port = (coins: CoreFundingUtxo[]) => ({ spendableUtxos: async () => coins });
const OPTIONS = { assetSpend: 'after-notice' as const };
const at = (c: { txid: string } | null | undefined) => c?.txid ?? null;

describe.each(REFUSED)('a coin with %s', (_what, code, bad) => {
  const scan = () => ({ classify: jest.fn(async (_outpoint: string) => 'clean' as const) });
  const base = { walletType: KnownOrdinalWalletType.cat21wallet, paymentPublicKey: PUB, feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address' as const, ...payer };
  const cat = { txid: 'f'.repeat(64), vout: 0, value: 546 };
  const PREVIEWS = {
    mint: (ports: Ports) => simulateMint({ ...base, recipientAddress: ORDINALS.address! }, ports),
    inscribe: (ports: Ports) => simulateInscribe({ ...base, recipientAddress: ORDINALS.address!, body: new Uint8Array([1]), contentType: 'text/plain' }, ports),
    transfer: (ports: Ports) => simulateTransfer({ ...base, ordinalsPublicKey: XONLY, ordinalsAddress: ORDINALS.address!, catUtxo: cat, expectedCatId: 'a'.repeat(64), recipientAddress: ORDINALS.address! }, ports),
    bid: async (ports: Ports) => {
      const sim = await simulateCreateBid({
        ...base, buyerReceiveAddress: ORDINALS.address!, sellerPaymentAddress: ORDINALS.address!, targetCat: { ...cat, scriptPubKey: ORDINALS.script },
        expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 21_000,
      }, ports);
      return { ...sim, fundingUtxo: sim.buyerFundingUtxo };
    },
  };
  const ports = (coins: CoreFundingUtxo[]) => ({ utxos: port(coins), scan: scan(), catUtxoContent: oneCatUtxoPort });
  type Ports = ReturnType<typeof ports>;

  it.each(Object.entries(PREVIEWS))('%s: listed with its reason, never scanned, and the larger good coin pays', async (_name, preview) => {
    const asked = ports([bad, GOOD]);
    const sim = await preview(asked);
    const listed = sim.recommendation.candidates.find((c) => c.txid === bad.txid);
    const row = sim.candidateFees.find((f) => f.txid === bad.txid);
    expect({
      pays: at(sim.fundingUtxo), status: sim.status, scanned: asked.scan.classify.mock.calls.map(([o]) => o),
      listed: [listed?.bucket, listed?.landingRefusal?.code, listed?.landingRefusal?.kind], row: [row?.finalFeeSats, row?.unavailableReason],
    }).toEqual({ pays: GOOD.txid, status: 'ready', scanned: [`${GOOD.txid}:0`], listed: ['failed', code, 'hard'], row: [null, code] });
  });

  it.each(Object.entries(PREVIEWS))('%s: with no other coin nothing pays, and it is not called too little', async (_name, preview) => {
    const sim = await preview(ports([bad]));
    expect([at(sim.fundingUtxo), sim.status, at(sim.recommendation.recommended)]).toEqual([null, 'expert-required', bad.txid]);
  });

  const recommended = async (coins: CoreFundingUtxo[], verdict: 'clean' | 'has-assets' = 'clean') =>
    selectFunding(await readPayingCoins(port(coins), payer), 10_000, { classify: async () => verdict });

  it('a deliberate pick of it is dropped as not checked, also with the content it was picked with', async () => {
    for (const bucket of ['clean', 'failed'] as const) {
      const { pick, droppedSelection } = describeFundingPick(await recommended([bad, GOOD]), 10_000, { txid: bad.txid, vout: 0, bucket });
      expect([at(pick), droppedSelection?.reason]).toEqual([GOOD.txid, 'scan-failed']);
    }
  });

  // Read again, the same coin gives the same answer, so only a check that got no answer is worth repeating.
  const told = code === 'coin-details-differ' ? 'coin-details-differ' : 'funding-selection-changed';
  const never = async (): Promise<never> => { throw new Error('asked to sign'); };
  const EXECUTES = {
    mint: (pin: Pin) => executeMint({ ...base, ...pin, recipientAddress: ORDINALS.address! }, { ...ports([bad, GOOD]), ...out }, OPTIONS),
    inscribe: (pin: Pin) => executeInscribe({ ...base, ...pin, ordinalsAddress: ORDINALS.address!, recipientAddress: ORDINALS.address!, body: new Uint8Array([1]), contentType: 'text/plain' }, { ...ports([bad, GOOD]), ...out }, OPTIONS),
    transfer: (pin: Pin) => executeTransfer({ ...base, ...pin, ordinalsPublicKey: XONLY, ordinalsAddress: ORDINALS.address!, catUtxo: cat, expectedCatId: 'a'.repeat(64), recipientAddress: ORDINALS.address! }, { ...ports([bad, GOOD]), ...out }, OPTIONS),
    bid: (pin: Pin) => createBid({
      ...base, ...pin, buyerReceiveAddress: ORDINALS.address!, sellerPaymentAddress: ORDINALS.address!, targetCat: { ...cat, scriptPubKey: ORDINALS.script },
      expectedCatIds: [ONE_CAT_ID], expectedInscriptionIds: [], priceSats: 21_000,
    }, { ...ports([bad, GOOD]), ...out }, OPTIONS),
  };
  const out = { sign: { sign: never }, broadcast: { broadcast: never }, signBid: { signBuyerInputs: never }, transport: recordingInscribeTransport() };
  type Pin = { selectedFundingUtxo: CoreFundingUtxo };

  it.each(Object.entries(EXECUTES))('%s: a deliberate pick of it stops with the reason of the coin', async (_name, execute) => {
    await expect(execute({ selectedFundingUtxo: bad })).rejects.toMatchObject({ code: told });
  });

  it('the orchestrators guard names the same reason', async () => {
    const rec = await recommended([bad, GOOD]);
    let caught: unknown = null;
    try { assertPinnedFundingResolved({ txid: bad.txid, vout: 0 }, GOOD, rec, 10_000); } catch (err) { caught = err; }
    expect(caught).toMatchObject({ code: told });
  });

  it('the coin shown is one a person can pick, also when its contents could not be read', async () => {
    const rec = await selectFunding(await readPayingCoins(port([bad, GOOD]), payer), 10_000, { classify: async () => { throw new Error('no answer'); } });
    expect([rec.status, at(rec.recommended), rec.recommended?.bucket]).toEqual(['expert-required', GOOD.txid, 'failed']);
  });

  it('it is no way around a coin that needs a checkbox: that coin stays the one shown', async () => {
    const rec = await recommendAvoidingConfirmation(await recommended([bad, GOOD], 'has-assets'), 10_000, undefined, undefined, oneCatUtxoPort,
      async () => ({ code: 'needs-a-tick', userMessage: 'Tick.', userMessageCounts: [], kind: 'confirm' }));
    expect([at(rec.recommended), rec.candidates.map((c) => c.landingRefusal?.code)]).toEqual([GOOD.txid, [code, 'needs-a-tick']]);
  });

  it('it is not among several coins that pay together, and not in what the wallet has', async () => {
    const { candidates } = await recommended([bad, GOOD]);
    const both = recommendMultiInputFunding(candidates, (chosen) => chosen.reduce((sum, c) => sum + c.value, 0) >= 400_000);
    const missing = (coins: typeof candidates) => insufficientFunds({ action: 'mint', candidates: coins, requiredSats: 400_000, paymentAddress: payer.paymentAddress }).kind;
    expect([both.status, missing(candidates), missing(candidates.filter((c) => c.txid === bad.txid))]).toEqual(['insufficient', 'too-little', 'no-coins']);
  });
});

it('a segwit coin is listed as it came: its signature commits to the value', async () => {
  const plain = { txid: 'c'.repeat(64), vout: 0, value: 20_000 };
  expect(await readPayingCoins(port([plain]), { paymentAddress: btc.p2wpkh(PUB, btc.NETWORK).address!, network: Network.Mainnet })).toEqual([plain]);
});

it('a coin the action itself spends is not in the list', async () => {
  expect(await readPayingCoins(port([GOOD]), payer, [undefined, GOOD])).toEqual([]);
});
