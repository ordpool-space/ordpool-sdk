/**
 * @test-kind unit
 * Real:   simulateInscribeFees, simulateBatchInscribeFees, revealBreakdown, envelopePartBytes,
 *         buildInscriptionEnvelope, compressGzip
 * Faked:  nothing
 * Proves: the reveal breakdown names each part's exact envelope bytes (vectors
 *         from the push encoding), adding metadata grows exactly the metadata
 *         part, compression shrinks the body part, a batch has one entry per
 *         inscription, and the parts sum exactly to the reveal's weight,
 *         vsize and fee at integer and fractional rates
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { compressGzip } from './inscribe-compression.helper.js';
import { simulateBatchInscribeFees } from './inscription-batch.helper.js';
import { ORD_TAGS } from './inscription-envelope.js';
import { simulateInscribeFees, type SimulateInscribeFeesArgs } from './inscription-fee.helper.js';
import { prepareInscribeFundingInput } from './inscription-input-adapter.js';
import { REVEAL_PART_NAMES, type RevealBreakdown } from './reveal-breakdown.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const FUNDING_PRIV = new Uint8Array(32).fill(0x77);
const fundingPub = secp256k1.getPublicKey(FUNDING_PRIV, true);
const fundingAddress = btc.p2wpkh(fundingPub, scure).address!;
const recipient = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0x88)), undefined, scure, true).address!;
const fundingInput = prepareInscribeFundingInput({
  utxo: { txid: 'f'.repeat(64), vout: 0, value: 5_000_000, status: { confirmed: true } },
  paymentPublicKey: fundingPub,
  paymentAddress: fundingAddress,
  isSimulation: true,
  network: NETWORK,
});
const enc = (s: string) => new TextEncoder().encode(s);

const simulate = (over: Partial<SimulateInscribeFeesArgs> = {}) => simulateInscribeFees({
  feeRatePerVbyte: 5,
  body: enc('hello'),
  contentType: 'text/plain',
  fundingInput,
  senderChangeAddress: fundingAddress,
  recipientAddress: recipient,
  ephemeralPubkeyXonly: schnorr.getPublicKey(new Uint8Array(32).fill(0x42)),
  network: NETWORK,
  ...over,
});

const sums = (b: RevealBreakdown) => {
  const parts = b.inscriptions.flatMap((i) => REVEAL_PART_NAMES.map((n) => i[n]));
  return {
    weight: parts.reduce((s, p) => s + p.weight, b.rest.weight),
    vbytes: parts.reduce((s, p) => s + p.vbytes, b.rest.vbytes),
    feeSats: parts.reduce((s, p) => s + p.feeSats, b.rest.feeSats),
  };
};

describe('revealBreakdown: envelope vectors', () => {
  it('names each part by its pushes: body, content type, metadata, note', () => {
    const r = simulate({
      envelopeFields: [
        { tag: ORD_TAGS.metadata, value: new Uint8Array(100) },
        { tag: ORD_TAGS.note, value: enc('ordpool') },
      ],
    });
    const parts = r.revealBreakdown.inscriptions[0];
    expect(REVEAL_PART_NAMES.map((n) => [n, parts[n].envelopeBytes])).toEqual([
      ['body', 7], // OP_0 separator (1) + push of 5 bytes (1 + 5)
      ['contentType', 13], // tag push (2) + push of "text/plain" (1 + 10)
      ['metadata', 104], // tag push (2) + OP_PUSHDATA1 of 100 bytes (2 + 100)
      ['properties', 0],
      ['note', 10], // tag push (2) + push of "ordpool" (1 + 7)
      ['parent', 0],
      ['delegate', 0],
      ['otherFields', 0],
    ]);
  });

  it('adding metadata grows exactly the metadata part; every other part and the rest stay as they are', () => {
    const without = simulate().revealBreakdown;
    const withMeta = simulate({ envelopeFields: [{ tag: ORD_TAGS.metadata, value: new Uint8Array(100) }] }).revealBreakdown;
    const changed = REVEAL_PART_NAMES.filter((n) => withMeta.inscriptions[0][n].weight !== without.inscriptions[0][n].weight);
    expect({
      changed,
      metadataGrowth: withMeta.inscriptions[0].metadata.weight - without.inscriptions[0].metadata.weight,
      restWeight: withMeta.rest.weight - without.rest.weight,
    }).toEqual({ changed: ['metadata'], metadataGrowth: 104, restWeight: 0 });
  });

  it('compression shrinks the body part; the content-encoding tag is counted with the content type', async () => {
    const raw = enc('ordpool '.repeat(250));
    const gz = await compressGzip(raw);
    const plain = simulate({ body: raw }).revealBreakdown.inscriptions[0];
    const packed = simulate({
      body: gz,
      envelopeFields: [{ tag: ORD_TAGS.content_encoding, value: enc('gzip') }],
    }).revealBreakdown.inscriptions[0];
    expect({
      bodyShrinks: packed.body.weight < plain.body.weight,
      contentTypeGrowth: packed.contentType.weight - plain.contentType.weight,
    }).toEqual({ bodyShrinks: true, contentTypeGrowth: 7 }); // tag push (2) + push of "gzip" (1 + 4)
  });

  it('a batch gets one entry per inscription', () => {
    const r = simulateBatchInscribeFees({
      mode: 'separate-outputs',
      inscriptions: [
        { body: enc('one'), contentType: 'text/plain' },
        { body: enc('three!'), contentType: 'text/plain' },
      ],
      recipientAddress: recipient,
      paymentOutput: { txid: 'f'.repeat(64), vout: 0, value: 5_000_000, status: { confirmed: true } },
      paymentPublicKey: fundingPub,
      paymentAddress: fundingAddress,
      feeRatePerVbyte: 3,
      network: NETWORK,
    }, { fundingInput, senderChangeAddress: fundingAddress, ephemeralPubkeyXonly: new Uint8Array(32).fill(0x02) });
    expect(r.revealBreakdown.inscriptions.map((i) => i.body.envelopeBytes)).toEqual([5, 8]);
  });
});

describe('revealBreakdown: the parts sum to the reveal exactly', () => {
  it.each([0.1, 0.85, 1, 1.5, 1.501, 3.51, 5, 17.3, 250])('at %s sat/vB', (rate) => {
    const r = simulate({
      feeRatePerVbyte: rate,
      body: new Uint8Array(3_333).fill(0x61),
      envelopeFields: [
        { tag: ORD_TAGS.metadata, value: new Uint8Array(333) },
        { tag: ORD_TAGS.properties, value: new Uint8Array(77) },
        { tag: ORD_TAGS.note, value: enc('note') },
        { tag: ORD_TAGS.parent, value: new Uint8Array(36) },
      ],
    });
    expect({ ...sums(r.revealBreakdown), restFeeNonNegative: r.revealBreakdown.rest.feeSats >= 0 })
      .toEqual({ weight: r.revealWeight, vbytes: r.revealVsize, feeSats: r.revealFeeSats, restFeeNonNegative: true });
    // Each part's sats are its weight's share of the fee rounded down (in integers), so the remainder is the rest's.
    const notRoundedDown = r.revealBreakdown.inscriptions.flatMap((i) => REVEAL_PART_NAMES
      .filter((n) => !(i[n].feeSats * r.revealWeight <= r.revealFeeSats * i[n].weight
        && r.revealFeeSats * i[n].weight < (i[n].feeSats + 1) * r.revealWeight)));
    expect(notRoundedDown).toEqual([]);
  });
});
