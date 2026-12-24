import { describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { BroadcastOutcomeUnknownError } from '../cat21-broadcast/broadcast-response.js';
import { CAT21_MINT_POSTAGE_SATS } from '../cat21-mint/cat21-mint.helper.js';
import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { broadcastSigned, spendOfSignedTx } from './broadcast-spend.js';
import { executeMint } from './mint.core.js';
import { BroadcastPort, CoreFundingUtxo, SignPort } from './ports.js';
import { executeTransfer } from './transfer.core.js';

// Plain NODE unit test. The sign port finalizes the built transaction with a
// placeholder witness per input (the shape a wallet's signature has), so the
// spend is read from a real transaction of the core's making.

const PAYMENT_PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const ORDINALS_PUB = hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37');
const PAYMENT_ADDR = btc.p2wpkh(PAYMENT_PUB, btc.NETWORK).address!;
const ORDINALS_ADDR = btc.p2tr(ORDINALS_PUB, undefined, btc.NETWORK).address!;
const FUNDING: CoreFundingUtxo = { txid: 'c'.repeat(64), vout: 0, value: 100_000 };

function finalizeWithPlaceholder(tx: btc.Transaction): void {
  for (let i = 0; i < tx.inputsLength; i++) tx.updateInput(i, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
}

const rawSign: SignPort = {
  sign: async (psbt) => {
    const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
    finalizeWithPlaceholder(tx);
    return { hex: tx.hex, weight: tx.weight };
  },
};
const okBroadcast: BroadcastPort = { broadcast: async () => ({ txid: 'ok-txid', channel: 'mempool' }) };
const original = new BroadcastOutcomeUnknownError('broadcast HTTP 502: (empty body)');
/** Every hex the failing port was handed, in order. */
const sent: string[] = [];
const unknownBroadcast: BroadcastPort = { broadcast: async (h) => { sent.push(h); throw original; } };
const ports = (broadcast: BroadcastPort) => ({
  utxos: { spendableUtxos: async () => [FUNDING] },
  scan: { classify: async () => 'clean' as const },
  catUtxoContent: oneCatUtxoPort,
  sign: rawSign,
  broadcast,
});

async function caught(p: Promise<unknown>): Promise<BroadcastOutcomeUnknownError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(BroadcastOutcomeUnknownError);
  return err as BroadcastOutcomeUnknownError;
}

describe('executeMint: a broadcast that may have gone out carries its spend', () => {
  const mintParams = {
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    paymentPublicKey: PAYMENT_PUB,
    paymentAddress: PAYMENT_ADDR,
    recipientAddress: ORDINALS_ADDR,
    feeRatePerVbyte: 10,
  };

  it('fee equals the success path fee for the same tx; amount is the cat postage', async () => {
    const ok = await executeMint(mintParams, ports(okBroadcast), { assetSpend: 'after-notice' });
    const err = await caught(executeMint(mintParams, ports(unknownBroadcast), { assetSpend: 'after-notice' }));
    expect(err.spend).toEqual({ feeSats: ok.feeSats, amountSats: CAT21_MINT_POSTAGE_SATS });
    const hexSent = sent[sent.length - 1];
    expect(err.signedTx).toEqual({ txid: btc.Transaction.fromRaw(hex.decode(hexSent)).id, hex: hexSent });
    expect(err.message).toBe(original.message);
    expect(err.detail).toBe(original.detail);
    expect(err.cause).toBe(original);
  });
});

describe('executeTransfer: a broadcast that may have gone out carries its spend', () => {
  it.each([546, 3_000, 9_000])('cat UTXO of %i sats: amount is the cat, fee equals the success path fee', async (catValue) => {
    const transferParams = {
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Mainnet,
      ordinalsPublicKey: ORDINALS_PUB,
      ordinalsAddress: ORDINALS_ADDR,
      paymentPublicKey: PAYMENT_PUB,
      paymentAddress: PAYMENT_ADDR,
      catUtxo: { txid: 'a'.repeat(64), vout: 0, value: catValue },
      expectedCatId: 'a'.repeat(64),
      recipientAddress: ORDINALS_ADDR,
      feeRatePerVbyte: 10,
    };
    const ok = await executeTransfer(transferParams, ports(okBroadcast), { assetSpend: 'after-notice' });
    const err = await caught(executeTransfer(transferParams, ports(unknownBroadcast), { assetSpend: 'after-notice' }));
    expect(err.spend).toEqual({ feeSats: ok.feeSats, amountSats: catValue });
    expect(err.cause).toBe(original);
  });
});

describe('broadcastSigned', () => {
  it('passes any other error through as the same instance', async () => {
    const refusal = new Error('broadcast HTTP 400: dust');
    const port: BroadcastPort = { broadcast: async () => { throw refusal; } };
    await expect(broadcastSigned(port, '00', () => ({ feeSats: 1, amountSats: 1 }))).rejects.toBe(refusal);
  });
});

describe('spendOfSignedTx', () => {
  const payerScript = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(PAYMENT_ADDR));
  const build = (inputTxid: string) => {
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({ txid: inputTxid, index: 1, witnessUtxo: { script: payerScript, amount: 20_000n } });
    tx.addOutputAddress(ORDINALS_ADDR, 7_000n, btc.NETWORK);
    tx.addOutputAddress(PAYMENT_ADDR, 12_500n, btc.NETWORK);
    return tx;
  };

  it('fee is inputs minus outputs; change to the payer is not amount', () => {
    const tx = build('d'.repeat(64));
    expect(spendOfSignedTx(tx.toPSBT(), hex.encode(tx.unsignedTx), PAYMENT_ADDR, Network.Mainnet))
      .toEqual({ feeSats: 500, amountSats: 7_000 });
  });

  it('is null when a signed input is not in the PSBT, so nothing is estimated', () => {
    const psbt = build('d'.repeat(64)).toPSBT();
    const other = build('e'.repeat(64));
    expect(spendOfSignedTx(psbt, hex.encode(other.unsignedTx), PAYMENT_ADDR, Network.Mainnet)).toBeNull();
  });
});

describe('broadcastSigned: the signed transaction on an unknown outcome', () => {
  it('a hex that is not a transaction leaves signedTx and spend null; the outcome error still reaches the caller', async () => {
    const spend = jest.fn(() => ({ feeSats: 1, amountSats: 1 }));
    const err = await caught(broadcastSigned(unknownBroadcast, 'zz', spend));
    expect(err.signedTx).toBeNull();
    expect(err.spend).toBeNull();
    expect(spend).not.toHaveBeenCalled();
    expect(err.cause).toBe(original);
  });

  it('without a spend function the spend is null and the signed transaction is still set', async () => {
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({ txid: 'f'.repeat(64), index: 0 });
    tx.addOutputAddress(ORDINALS_ADDR, 1_000n, btc.NETWORK);
    finalizeWithPlaceholder(tx);
    const raw = tx.hex;
    const err = await caught(broadcastSigned(unknownBroadcast, raw));
    expect(err.signedTx).toEqual({ txid: tx.id, hex: raw });
    expect(err.spend).toBeNull();
  });
});
