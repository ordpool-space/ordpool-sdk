/**
 * @test-kind unit
 * Real:   asset-consent.ts (FIFO sat ranges, rune destination, statements, token)
 * Faked:  nothing; transactions are FlowTx literals
 * Proves: a sat lands in the output ord's first-in-first-out assignment
 *         gives it, the fee included; runes go to the first non-OP_RETURN
 *         output and have no derived destination under a runestone; an
 *         output paying an own script is home; the statements name the
 *         destination, the fee as lost; the token changes with every field
 *         it binds (network, action, role, outpoint, reason, item, output
 *         index, output script, unchecked destinations).
 */
import { describe, expect, it } from '@jest/globals';

import { Network } from '../network.js';
import {
  assetConsentRequest, consentGiven, destinationOf, leavingDestinationsOfInput, needsConsent, runeDestinationVout,
  satDestinationVout, satRangesOfInput, type AssetConsentRequestInput, type FlowTx,
} from './asset-consent.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';

const RECIPIENT = '5120' + '11'.repeat(32);
const OWN = '5120' + '22'.repeat(32);
const out = (value: number, script: string) => ({ value: BigInt(value), script, address: null });

// Inputs 1000 + 600; outputs 546 (recipient), 900 (own change); fee 154.
const TX: FlowTx = { inputValues: [1000n, 600n], outputs: [out(546, RECIPIENT), out(900, OWN)] };

describe('satRangesOfInput: ord\'s first-in-first-out assignment', () => {
  it('splits each input over the outputs in order, the rest is the fee', () => {
    expect(satRangesOfInput(TX, 0)).toEqual([{ from: 0n, to: 546n, vout: 0 }, { from: 546n, to: 1000n, vout: 1 }]);
    expect(satRangesOfInput(TX, 1)).toEqual([{ from: 0n, to: 446n, vout: 1 }, { from: 446n, to: 600n, vout: null }]);
  });

  it.each([
    [0, 0n, 0], [0, 545n, 0], [0, 546n, 1], [0, 999n, 1], [1, 445n, 1], [1, 446n, null], [1, 599n, null],
  ] as const)('input %i offset %s lands in %s', (input, offset, vout) => {
    expect(satDestinationVout(TX, input, offset)).toBe(vout);
  });

  it('an offset outside the input is an internal error, never a guess', () => {
    expect(() => satDestinationVout(TX, 0, 1000n)).toThrow('outside input 0');
  });
});

describe('runeDestinationVout', () => {
  it('the first output that is not OP_RETURN', () => {
    expect(runeDestinationVout({ inputValues: [1000n], outputs: [out(0, '6a0548656c6c6f'), out(546, RECIPIENT)] })).toBe(1);
    expect(runeDestinationVout(TX)).toBe(0);
  });

  it('no derived destination under a runestone or with only OP_RETURN outputs', () => {
    expect(runeDestinationVout({ inputValues: [1000n], outputs: [out(546, RECIPIENT), out(0, '6a5d0100')] })).toBeNull();
    expect(runeDestinationVout({ inputValues: [1000n], outputs: [out(0, '6a00')] })).toBeNull();
  });
});

describe('destinationOf', () => {
  const own = new Set([OWN]);
  it('an own script is home, another script the counterparty, no output the fee', () => {
    expect(destinationOf(TX, 1, 'recipient', own)).toBe('home');
    expect(destinationOf(TX, 0, 'buyer', own)).toEqual({ kind: 'buyer', vout: 0, script: RECIPIENT, address: null });
    expect(destinationOf(TX, null, 'recipient', own)).toEqual({ kind: 'fee', vout: null, script: null, address: null });
  });

  it('an output to the recipient\'s script that is not an own script is not home', () => {
    expect(destinationOf(TX, 0, 'recipient', new Set([OWN]))).toMatchObject({ kind: 'recipient', vout: 0 });
  });

  it('leaving destinations of an input skip home and repeat nothing', () => {
    expect(leavingDestinationsOfInput(TX, 1, 'recipient', own)).toEqual([{ kind: 'fee', vout: null, script: null, address: null }]);
    expect(leavingDestinationsOfInput(TX, 0, 'recipient', own).map((d) => d.vout)).toEqual([0]);
  });
});

