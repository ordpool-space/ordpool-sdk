/**
 * @test-kind unit
 * Real:   createInscribeTransactions, createChildInscribeTransactions,
 *         createBatchChildInscribeTransactions
 * Faked:  nothing; the coins are fixed outpoints
 * Proves: every inscribe builder refuses a legacy (P2PKH) payment address with
 *         the same code and the same sentence, before a PSBT exists, and
 *         builds for the same key at its Native SegWit address
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { InscribeInputError } from './inscribe-errors.js';
import { createBatchChildInscribeTransactions } from './inscription-batch.helper.js';
import { createChildInscribeTransactions, createInscribeTransactions } from './inscription.service.helper.js';

const scureNetwork = toScureNetwork(Network.Mainnet);
const paymentPublicKey = secp256k1.getPublicKey(new Uint8Array(32).fill(0xab), true);
const LEGACY = btc.p2pkh(paymentPublicKey, scureNetwork).address!;
const SEGWIT = btc.p2wpkh(paymentPublicKey, scureNetwork).address!;

const ownerKey = schnorr.getPublicKey(new Uint8Array(32).fill(0xcd));
const owner = btc.p2tr(ownerKey, undefined, scureNetwork, true);
const parentUtxo = { txid: '1'.repeat(64), vout: 0, value: 546, scriptPubKey: owner.script, tapInternalKey: ownerKey };
const parentId = `${'1'.repeat(64)}i0`;

const content = { body: new TextEncoder().encode('hello'), contentType: 'text/plain' };
const sharedArgs = (paymentAddress: string) => ({
  paymentOutput: { txid: 'f'.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } },
  paymentPublicKey, paymentAddress, recipientAddress: owner.address!, feeRatePerVbyte: 3, network: Network.Mainnet,
});

const builders: Array<[string, (paymentAddress: string) => { commitPsbt: Uint8Array }]> = [
  ['one inscription', (a) => createInscribeTransactions({ ...sharedArgs(a), ...content })],
  ['a child inscription', (a) => createChildInscribeTransactions({
    ...sharedArgs(a), ...content, parentInscriptionId: parentId, parentUtxo: { utxo: parentUtxo, returnAddress: owner.address! },
  })],
  ['a batch with a parent', (a) => createBatchChildInscribeTransactions({
    ...sharedArgs(a), mode: 'separate-outputs', inscriptions: [content], parents: [{ id: parentId, utxo: parentUtxo, returnAddress: owner.address! }],
  })],
];

describe.each(builders)('%s paid from a legacy address', (_, build) => {
  it('is refused with its code and the sentence for the person', () => {
    let refusal: unknown;
    try { build(LEGACY); } catch (err) { refusal = err; }
    if (!(refusal instanceof InscribeInputError)) throw new Error(`expected an InscribeInputError, got ${String(refusal)}`);
    expect([refusal.code, refusal.userMessage, refusal.details]).toEqual([
      'unsupported-payment-address',
      'This wallet pays from a legacy address, which cannot be used to inscribe. Switch it to Native SegWit or Taproot.',
      { paymentAddress: LEGACY },
    ]);
  });

  it('is built when the same key pays from its Native SegWit address', () => {
    expect(btc.Transaction.fromPSBT(build(SEGWIT).commitPsbt).inputsLength).toBe(1);
  });
});
