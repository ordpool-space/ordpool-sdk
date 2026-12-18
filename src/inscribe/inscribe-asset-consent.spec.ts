/**
 * @test-kind unit
 * Real:   createInscribeTransactions (a real commit and reveal), inscribeFlowOf,
 *         inscribeConsentRequest, assertInscribeConsented, asset-consent.ts
 * Faked:  nothing; the coin's content is an InscribeLeaving literal
 * Proves: an asset on the coin holding the chosen sat is followed through
 *         the commit and then the reveal by ord's first-in-first-out sat
 *         assignment: before the chosen sat it goes to the padding output
 *         (home), inside the postage to the recipient, inside the rest of
 *         the commit output to the miner as fee (or to the tip, someone
 *         else), after it to the remainder (home). A reinscription is always
 *         stated, with where both go. Runes go to the first output that is
 *         not OP_RETURN, through the commit output into the reveal, and have
 *         no derived destination when the reveal etches a rune. A refusal is
 *         lifted only by the token of exactly the built request.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { createInscribeTransactions, type CreateInscribeTransactionsArgs } from './inscription.service.helper.js';
import {
  assertInscribeConsented, consentRequestsOf, inscribeConsentContext, inscribeConsentRequest, inscribeFlowOf,
  type InscribeLeaving,
} from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const paymentAddress = btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scure, true).address!;
const OWNER_PRIV = new Uint8Array(32).fill(0xef);
const owner = btc.p2tr(schnorr.getPublicKey(OWNER_PRIV), undefined, scure, true);
/** Someone else's address (the generator point's x-only key). */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const TIP = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;

const COIN = 20_000;
const CHOSEN = 5_000;
const POSTAGE = 600;
const OUTPOINT = `${'e'.repeat(64)}:0`;
const INSC = `${'c'.repeat(64)}i0`;

const source = (offset = CHOSEN) => ({
  txid: 'e'.repeat(64), vout: 0, value: COIN, scriptPubKey: owner.script,
  tapInternalKey: schnorr.getPublicKey(OWNER_PRIV), address: owner.address!, offset,
});

function build(over: Partial<CreateInscribeTransactionsArgs> = {}) {
  return createInscribeTransactions({
    paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
    paymentAddress,
    recipientAddress: FOREIGN,
    body: new TextEncoder().encode('onto a chosen sat'),
    contentType: 'text/plain',
    feeRatePerVbyte: 3,
    postageSats: POSTAGE,
    satSource: source(),
    network: NETWORK,
    ...over,
  });
}

const refusal = () => new InscribeInputError('action-input-carries-assets', 'sat-source carries more', 'The coin holding the chosen sat also carries more.', { role: 'sat-source', outpoint: OUTPOINT });
const leaving = (over: Partial<InscribeLeaving> = {}): InscribeLeaving => ({
  role: 'sat-source', outpoint: OUTPOINT, refusal: refusal(), placed: [], rareSats: [], runes: [], unchecked: false, ...over,
});
const ctx = (tipAddress: string | null = null) => inscribeConsentContext({ action: 'inscribe', network: NETWORK, paymentAddress, spentCoinScripts: [owner.script], tipAddress });
const placedAt = (offset: number, text = 'Cat #7') => ({ text, offset: BigInt(offset), onChosenSat: false });

describe('an asset on the sat-source coin, followed through commit and reveal', () => {
  const built = build();
  const flow = inscribeFlowOf(built, NETWORK);
  const commitOutput = built.commit.outputValueSats;
  const kindAt = (offset: number) => {
    const r = inscribeConsentRequest(leaving({ placed: [placedAt(offset)] }), flow, ctx());
    if (r === 'underivable') throw new Error('underivable');
    return r === null ? 'home' : r.items[0].destination.kind;
  };

  it.each([
    ['in front of the chosen sat: the padding output, home', 1_000, 'home'],
    ['the last sat in front of it', CHOSEN - 1, 'home'],
    ['the chosen sat itself: the recipient', CHOSEN, 'recipient'],
    ['the last sat of the postage', CHOSEN + POSTAGE - 1, 'recipient'],
    ['the first sat after the postage: the reveal fee', CHOSEN + POSTAGE, 'fee'],
    ['the last sat of the commit output', CHOSEN + commitOutput - 1, 'fee'],
    ['the first sat after the commit output: the remainder, home', CHOSEN + commitOutput, 'home'],
    ['the coin\'s last sat', COIN - 1, 'home'],
  ] as const)('%s', (_name, offset, kind) => {
    expect(kindAt(offset)).toBe(kind);
  });

  it('names what leaves, each with its destination, in the request\'s statements', () => {
    const r = inscribeConsentRequest(leaving({
      placed: [placedAt(1_000, 'Cat #1'), placedAt(CHOSEN + 10, 'Cat #2'), placedAt(CHOSEN + POSTAGE, 'Cat #3')],
      rareSats: [{ text: 'Uncommon sat from block 1', offset: BigInt(CHOSEN + commitOutput + 5) }],
    }), flow, ctx());
    expect(r !== 'underivable' && r?.statements).toEqual([
      'I know that Cat #2 goes to the recipient.',
      'I know that Cat #3 goes to the miner as fee and is lost.',
    ]);
  });

  it('content that could not be checked names every destination the coin\'s sats leave to', () => {
    const r = inscribeConsentRequest(leaving({ unchecked: true, refusal: new InscribeInputError('action-input-unchecked', 'u', 'u', {}) }), flow, ctx());
    expect(r !== 'underivable' && r && { reason: r.reason, statements: r.statements }).toEqual({
      reason: 'action-input-unchecked',
      statements: ['I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient and the miner as fee, where it is lost.'],
    });
  });
});

