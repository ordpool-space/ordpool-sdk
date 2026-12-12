import { describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { InscriptionParserService } from 'ordpool-parser';

import { Network, toScureNetwork } from '../network.js';
import { EnvelopeSpendTx, inputsSpendingIntoEnvelope, spendsOutputIntoEnvelope, witnessCarriesEnvelope } from './envelope-spend.js';
import { createInscribeTransactions } from './inscription.service.helper.js';

// Plain unit test. The commit and reveal come from the SDK's own inscribe
// builder; the esplora shape (vin[].txid, vout, witness as hex, prevout type)
// is what electrs returns for GET /tx/:txid.

const net = toScureNetwork(Network.Mainnet);
const PRIV = new Uint8Array(32).fill(0xab);
const PAYMENT = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, net, true);

const built = createInscribeTransactions({
  paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
  paymentPublicKey: schnorr.getPublicKey(PRIV),
  paymentAddress: PAYMENT.address!,
  recipientAddress: btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, net, true).address!,
  body: new TextEncoder().encode('envelope spend'),
  contentType: 'text/plain',
  feeRatePerVbyte: 8,
  network: Network.Mainnet,
});

const reveal = btc.Transaction.fromRaw(hex.decode(built.revealHex));
const REVEAL_WITNESS = reveal.getInput(0).finalScriptWitness!.map(w => hex.encode(w)); // why: the builder finalizes the reveal
const COMMIT = built.commitTxid;
const OTHER = 'e'.repeat(64);
const KEY_PATH = [hex.encode(new Uint8Array(64).fill(1))];
const P2WPKH = ['3044' + '02'.repeat(34) + '01', '02' + 'aa'.repeat(32)];

const revealInput = { txid: COMMIT, vout: 0, witness: REVEAL_WITNESS, prevout: { scriptpubkey_type: 'v1_p2tr' } };

describe('spendsOutputIntoEnvelope on a real commit/reveal pair', () => {
  it('the reveal spends the commit into an envelope', () => {
    const tx: EnvelopeSpendTx = { vin: [revealInput] };
    expect(spendsOutputIntoEnvelope(tx, COMMIT)).toBe(true);
    expect(spendsOutputIntoEnvelope(tx, COMMIT.toUpperCase())).toBe(true);
  });

  it('agrees with ordpool-parser: the parser reads an inscription from the same witness', () => {
    expect(InscriptionParserService.parse({ txid: built.revealTxid, vin: [{ witness: REVEAL_WITNESS }] })).toHaveLength(1);
    expect(witnessCarriesEnvelope(REVEAL_WITNESS)).toBe(true);
  });

  it('the reveal does not spend another parent', () => {
    expect(spendsOutputIntoEnvelope({ vin: [revealInput] }, OTHER)).toBe(false);
  });

  it('a reveal with several inputs: only the one that spends the commit into the envelope is listed', () => {
    const tx: EnvelopeSpendTx = {
      vin: [
        { txid: OTHER, vout: 0, witness: KEY_PATH, prevout: { scriptpubkey_type: 'v1_p2tr' } },
        revealInput,
        { txid: COMMIT, vout: 1, witness: KEY_PATH, prevout: { scriptpubkey_type: 'v1_p2tr' } },
        { txid: OTHER, vout: 1, witness: REVEAL_WITNESS, prevout: { scriptpubkey_type: 'v1_p2tr' } },
      ],
    };
    expect(inputsSpendingIntoEnvelope(tx, COMMIT)).toEqual([1]);
    expect(inputsSpendingIntoEnvelope(tx, OTHER)).toEqual([3]);
  });

  it('an ordinary child of the commit (key-path spend of its change) is no envelope', () => {
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 1, witness: KEY_PATH, prevout: { scriptpubkey_type: 'v1_p2tr' } }] }, COMMIT)).toBe(false);
  });

  it('a P2WPKH spend is never read for an envelope when its prevout says so', () => {
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 1, witness: P2WPKH, prevout: { scriptpubkey_type: 'v0_p2wpkh' } }] }, COMMIT)).toBe(false);
    // the same witness labelled v0_p2wsh is skipped too, even though it holds the reveal's leaf script
    expect(spendsOutputIntoEnvelope({ vin: [{ ...revealInput, prevout: { scriptpubkey_type: 'v0_p2wsh' } }] }, COMMIT)).toBe(false);
  });

  it('without a prevout the witness is read', () => {
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 0, witness: REVEAL_WITNESS }] }, COMMIT)).toBe(true);
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 0, witness: KEY_PATH }] }, COMMIT)).toBe(false);
  });

  it('a legacy spend without a witness is no envelope', () => {
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 0, witness: null }] }, COMMIT)).toBe(false);
    expect(spendsOutputIntoEnvelope({ vin: [{ txid: COMMIT, vout: 0 }] }, COMMIT)).toBe(false);
  });
});

describe('witnessCarriesEnvelope', () => {
  const script = (h: string, ...rest: string[]) => [h, ...rest, 'c0' + 'aa'.repeat(32)];

  it.each([
    ['OP_0 OP_IF push "ord"', script('0063036f726468'), true],
    ['an empty PUSHDATA1 as OP_FALSE', script('4c0063036f726468'), true],
    ['"ord" through PUSHDATA1', script('00634c036f726468'), true],
    ['an annex after the control block', [...script('0063036f726468'), '50aa'], true],
    ['OP_IF without the empty push first', script('63036f726468'), false],
    ['OP_1 instead of the empty push before OP_IF', script('5163036f726468'), false],
    ['"orc" instead of "ord"', script('0063036f726368'), false],
    ['"ord" as data inside another push', script('06' + '0063036f7264'), false],
    ['an annex alone after one element', ['0063036f726468', '50aa'], false],
  ] as const)('%s -> %s', (_label, witness, expected) => {
    expect(witnessCarriesEnvelope(witness)).toBe(expected);
  });

  it.each([
    ['a leaf script that does not decode', script('4c')],
    ['an element that is not hex', script('zz')],
    ['a control block that is not hex next to a readable leaf script', ['0063036f726368', 'zz']],
    ['an odd-length element', script('006')],
    ['a witness that is not a list', '0063036f726468' as unknown as string[]],
  ])('fails closed on %s', (_label, witness) => {
    expect(witnessCarriesEnvelope(witness)).toBe(true);
  });
});

describe('fails closed on input it cannot read', () => {
  it.each([
    ['a parent txid that is not 64 hex', { vin: [revealInput] }, 'abc'],
    ['a transaction without vin', {} as EnvelopeSpendTx, COMMIT],
    ['null', null as unknown as EnvelopeSpendTx, COMMIT],
  ])('%s', (_label, tx, parent) => {
    expect(inputsSpendingIntoEnvelope(tx, parent)).toEqual([-1]);
    expect(spendsOutputIntoEnvelope(tx, parent)).toBe(true);
  });

  it('an input without a readable txid is listed', () => {
    expect(inputsSpendingIntoEnvelope({ vin: [revealInput, { txid: 7 as unknown as string, vout: 0, witness: KEY_PATH }] }, OTHER)).toEqual([1]);
  });
});