const RARE_SAT = { kind: 'rare-sat' as const, id: '5000000000', name: 'the uncommon sat from block 1', link: null };

const BASE: AssetConsentRequestInput = {
  network: Network.Mainnet,
  action: 'transfer',
  role: 'cat-utxo',
  outpoint: `${'a'.repeat(64)}:0`,
  reason: 'additional-inscriptions',
  items: [{ kind: 'inscription', text: 'Inscription cc…i0', id: 'cc…i0', link: null, destination: { kind: 'recipient', vout: 0, script: RECIPIENT, address: null } }],
  unchecked: null,
  moreRareSats: null,
  reinscription: null,
};

describe('assetConsentRequest: statements', () => {
  it('names each item and its destination; the fee says the asset is lost', () => {
    const r = assetConsentRequest({
      ...BASE,
      items: [
        BASE.items[0],
        { kind: 'cat', text: 'Cat #7', id: 'Cat #7', link: null, destination: { kind: 'fee', vout: null, script: null, address: null } },
        { kind: 'rune', text: 'Rune UNCOMMON•GOODS 1', id: 'UNCOMMON•GOODS 1', link: null, destination: { kind: 'buyer', vout: 0, script: RECIPIENT, address: null } },
      ],
      unchecked: { destinations: [{ kind: 'recipient', vout: 0, script: RECIPIENT, address: null }, { kind: 'fee', vout: null, script: null, address: null }], known: [] },
    });
    expect(r.statements).toEqual([
      nb('I know that Inscription cc…i0 goes to the recipient (output 0).'),
      nb('I know that Cat #7 goes to the miner as fee and is lost.'),
      nb('I know that Rune UNCOMMON•GOODS 1 goes to the buyer (output 0).'),
      nb('I know that the contents of this coin could not be checked, so the cat may not be on it, and whatever is on it goes to the recipient (output 0) and the miner as fee, where it is lost.'),
    ]);
  });

  it('an output that is neither the counterparty nor the fee is named as not yours, with its address', () => {
    const r = assetConsentRequest({ ...BASE, items: [
      { kind: 'cat', text: 'Cat #7', id: 'Cat #7', link: null, destination: { kind: 'other', vout: 2, script: RECIPIENT, address: 'bc1ptip' } },
      { kind: 'cat', text: 'Cat #8', id: 'Cat #8', link: null, destination: { kind: 'other', vout: 3, script: RECIPIENT, address: null } },
    ] });
    expect(r.statements).toEqual([
      nb('I know that Cat #7 goes to an address that is not yours (bc1ptip).'),
      nb('I know that Cat #8 goes to an output that is not yours (output 3).'),
    ]);
  });

  it('needs a confirmation only when something leaves', () => {
    expect(needsConsent({ items: [], unchecked: null, moreRareSats: null, reinscription: null })).toBe(false);
    expect(needsConsent({ items: [], unchecked: { destinations: [], known: [] }, moreRareSats: null, reinscription: null })).toBe(false);
    expect(needsConsent(BASE)).toBe(true);
  });
});