describe('a reinscription is always stated', () => {
  const onChosen = { text: `Inscription ${INSC}`, offset: BigInt(CHOSEN), onChosenSat: true };

  it('to someone else: both go to the recipient', () => {
    const r = inscribeConsentRequest(leaving({ placed: [onChosen] }), inscribeFlowOf(build(), NETWORK), ctx());
    expect(r !== 'underivable' && r && { reason: r.reason, statements: r.statements, items: r.items }).toEqual({
      reason: 'reinscription',
      statements: [`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${INSC}, and both go to the recipient.`],
      items: [],
    });
  });

  it('back to the wallet: still stated, without where both go', () => {
    const r = inscribeConsentRequest(leaving({ placed: [onChosen] }), inscribeFlowOf(build({ recipientAddress: owner.address! }), NETWORK), ctx());
    expect(r !== 'underivable' && r?.statements).toEqual([
      `I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${INSC}.`,
    ]);
  });
});

describe('runes on the sat-source coin', () => {
  const runes = ['UNCOMMON•GOODS 1'];

  it('with a padding output first, they go there: home, nothing to confirm', () => {
    expect(inscribeConsentRequest(leaving({ runes }), inscribeFlowOf(build(), NETWORK), ctx())).toBeNull();
  });

  it('with the chosen sat at offset 0, through the commit output into the reveal: the recipient', () => {
    const r = inscribeConsentRequest(leaving({ runes }), inscribeFlowOf(build({ satSource: source(0) }), NETWORK), ctx());
    expect(r !== 'underivable' && r?.statements).toEqual(['I know that UNCOMMON•GOODS 1 goes to the recipient.']);
  });

  it('a rune commitment in the envelope is no runestone: the reveal still sends them to its first output', () => {
    const r = inscribeConsentRequest(leaving({ runes }), inscribeFlowOf(build({ satSource: source(0), rune: 1_000_000n }), NETWORK), ctx());
    expect(r !== 'underivable' && r?.statements).toEqual(['I know that UNCOMMON•GOODS 1 goes to the recipient.']);
  });

  it('a reveal carrying a runestone gives them no derived destination, and the refusal stands', () => {
    // The SDK's reveals carry no runestone; a flow with one is built by hand.
    const real = inscribeFlowOf(build({ satSource: source(0) }), NETWORK);
    const [commit, reveal] = real.chain;
    const flow = {
      ...real,
      chain: [commit, { ...reveal, tx: { ...reveal.tx, outputs: [...reveal.tx.outputs, { value: 0n, script: '6a5d0100', address: null }] } }] as typeof real.chain,
    };
    expect(inscribeConsentRequest(leaving({ runes }), flow, ctx())).toBe('underivable');
    expect(() => assertInscribeConsented([leaving({ runes })], flow, ctx(), [{ token: 'f'.repeat(64) }])).toThrow('sat-source carries more');
  });
});

describe('the tip', () => {
  it('an asset riding into the tip output goes to an address that is not yours', () => {
    const built = build({ tip: { address: TIP, value: 1_000 } });
    const flow = inscribeFlowOf(built, NETWORK);
    const kinds = [CHOSEN + POSTAGE, CHOSEN + POSTAGE + 999].map((offset) => {
      const r = inscribeConsentRequest(leaving({ placed: [placedAt(offset)] }), flow, ctx(TIP));
      return r !== 'underivable' && r ? r.statements[0] : null;
    });
    expect(kinds).toContain(`I know that Cat #7 goes to an address that is not yours (${TIP}).`);
  });
});

describe('assertInscribeConsented lifts the refusal only for the token of the built request', () => {
  const built = build();
  const flow = inscribeFlowOf(built, NETWORK);
  const what = leaving({ placed: [placedAt(CHOSEN + 10)] });
  const request = inscribeConsentRequest(what, flow, ctx());
  if (request === null || request === 'underivable') throw new Error('expected a request');

  it('without a confirmation: the coin\'s refusal, carrying every request of the action', () => {
    let thrown: unknown;
    try {
      assertInscribeConsented([what], flow, ctx(), []);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InscribeInputError);
    expect({ code: (thrown as InscribeInputError).code, requests: consentRequestsOf(thrown as InscribeInputError) })
      .toEqual({ code: 'action-input-carries-assets', requests: [request] });
  });

  it('with the token: the requests come back', () => {
    expect(assertInscribeConsented([what], flow, ctx(), [{ token: request.token }])).toEqual([request]);
  });

  it('a token for another recipient does not fit', () => {
    const other = inscribeFlowOf(build({ recipientAddress: TIP }), NETWORK);
    expect(() => assertInscribeConsented([what], other, ctx(), [{ token: request.token }])).toThrow(InscribeInputError);
  });

  it('nothing leaving: no request, nothing to confirm', () => {
    expect(assertInscribeConsented([leaving({ placed: [placedAt(1_000)] })], flow, ctx(), [])).toEqual([]);
  });
});
