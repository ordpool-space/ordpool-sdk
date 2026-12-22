/**
 * A small chain for the fee bump specs: real keys, real signed transactions,
 * and the read ports answering from them. What a coin carries is given.
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { CoinContent } from '../cat21-core/asset-destinations.js';
import { Network, toScureNetwork } from '../network.js';
import type { FeeBumpParams, FeeBumpReadPorts, OwnAddress } from '../fee-bump/fee-bump.core.js';

const net = toScureNetwork(Network.Regtest);
const ecdsaKey = (key: Uint8Array) => secp256k1.getPublicKey(key, true);
const keyOf = (byte: string) => hex.decode(byte.repeat(32));
const wpkh = (key: Uint8Array) => btc.p2wpkh(ecdsaKey(key), net);
const tr = (key: Uint8Array) => btc.p2tr(btc.utils.pubSchnorr(key), undefined, net);

const PAY_KEY = keyOf('01');
const ORD_KEY = keyOf('02');
const address = (payment: { address?: string }): string => {
  if (!payment.address) throw new Error('no address');
  return payment.address;
};

export const PAY: OwnAddress = { address: address(wpkh(PAY_KEY)), publicKey: ecdsaKey(PAY_KEY) };
export const ORD: OwnAddress = { address: address(tr(ORD_KEY)), publicKey: btc.utils.pubSchnorr(ORD_KEY) };
export const FOREIGN = {
  wpkh: address(wpkh(keyOf('03'))),
  tr: address(tr(keyOf('04'))),
  sh: address(btc.p2sh(wpkh(keyOf('05')), net)),
  wsh: address(btc.p2wsh(btc.p2pk(ecdsaKey(keyOf('06'))), net)),
  pkh: address(btc.p2pkh(ecdsaKey(keyOf('07')), net)),
};
export const scriptOf = (to: string): string => hex.encode(btc.OutScript.encode(btc.Address(net).decode(to)));

export const NOTHING: CoinContent = { known: true, onSats: [], runes: [], moreRareSats: false };

export interface Coin { txid: string; vout: number; value: number; owner: 'pay' | 'ord' | 'foreign' }

const scriptFor = { pay: wpkh(PAY_KEY).script, ord: tr(ORD_KEY).script, foreign: wpkh(keyOf('08')).script };

export class World {
  readonly raw = new Map<string, string>();
  readonly confirmed = new Set<string>();
  readonly contents = new Map<string, CoinContent>();
  readonly spenders = new Map<string, string>();
  /** Esplora's JSON of unconfirmed transactions. */
  readonly json = new Map<string, Record<string, unknown>>();
  readonly wallet: Coin[] = [];
  readonly sent: string[] = [];
  private nonce = 0;

  /** A coin on the chain with `content`. */
  coin(value: number, owner: Coin['owner'] = 'pay', content: CoinContent = NOTHING, confirmed = true): Coin {
    const input = { txid: hex.decode((++this.nonce).toString(16).padStart(64, '0')), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xffffffff };
    const raw = btc.RawTx.encode({ version: 2, segwitFlag: true, inputs: [input], outputs: [{ amount: BigInt(value), script: scriptFor[owner] }], witnesses: [[new Uint8Array(64)]], lockTime: 0 });
    const txid = btc.Transaction.fromRaw(raw).id;
    this.raw.set(txid, hex.encode(raw));
    if (confirmed) this.confirmed.add(txid);
    this.contents.set(`${txid}:0`, content);
    return { txid, vout: 0, value, owner };
  }

  /** A free coin of the payment address. */
  free(value: number, content: CoinContent = NOTHING, confirmed = true): Coin {
    const coin = this.coin(value, 'pay', content, confirmed);
    this.wallet.push(coin);
    return coin;
  }

  /** Signs and "broadcasts" a transaction that spends `coins`. Outputs: an address or a script in hex. */
  send(coins: Coin[], outputs: Array<[to: string, value: number]>, lockTime = 0): string {
    const tx = new btc.Transaction({ lockTime, allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
    for (const c of coins) {
      tx.addInput({
        txid: c.txid, index: c.vout, sequence: 0xfffffffd, witnessUtxo: { script: scriptFor[c.owner], amount: BigInt(c.value) },
        ...(c.owner === 'ord' ? { tapInternalKey: ORD.publicKey } : {}),
      });
    }
    for (const [to, value] of outputs) tx.addOutput({ script: hex.decode(/^6a/.test(to) ? to : scriptOf(to)), amount: BigInt(value) });
    coins.forEach((c, i) => { tx.signIdx({ pay: PAY_KEY, ord: ORD_KEY, foreign: keyOf('08') }[c.owner], i); });
    tx.finalize();
    return this.add(tx, coins);
  }

  /** A later transaction as Esplora tells it. */
  descendant(parent: string, vouts: number[], over: Record<string, unknown> = {}, scripts: string[] = [scriptOf(FOREIGN.wpkh)]): string {
    const txid = `d${(++this.nonce).toString(16).padStart(63, '0')}`;
    for (const vout of vouts) this.spenders.set(`${parent}:${vout}`, txid);
    this.json.set(txid, { txid, fee: 100, locktime: 0, vin: vouts.map((vout) => ({ txid: parent, vout, witness: ['00', '02'] })), vout: scripts.map((scriptpubkey) => ({ scriptpubkey, value: 1 })), ...over });
    return txid;
  }

  private add(tx: btc.Transaction, coins: Coin[]): string {
    this.raw.set(tx.id, hex.encode(tx.extract()));
    for (const c of coins) this.spenders.set(`${c.txid}:${c.vout}`, tx.id);
    return tx.id;
  }

  private outputsOf(txid: string): number {
    const raw = this.raw.get(txid);
    return raw ? btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true, disableScriptCheck: true }).outputsLength : ((this.json.get(txid)?.vout ?? []) as unknown[]).length;
  }

  ports(): FeeBumpReadPorts & { sign: { sign(psbt: Uint8Array): Promise<{ hex: string; weight: number }> }; broadcast: { broadcast(h: string): Promise<{ txid: string; channel: 'mempool' }> } } {
    const need = <T>(value: T | undefined, what: string): T => { if (value === undefined) throw new Error(`404 ${what}`); return value; };
    return {
      transactions: { rawTransactionHex: async (txid) => need(this.raw.get(txid), txid) },
      confirmation: { isConfirmed: async (txid) => { need(this.raw.get(txid), txid); return this.confirmed.has(txid); } },
      content: {
        read: async (outpoint, spender) => ((this.spenders.get(outpoint) ?? null) === spender
          ? need(this.contents.get(outpoint), outpoint)
          : { known: false, detail: `${outpoint} is not spent by ${spender}` }),
      },
      descendants: {
        outspends: async (txids) => txids.map((txid) => Array.from({ length: this.outputsOf(txid) }, (_, vout) => {
          const spender = this.spenders.get(`${txid}:${vout}`);
          return spender ? { spent: true, txid: spender, vin: 0, status: { confirmed: false } } : { spent: false };
        })),
        tx: async (txid) => need(this.json.get(txid), txid),
      },
      utxos: { spendableUtxos: async () => this.wallet },
      sign: {
        sign: async (psbt) => {
          const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownOutputs: true });
          for (let i = 0; i < tx.inputsLength; i++) tx.signIdx(tx.getInput(i).tapInternalKey ? ORD_KEY : PAY_KEY, i);
          tx.finalize();
          return { hex: tx.hex, weight: tx.weight };
        },
      },
      broadcast: { broadcast: async (h) => { this.sent.push(h); return { txid: btc.Transaction.fromRaw(hex.decode(h), { allowUnknownOutputs: true }).id, channel: 'mempool' }; } },
    };
  }
}

export const paramsOf = (txid: string, over: Partial<FeeBumpParams> = {}): FeeBumpParams => ({
  txid, origin: 'wallet-dialog', feeRatePerVbyte: 20, ownAddresses: [PAY, ORD], paymentAddress: PAY.address, network: Network.Regtest, ...over,
});
