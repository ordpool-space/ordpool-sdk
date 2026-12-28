/**
 * @test-kind unit
 * Real:   SetAside, amountLeftBy, the inscribe builder, keys and signatures
 * Faked:  the node, answering per coin and transaction
 * Proves: when the amount of an inscribe counts as left over, and that its key brings it back as an ordinary coin
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { CoinSpender } from '../history/check-history-entry.js';
import { Network } from '../network.js';
import { SetAside, amountLeftBy } from './set-aside.js';
import { COIN, OTHER, PARENT, PARSE, amount, at, built, change, commit, commitHex, oneTimeKey, outputsOf, pair, pay, payment, paymentAddress, recipient, recipientAddress, withParent } from './set-aside.fixtures.js';
import { txidOf } from './wire-txid.js';

const setAside = SetAside.of(oneTimeKey, built.revealHex);
if (setAside === null) throw new Error('the key of the builder fits its own second transaction');

function node(spenders: Record<string, CoinSpender>, hexes: string[] = []) {
  return {
    spenderOf: async (coin: string): Promise<CoinSpender> => spenders[coin] ?? { by: null },
    txHex: async (txid: string) => { const found = hexes.find((h) => txidOf(h) === txid); if (!found) throw new Error(`unknown ${txid}`); return found; },
  };
}
const spentBy = (txHex: string, height: number | null = 9): CoinSpender => ({ by: txidOf(txHex), height });
const FOREIGN: CoinSpender = { by: 'f'.repeat(64), height: 9 };

describe('whether the key can sign for the output', () => {
  it('another key, or another second transaction: there is nothing to sign for', () => {
    expect(SetAside.of('1f'.repeat(32), built.revealHex)).toBeNull();
    expect(SetAside.of(oneTimeKey, commitHex)).toBeNull();
  });

  it('the output is found by its address, also in front of or behind others and with another amount', () => {
    expect(setAside.coinIn(commitHex)).toEqual({ txid: built.commitTxid, vout: 0, value: Number(amount.amount) });
    const swapped = pay([OTHER, COIN], [change, { ...amount, amount: 700n }]);
    expect(setAside.coinIn(swapped)).toEqual({ txid: txidOf(swapped), vout: 1, value: 700 });
    expect(setAside.coinIn(pay([COIN], [change]))).toBeNull();
    expect(setAside.coinIn(pay([COIN], [amount, { ...amount, amount: 700n }]))).toBeNull();
  });
});

describe('the way back', () => {
  const small = pay([COIN], [{ ...amount, amount: 9_000n }, change]);
  const coin = setAside.coinIn(small);
  if (coin === null) throw new Error('the output is there');

  it.each([['the paying address', paymentAddress, payment.script], ['a taproot address', recipientAddress, recipient.script]])('to %s: one input, one output, signed by the key alone, without the content', (_, address, script) => {
    const back = setAside.returnTo(address, coin, 3, Network.Mainnet);
    if (back === null) throw new Error('nothing was made');
    const tx = btc.Transaction.fromRaw(hex.decode(back.hex), PARSE);
    expect([tx.inputsLength, hex.encode(tx.getInput(0).txid ?? new Uint8Array()), tx.getInput(0).index]).toEqual([1, coin.txid, 0]);
    expect(outputsOf(tx)).toEqual([{ script, amount: BigInt(back.amountSats) }]);
    expect(back).toMatchObject({ txid: tx.id, feeSats: tx.vsize * 3, amountSats: 9_000 - tx.vsize * 3, address, coin });
    // Lock time 21 would mint a cat onto the coin that comes back.
    expect(tx.lockTime).toBe(0);
    // One signature and no script: with the script, the inscription would be made here.
    const witness = tx.getInput(0).finalScriptWitness ?? [];
    expect(witness).toHaveLength(1);
    expect(schnorr.verify(witness[0], tx.preimageWitnessV1(0, [amount.script], btc.SigHash.DEFAULT, [9_000n]), amount.script.subarray(2))).toBe(true);
  });

  it('at a fractional fee rate, rounded up', () => {
    const back = setAside.returnTo(paymentAddress, coin, 0.15, Network.Mainnet);
    expect(back?.feeSats).toBe(Math.ceil(btc.Transaction.fromRaw(hex.decode(back?.hex ?? ''), PARSE).vsize * 0.15));
  });

  it.each([['the paying address', paymentAddress, 294], ['a taproot address', recipientAddress, 330]])('to %s only while what arrives is not dust there', (_, address, dust) => {
    const fee = setAside.returnTo(address, coin, 1, Network.Mainnet)?.feeSats ?? 0;
    const of = (value: number) => setAside.returnTo(address, { ...coin, value }, 1, Network.Mainnet)?.amountSats ?? null;
    expect([of(dust + fee), of(dust - 1 + fee)]).toEqual([dust, null]);
  });
});

describe('when the amount is left over', () => {
  const instead = pay([COIN], [{ ...amount, amount: 700n }, change]);
  const inInstead = { txid: txidOf(instead), vout: 0, value: 700 };
  const inCommit = { txid: commit.txid, vout: 0, value: Number(amount.amount) };

  it.each<[string, typeof pair, ReturnType<typeof node>, typeof inCommit | null]>([
    ['the first transaction was replaced in a block, and the new one pays here', pair, node({ [at(COIN)]: spentBy(instead) }, [instead]), inInstead],
    ['replaced by one that waits for its block', pair, node({ [at(COIN)]: spentBy(instead, null) }, [instead]), null],
    ['replaced by one that pays nothing here', pair, node({ [at(COIN)]: spentBy(pay([COIN], [change])) }, [pay([COIN], [change])]), null],
    ['replaced, and the amount is spent already', pair, node({ [at(COIN)]: spentBy(instead), [at(inInstead)]: { by: 'a'.repeat(64), height: null } }, [instead]), null],
    ['nothing is spent', pair, node({}), null],
    ['the first one is in a block, and the second needs nothing else', pair, node({ [at(COIN)]: spentBy(commitHex) }, [commitHex]), null],
    ['the first one is in a block, and the parent was spent elsewhere in a block', withParent, node({ [at(COIN)]: spentBy(commitHex), [at(PARENT)]: FOREIGN }, [commitHex]), inCommit],
    ['the same while the parent is still there', withParent, node({ [at(COIN)]: spentBy(commitHex) }, [commitHex]), null],
    ['the same while what spends the parent waits for its block', withParent, node({ [at(COIN)]: spentBy(commitHex), [at(PARENT)]: { ...FOREIGN, height: null } }, [commitHex]), null],
    ['the same after the second one itself spent the parent', withParent, node({ [at(COIN)]: spentBy(commitHex), [at(PARENT)]: { by: withParent.reveal.txid, height: 9 } }, [commitHex]), null],
    ['the parent is gone, and the first one waits for its block', withParent, node({ [at(COIN)]: spentBy(commitHex, null), [at(PARENT)]: FOREIGN }, [commitHex]), null],
  ])('%s', async (_, inscribed, asked, left) => {
    const signer = SetAside.of(oneTimeKey, inscribed.reveal.hex);
    if (signer === null) throw new Error('the key fits');
    expect(await amountLeftBy(signer, inscribed, asked)).toEqual(left);
  });

  it('without a readable answer it rejects, and a hex that is another transaction is none', async () => {
    const down = { ...node({}), spenderOf: async () => { throw new Error('down'); } };
    await expect(amountLeftBy(setAside, pair, down)).rejects.toThrow('down');
    const lies = { ...node({ [at(COIN)]: spentBy(instead) }), txHex: async () => commitHex };
    await expect(amountLeftBy(setAside, pair, lies)).rejects.toThrow('with another transaction');
  });
});
