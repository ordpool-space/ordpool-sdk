/**
 * @test-kind unit
 * Real:   OneSend, OpenSends, transactions and PSBTs built and signed here
 * Faked:  nothing; the node is never asked
 * Proves: what is known of a transaction before and after it is signed, and which failures become an entry
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { CoinSpentByPageError } from '../cat21-broadcast/send-unless-out.js';
import { sendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { OneSend, hasFixedTxid, sentTx, txidBeforeSigning } from './one-send.js';

const KEY = new Uint8Array(32).fill(7);
const PUBLIC_KEY = secp256k1.getPublicKey(KEY, true);
const PARENT = 'ab'.repeat(32);

/** One coin of each kind a payment address can have. */
const COINS = {
  'native segwit': { ...btc.p2wpkh(PUBLIC_KEY), known: {} },
  taproot: { ...btc.p2tr(schnorr.getPublicKey(KEY)), known: { tapInternalKey: schnorr.getPublicKey(KEY) } },
  'nested segwit': { ...btc.p2sh(btc.p2wpkh(PUBLIC_KEY)), known: { redeemScript: btc.p2wpkh(PUBLIC_KEY).script } },
  legacy: { ...btc.p2pkh(PUBLIC_KEY), known: {} },
} as const;
type Kind = keyof typeof COINS;

function unsigned(...kinds: Kind[]): btc.Transaction {
  const tx = new btc.Transaction({ allowLegacyWitnessUtxo: true });
  kinds.forEach((kind, index) => {
    const { script, known } = COINS[kind];
    if (kind === 'legacy') {
      const parent = new btc.Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true });
      parent.addInput({ txid: PARENT, index: 0 });
      parent.addOutput({ script, amount: 10_000n });
      parent.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
      tx.addInput({ txid: parent.id, index: 0, nonWitnessUtxo: hex.decode(parent.hex) });
    } else {
      tx.addInput({ txid: PARENT, index, witnessUtxo: { script, amount: 10_000n }, ...known });
    }
  });
  tx.addOutput({ script: COINS['native segwit'].script, amount: 5_000n });
  return tx;
}
const signedHex = (...kinds: Kind[]): string => {
  const tx = unsigned(...kinds);
  tx.sign(KEY);
  tx.finalize();
  return tx.hex;
};

describe('the id of a transaction', () => {
  it.each<[string, Kind[], boolean, boolean]>([
    ['native segwit', ['native segwit'], true, true],
    ['taproot', ['taproot', 'native segwit'], true, true],
    // Its script is part of the id and comes with the signature; it is the same whatever the signature is.
    ['nested segwit', ['nested segwit'], false, true],
    ['legacy', ['legacy'], false, false],
    ['one legacy coin among others', ['native segwit', 'legacy'], false, false],
  ])('%s', (_, kinds, before, after) => {
    const hexOf = signedHex(...kinds);
    expect(txidBeforeSigning(unsigned(...kinds).toPSBT())).toBe(before ? txidOf(hexOf) : null);
    expect(hasFixedTxid(hexOf)).toBe(after);
    expect(sentTx(hexOf)).toMatchObject({ txid: txidOf(hexOf), isTxidFixed: after, coins: { length: kinds.length } });
  });

  it('what cannot be read says nothing', () => {
    const nothing = { txid: null, isTxidFixed: false, coins: [] };
    expect([sentTx('zz'), sentTx(null)]).toEqual([nothing, nothing]);
  });
});

describe('a failed send', () => {
  const DOWN = sendFailure('Failed to fetch');
  const REFUSED = sendFailure('min relay fee not met, 10 < 12');
  const started = () => {
    const open = openSendsWithoutNode();
    const send = new OneSend(open, { action: 'mint', network: Network.Mainnet });
    send.begin();
    return { open, send };
  };

  it('before anything was signed or handed out is no entry', () => {
    const { open, send } = started();
    send.failed(new Error('x'), DOWN, 'payer', null);
    expect(open.list).toEqual([]);
  });

  it('without an answer is one', () => {
    const { open, send } = started();
    const sent = signedHex('native segwit');
    send.sending(sent);
    send.failed(new Error('x'), DOWN, 'payer', null);
    expect(open.list).toEqual([expect.objectContaining({ action: 'mint', state: 'unclear', sentence: DOWN.userMessage, failureCode: 'network-unreachable', sendingAddress: 'payer', txid: txidOf(sent), coins: [`${PARENT}:0`] })]);
  });

  it('refused by the node is none, unless a wallet outside the browser has the transaction too', () => {
    const inBrowser = started();
    inBrowser.send.sending(signedHex('native segwit'));
    inBrowser.send.failed(new Error('x'), REFUSED, 'payer', null);
    expect(inBrowser.open.list).toEqual([]);

    const outside = started();
    outside.send.sending(signedHex('native segwit'));
    outside.send.failed(new Error('x'), REFUSED, 'payer', hex.encode(unsigned('native segwit').toPSBT()));
    expect(outside.open.list).toEqual([expect.objectContaining({ state: 'unclear', failureCode: 'fee-below-relay-minimum' })]);
  });

  it('a coin this page sent already is none', () => {
    const { open, send } = started();
    send.sending(signedHex('native segwit'));
    send.failed(new CoinSpentByPageError('mint', `${PARENT}:0`), DOWN, 'payer', null);
    expect(open.list).toEqual([]);
  });

  it.each<[Kind, boolean]>([['native segwit', true], ['nested segwit', false], ['legacy', false]])('handed out unsigned, %s: its coins, and its id only when no signature can change it', (kind, known) => {
    const { open, send } = started();
    const psbt = unsigned(kind).toPSBT();
    send.failed(new Error('x'), DOWN, 'payer', hex.encode(psbt));
    expect(open.list).toEqual([expect.objectContaining({ txid: known ? txidOf(signedHex(kind)) : null, coins: [expect.stringMatching(/^[0-9a-f]{64}:0$/)] })]);
  });

  it('handed out and not readable is an entry all the same', () => {
    const { open, send } = started();
    send.failed(new Error('x'), DOWN, 'payer', 'zz');
    expect(open.list).toEqual([expect.objectContaining({ state: 'unclear', txid: null, coins: [] })]);
  });
});

describe('a success', () => {
  it('is listed once its flow leaves it, and a new click starts without it', () => {
    const open = openSendsWithoutNode();
    const send = new OneSend(open, { action: 'transfer', network: Network.Mainnet });
    send.begin();
    send.sending(signedHex('native segwit'));
    send.succeeded(txidOf(signedHex('native segwit')), 'payer', { isShown: false });
    expect(open.list).toEqual([]);
    send.leave();
    expect(open.list.map((e) => e.state)).toEqual(['sent']);
    open.close(open.list[0].id);
    send.leave();
    expect(open.list).toEqual([]);
  });
});
