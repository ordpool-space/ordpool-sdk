/**
 * The typed errors an inscribe UI surfaces: each carries a stable code, a
 * message written for a person, and the numbers behind it. The developer
 * message stays what it was, so logs and error handling are unchanged.
 */

import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';

import { sentenceWithFiat } from '../format/amount-sentence.js';
import { coinTooSmall, InscribeInputError, inscribeUserMessage } from './inscribe-errors.js';
import { createInscribeTransactions } from './inscription.service.helper.js';
import type { CreateInscribeTransactionsArgs } from './inscription.service.helper.js';
import { packInscriptionProperties } from './inscription-properties.js';

const NETWORK = Network.Mainnet;
const scureNetwork = toScureNetwork(NETWORK);
const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const paymentAddress = btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scureNetwork, true).address!;

function build(overrides: Partial<CreateInscribeTransactionsArgs>) {
  return createInscribeTransactions({
    paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
    paymentAddress,
    recipientAddress: paymentAddress,
    body: new TextEncoder().encode('x'),
    contentType: 'text/plain',
    feeRatePerVbyte: 3,
    network: NETWORK,
    ...overrides,
  });
}

/** The error a call threw, typed. */
function caught(fn: () => unknown): InscribeInputError {
  try {
    fn();
  } catch (err) {
    if (err instanceof InscribeInputError) return err;
    throw err;
  }
  throw new Error('expected an InscribeInputError');
}

const USD = { rate: 65_000, currency: 'USD' };

describe('InscribeInputError', () => {
  it('a malformed gallery id: code, a message naming the id, and the id in details', () => {
    const e = caught(() => build({ gallery: ['not-an-id'] }));
    expect(e.code).toBe('invalid-inscription-id');
    expect(e.userMessage).toContain('"not-an-id" is not an inscription id');
    expect(e.details).toEqual({ inscriptionId: 'not-an-id' });
    // The developer message is unchanged.
    expect(e.message).toContain('expected 64 lowercase hex');
  });

  it('a sat below the dust limit into its coin: how much padding is needed, as a number', () => {
    const e = caught(() => build({ satOffset: 100 }));
    expect(e.code).toBe('sat-offset-needs-padding');
    expect(e.details).toEqual({ satOffset: 100, dustLimit: 330, neededPaddingSats: 230 });
    expect(e.userMessage).toContain('Add a second coin of at least\u00a0230\u00a0sats');
    expect([sentenceWithFiat(e.userMessageParts, USD), sentenceWithFiat(e.userMessageParts, null)]).toEqual([
      'This sat sits at offset\u00a0100\u00a0in its coin, below the minimum of\u00a0330\u00a0sats for an output. Add a second coin of at least\u00a0230\u00a0sats\u00a0($0.15) to pad it.', e.userMessage]);
  });

  it('a coin that cannot pay names what it holds', () => {
    const e = caught(() => build({ paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 700, status: { confirmed: true } } }));
    expect(e.code).toBe('insufficient-funds');
    expect(e.details).toEqual({ availableSats: 700 });
    expect(e.userMessage).toBe('This coin holds\u00a0700\u00a0sats, which does not cover the inscription and its fees.');
    expect([sentenceWithFiat(e.userMessageParts, USD), sentenceWithFiat(e.userMessageParts, null)])
      .toEqual(['This coin holds\u00a0700\u00a0sats\u00a0($0.46), which does not cover the inscription and its fees.', e.userMessage]);
  });

  it('a sat behind the end of a large coin: size and offset stand in the same unit', () => {
    const e = caught(() => build({ satOffset: 3_000_000, paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 2_000_000, status: { confirmed: true } } }));
    expect(e.code).toBe('sat-offset-outside-utxo');
    expect(e.userMessage).toBe('That sat is not in this coin: the coin holds\u00a02\u00a0000\u00a0000\u00a0sats, and the sat asked for would sit at offset\u00a03\u00a0000\u00a0000.');
  });

  it('a large amount reads in bitcoin for a person and in sats for an agent', () => {
    const e = new InscribeInputError('insufficient-funds', 'dev', coinTooSmall(5_000_000));
    expect([e.userMessage, e.agentMessage]).toEqual([
      'This coin holds\u00a00.05000000\u00a0BTC, which does not cover the inscription and its fees.',
      'This coin holds\u00a05\u00a0000\u00a0000\u00a0sats, which does not cover the inscription and its fees.',
    ]);
  });

  it('neither a file nor a delegate', () => {
    const e = caught(() => build({ body: undefined }));
    expect(e.code).toBe('body-or-delegate-required');
    expect(e.userMessage).toBe('Choose a file to inscribe, or an inscription to delegate to.');
  });

  it('a duplicate trait name, which makes ord drop the whole properties field', () => {
    const e = caught(() => packInscriptionProperties({ traits: [['a', 1], ['a', 2]] }));
    expect(e.code).toBe('duplicate-trait');
    expect(e.details).toEqual({ name: 'a' });
  });

  it('inscribeUserMessage: our message for our errors, the plain one otherwise', () => {
    expect(inscribeUserMessage(caught(() => build({ body: undefined }))))
      .toBe('Choose a file to inscribe, or an inscription to delegate to.');
    expect(inscribeUserMessage(new Error('something else'))).toBe('something else');
  });

  it('is a normal Error, so existing handling keeps working', () => {
    const e = caught(() => build({ gallery: ['not-an-id'] }));
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('InscribeInputError');
  });
});