describe('the token binds the confirmation to what was shown', () => {
  const token = assetConsentRequest(BASE).token;

  it('is a sha256 hex, the same for the same request', () => {
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(assetConsentRequest({ ...BASE }).token).toBe(token);
  });

  it.each<[string, AssetConsentRequestInput]>([
    ['another network', { ...BASE, network: Network.Testnet4 }],
    ['another action', { ...BASE, action: 'accept-bid' }],
    ['another role', { ...BASE, role: 'seller-utxo' }],
    ['another coin', { ...BASE, outpoint: `${'b'.repeat(64)}:0` }],
    ['another reason', { ...BASE, reason: 'runes' }],
    ['another item', { ...BASE, items: [{ ...BASE.items[0], text: 'Inscription dd…i0' }] }],
    ['another output index', { ...BASE, items: [{ ...BASE.items[0], destination: { ...BASE.items[0].destination, vout: 1 } }] }],
    ['another output script', { ...BASE, items: [{ ...BASE.items[0], destination: { ...BASE.items[0].destination, script: OWN } }] }],
    ['the fee instead of the recipient', { ...BASE, items: [{ ...BASE.items[0], destination: { kind: 'fee', vout: null, script: null, address: null } }] }],
    ['an item more', { ...BASE, items: [...BASE.items, { kind: 'cat', text: 'Cat #7', id: 'Cat #7', link: null, destination: BASE.items[0].destination }] }],
    ['rare sats beyond the list', { ...BASE, moreRareSats: { items: [RARE_SAT], destinations: [BASE.items[0].destination] } }],
    ['unchecked content', { ...BASE, unchecked: { destinations: [BASE.items[0].destination], known: [] } }],
    ['unchecked content the scan named', { ...BASE, unchecked: { destinations: [BASE.items[0].destination], known: [{ kind: 'cat', id: 'Cat #7', name: 'Cat #7', link: null }] } }],
  ])('%s gives another token', (_name, input) => {
    expect(assetConsentRequest(input).token).not.toBe(token);
  });

  it('consentGiven matches exactly the token', () => {
    expect(consentGiven({ token }, [{ token }])).toBe(true);
    expect(consentGiven({ token }, [{ token: token.replace(/.$/, (c) => (c === '0' ? '1' : '0')) }])).toBe(false);
    expect(consentGiven({ token }, undefined)).toBe(false);
    expect(consentGiven({ token }, [])).toBe(false);
  });
});

describe('assetConsentRequest: every destination that is not yours names its full address', () => {
  // A real-length address: a shortened form would let two similar addresses pass for each other.
  const ADDR = 'bc1pmfr3p9j00pfxjh0zmgp99y8zftmd3s5pmedqhyptwy6lm87hf5sspknck9';
  const to = (kind: 'recipient' | 'buyer' | 'other') => ({ kind, vout: 0, script: RECIPIENT, address: ADDR });
  const kinds = ['recipient', 'buyer', 'other'] as const;

  it.each(kinds)('%s: an item, an item carrying the new inscription, a reinscription and an unchecked coin', (kind) => {
    const r = assetConsentRequest({
      ...BASE,
      items: [{ kind: 'cat', text: 'Cat #7', id: 'Cat #7', link: null, destination: to(kind) }, { kind: 'cat', text: 'Cat #8', id: 'Cat #8', link: null, destination: to(kind), carrying: 'inscription' }],
      reinscription: { items: [{ kind: 'inscription', id: 'cc…i0', name: 'Inscription cc…i0', link: null }], destination: to(kind) },
      unchecked: { destinations: [to(kind), { kind: 'fee', vout: null, script: null, address: null }], known: [] },
    });
    expect({ count: r.statements.length, withAddress: r.statements.filter((st) => st.includes(`(${ADDR})`)).length }).toEqual({ count: 4, withAddress: 4 });
  });

  it('an output without an address is named by its number, for the recipient and the buyer as for any other', () => {
    const r = assetConsentRequest({ ...BASE, items: kinds.map((kind) => ({ kind: 'cat', text: 'Cat #7', id: 'Cat #7', link: null, destination: { kind, vout: 3, script: RECIPIENT, address: null } })) });
    expect(r.statements).toEqual([
      nb('I know that Cat #7 goes to the recipient (output 3).'),
      nb('I know that Cat #7 goes to the buyer (output 3).'),
      nb('I know that Cat #7 goes to an output that is not yours (output 3).'),
    ]);
  });
});
