/**
 * @test-kind chain
 * Real:   the inscribe builder, RevealRemaker, SetAside, bitcoind, esplora, cat21-ord, stock ord
 * Faked:  the wallet: signs with a throwaway key and replaces the first transaction with one that pays too little
 * Proves: the amount comes back to the address that paid, bitcoind takes the transaction, and the coin that arrives
 *         carries no inscription and no cat; spent through the script instead, the same amount would carry both
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import { signRevealInput } from '../../src/inscribe/inscription-reveal.helper';
import { RevealRemaker } from '../../src/inscribe/reveal-remaker';
import { SetAside } from '../../src/inscribe/set-aside';
import { Network, toScureNetwork } from '../../src/network';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  fundCommonSats, getCat21OrdOutputCats, getStockOrdOutputInscriptions, mineIndexed, postTx, waitForOrdReady, waitForOrdStockReady, waitForRelay, waitForUtxoAt,
} from './regtest-helpers';

const PARSE = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };
const SET_ASIDE = 9_000;

/** An inscription with 10,000 sats, and the replacement of its first transaction in a block: it sets aside only `SET_ASIDE`. */
async function replacedByLess() {
  const key = secp256k1.utils.randomPrivateKey();
  const paymentPublicKey = secp256k1.getPublicKey(key, true);
  const payment = btc.p2wpkh(paymentPublicKey, toScureNetwork(Network.Regtest));
  const { address: paymentAddress, script } = payment;
  if (paymentAddress === undefined) throw new Error('no address for the generated key');
  await fundCommonSats(paymentAddress, 0.001);
  const paymentOutput = await waitForUtxoAt(paymentAddress, 100_000);
  const built = createInscribeTransactions({
    walletType: KnownOrdinalWalletType.xpub, paymentOutput, paymentPublicKey, paymentAddress, recipientAddress: paymentAddress, network: Network.Regtest,
    body: new TextEncoder().encode(`comes back to ${paymentAddress}`), contentType: 'text/plain', feeRatePerVbyte: 2, postageSats: 10_000,
  });
  const whose = { inscriptionCount: 1, recipients: [paymentAddress], payer: paymentAddress, ordinalsAddress: paymentAddress, walletType: KnownOrdinalWalletType.xpub, oneTimeKey: hex.encode(built.ephemeral.privKey) };
  const remaker = new RevealRemaker(built, whose, memoryWalletHistory().storage);
  const setAside = SetAside.of(whose.oneTimeKey, built.revealHex);
  if (setAside === null) throw new Error('the key of the builder fits its own second transaction');

  const there = btc.Transaction.fromPSBT(built.commitPsbt, PARSE).getOutput(0).script;
  if (!there) throw new Error('the first output has a script');
  const tx = new btc.Transaction({ allowUnknownOutputs: true });
  tx.addInput({ txid: paymentOutput.txid, index: paymentOutput.vout, witnessUtxo: { script, amount: BigInt(paymentOutput.value) } });
  tx.addOutput({ script: there, amount: BigInt(SET_ASIDE) });
  tx.addOutput({ script, amount: BigInt(paymentOutput.value - SET_ASIDE - 2_000) });
  tx.sign(key);
  tx.finalize();
  await send(tx.hex);
  return { built, remaker, setAside, replacement: tx, there, script, paymentAddress };
}

async function send(signedHex: string): Promise<void> {
  await postTx(signedHex);
  waitForRelay();
  await mineIndexed();
}

/** What the two indexes see on the first output of a transaction. */
const onCoinOf = async (txid: string) => ({ inscriptions: await getStockOrdOutputInscriptions(`${txid}:0`), cats: await getCat21OrdOutputCats(`${txid}:0`) });

describe('an amount that is too small for the second transaction of an inscribe', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('comes back to the paying address as an ordinary coin', async () => {
    const { remaker, setAside, replacement, paymentAddress } = await replacedByLess();
    expect(remaker.remakeFor(replacement.hex)).toBeNull();
    const coin = setAside.coinIn(replacement.hex);
    expect(coin).toEqual({ txid: replacement.id, vout: 0, value: SET_ASIDE });
    const back = coin && setAside.returnTo(paymentAddress, coin, 2, Network.Regtest);
    if (back === null) throw new Error('nothing was made');
    await send(back.hex);
    expect(back.amountSats + back.feeSats).toBe(SET_ASIDE);
    expect(await waitForUtxoAt(paymentAddress, back.amountSats)).toMatchObject({ txid: back.txid, vout: 0, status: { confirmed: true } });
    expect(await onCoinOf(back.txid)).toEqual({ inscriptions: [], cats: [] });
  });

  it('would bring the inscription and a cat along through the script', async () => {
    const { built, replacement, there, script } = await replacedByLess();
    const reveal = btc.Transaction.fromRaw(hex.decode(built.revealHex), PARSE);
    const [, leafScript, controlBlock] = reveal.getInput(0).finalScriptWitness ?? [];
    const tx = new btc.Transaction({ ...PARSE, lockTime: reveal.lockTime });
    tx.addInput({ txid: replacement.id, index: 0, sequence: 0xffffffff });
    tx.addOutput({ script, amount: BigInt(SET_ASIDE - 1_000) });
    signRevealInput(tx, { script: there, amount: BigInt(SET_ASIDE) }, { leafScript, controlBlock }, built.ephemeral.privKey);
    await send(tx.hex);
    const { inscriptions, cats } = await onCoinOf(tx.id);
    expect([inscriptions, cats.length]).toEqual([[`${tx.id}i0`], 1]);
  });
});
