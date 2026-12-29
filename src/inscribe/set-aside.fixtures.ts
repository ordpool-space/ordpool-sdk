/** One inscribe of 10,000 sats with its key, and the transactions a wallet can put in place of its first one. */
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { createInscribeTransactions } from './inscription.service.helper.js';
import { txidOf } from './wire-txid.js';

export const PARSE = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };
export const KEY = new Uint8Array(32).fill(0xab);
export const paymentPublicKey = secp256k1.getPublicKey(KEY, true);
export const payment: ReturnType<typeof btc.p2wpkh> = btc.p2wpkh(paymentPublicKey, btc.NETWORK);
export const recipient: ReturnType<typeof btc.p2tr> = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, btc.NETWORK);
/** The wallet's own ordinals address, another one than the recipient. */
export const ordinals: ReturnType<typeof btc.p2tr> = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xce)), undefined, btc.NETWORK);
export const [paymentAddress, recipientAddress, ordinalsAddress] = [payment.address, recipient.address, ordinals.address].map((a) => { if (!a) throw new Error('no address'); return a; });
export const COIN = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
export const OTHER = { txid: 'd'.repeat(64), vout: 1, value: 50_000 };
export const PARENT = { txid: 'e'.repeat(64), vout: 0 };
export const at = ({ txid, vout }: { txid: string; vout: number }) => `${txid}:${vout}`;

export type Out = { script: Uint8Array; amount: bigint };
export function pay(coins: { txid: string; vout: number; value: number }[], outputs: Out[]): string {
  const tx = new btc.Transaction();
  for (const c of coins) tx.addInput({ txid: c.txid, index: c.vout, witnessUtxo: { script: payment.script, amount: BigInt(c.value) } });
  for (const o of outputs) tx.addOutput(o);
  tx.sign(KEY);
  tx.finalize();
  return tx.hex;
}

export const built = createInscribeTransactions({
  walletType: KnownOrdinalWalletType.xpub, paymentOutput: COIN, paymentPublicKey, paymentAddress, recipientAddress, feeRatePerVbyte: 5, network: Network.Mainnet,
  body: new TextEncoder().encode('hello'), contentType: 'text/plain', postageSats: 10_000,
});
export const outputsOf = (tx: btc.Transaction) => Array.from({ length: tx.outputsLength }, (_, i) => {
  const { script, amount } = tx.getOutput(i);
  if (!script || amount === undefined) throw new Error('an output without a script or an amount');
  return { script, amount };
});
export const [amount, change] = outputsOf(btc.Transaction.fromPSBT(built.commitPsbt, PARSE));
export const commitHex = (() => {
  const tx = btc.Transaction.fromPSBT(built.commitPsbt, PARSE);
  tx.sign(KEY);
  tx.finalize();
  return tx.hex;
})();
export const commit = { txid: built.commitTxid, hex: commitHex };
export const reveal = { txid: built.revealTxid, hex: built.revealHex };
export const pair = { commit, reveal, commitInputs: [at(COIN)] };
export const oneTimeKey = hex.encode(built.ephemeral.privKey);
/** The same second transaction with a coin of the wallet in front, as for a parent. */
export const withParent = (() => {
  const signed = btc.Transaction.fromRaw(hex.decode(built.revealHex), PARSE);
  const tx = new btc.Transaction({ ...PARSE, version: 2, lockTime: 21 });
  const { txid, index, finalScriptWitness } = signed.getInput(0);
  tx.addInput({ txid: PARENT.txid, index: PARENT.vout });
  tx.addInput({ txid, index });
  for (const o of outputsOf(signed)) tx.addOutput(o);
  tx.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(1)] }, true);
  tx.updateInput(1, { finalScriptWitness }, true);
  return { ...pair, reveal: { txid: tx.id, hex: tx.hex } };
})();
/** The same inscribe with a sat inside the coin chosen: the sats before it go into an output of their own, in front. */
export const BEFORE_THE_SAT: Out = { script: payment.script, amount: 1_000n };
export const withChosenSat = (() => {
  const first = pay([COIN], [BEFORE_THE_SAT, amount, { ...change, amount: change.amount - 2_000n }]);
  const signed = btc.Transaction.fromRaw(hex.decode(built.revealHex), PARSE);
  const tx = new btc.Transaction({ ...PARSE, version: 2, lockTime: 21 });
  tx.addInput({ txid: txidOf(first), index: 1 });
  for (const o of outputsOf(signed)) tx.addOutput(o);
  tx.updateInput(0, { finalScriptWitness: signed.getInput(0).finalScriptWitness }, true);
  return { ...pair, commit: { txid: txidOf(first), hex: first }, reveal: { txid: tx.id, hex: tx.hex } };
})();
