/**
 * The amount an inscribe sets aside for its second transaction, and the way
 * back of it when that one can never go through.
 *
 * The first transaction pays into an output only the one-time key of the
 * inscribe can spend. A wallet can replace that transaction by one with other
 * outputs or other coins, and a coin the second one needs beside it can be
 * spent elsewhere. Then the inscription is impossible, and the amount waits at
 * the same address until the key signs another transaction for it.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import { schnorr } from '@noble/curves/secp256k1';

import { scriptOnNetwork } from '../cat21-core/own-spends.js';
import { coinByCoin } from '../cat21-core/slots.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { getMinimumUtxoSize } from '../cat21-script/address-format.js';
import type { HistoryNodePorts } from '../history/check-history-entry.js';
import type { WalletHistoryStorage } from '../history/wallet-history-store.js';
import type { Network } from '../network.js';
import { REVEAL_INPUT_SEQUENCE } from './inscription-reveal.helper.js';
import { pairKeeper, type KeptFor, type KeptPair } from './keep-pair.js';
import { txidOf } from './wire-txid.js';

const LENIENT = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true } as const;

/** The output that holds the amount. */
export interface SetAsideCoin {
  readonly txid: string;
  readonly vout: number;
  readonly value: number;
}

/** The transaction that brings the amount of an inscribe back. */
export interface AmountReturn {
  readonly txid: string;
  readonly hex: string;
  /** What arrives. */
  readonly amountSats: number;
  readonly feeSats: number;
  /** Where it arrives. */
  readonly address: string;
  /** The coin it spends. */
  readonly coin: SetAsideCoin;
}

/**
 * Signs for the output of one inscribe. The key is in a private field and no
 * method returns it: only what it signs leaves this object.
 */
export class SetAside {
  readonly #key: Uint8Array;
  readonly #leafHash: Uint8Array;
  readonly #script: Uint8Array;

  private constructor(
    key: Uint8Array,
    leafHash: Uint8Array,
    /** The coins of the wallet the second transaction spends beside this output, `<txid>:<vout>`: parents and chosen sats. */
    readonly beside: readonly string[],
  ) {
    this.#key = key;
    this.#leafHash = leafHash;
    this.#script = btc.OutScript.encode({ type: 'tr', pubkey: btc.utils.taprootTweakPubkey(schnorr.getPublicKey(key), leafHash)[0] });
  }

  /** Null when the key is not the one the signed second transaction names for the output it spends: it could sign for nothing there. */
  static of(oneTimeKey: string, revealHex: string): SetAside | null {
    const reveal = btc.Transaction.fromRaw(hex.decode(revealHex), LENIENT);
    const key = hex.decode(oneTimeKey);
    const internalKey = hex.encode(schnorr.getPublicKey(key));
    for (let i = 0; i < reveal.inputsLength; i++) {
      // Of the inputs of a second transaction only this one is spent through a script; the wallet's own hold one signature.
      const [, leafScript, controlBlock] = reveal.getInput(i).finalScriptWitness ?? [];
      if (leafScript && controlBlock && hex.encode(controlBlock.subarray(1, 33)) === internalKey) {
        const coins = Array.from({ length: reveal.inputsLength }, (_, n) => {
          const { txid, index } = reveal.getInput(n);
          return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
        });
        return new SetAside(key, tapLeafHash(leafScript, controlBlock[0] & 0xfe), coins.filter((_, n) => n !== i));
      }
    }
    return null;
  }

  /** The one output of a transaction that pays to this inscribe. Null without one, and with several. */
  coinIn(txHex: string): SetAsideCoin | null {
    const tx = btc.Transaction.fromRaw(hex.decode(txHex), LENIENT);
    const script = hex.encode(this.#script);
    const coins = Array.from({ length: tx.outputsLength }, (_, vout) => ({ vout, ...tx.getOutput(vout) }))
      .flatMap((o) => (o.script && o.amount !== undefined && hex.encode(o.script) === script ? [{ txid: txidOf(txHex), vout: o.vout, value: Number(o.amount) }] : []));
    return coins.length === 1 ? coins[0] : null;
  }

  /**
   * Pays the coin to `address`, less the fee. Null when less than the dust
   * limit of that address would arrive.
   *
   * It spends the output with the key alone and shows nothing of the content:
   * through the script, the inscription would come into being on this coin. The
   * lock time is 0, so no cat is minted onto it either.
   */
  returnTo(address: string, coin: SetAsideCoin, feeRatePerVbyte: number, network: Network): AmountReturn | null {
    const script = scriptOnNetwork(address, network);
    if (script === null) throw new Error('the address an amount goes back to is one of its network');
    const signed = (amount: bigint): btc.Transaction => {
      const tx = new btc.Transaction({ allowUnknownOutputs: true });
      tx.addInput({
        txid: coin.txid, index: coin.vout, sequence: REVEAL_INPUT_SEQUENCE,
        witnessUtxo: { script: this.#script, amount: BigInt(coin.value) },
        tapInternalKey: schnorr.getPublicKey(this.#key), tapMerkleRoot: this.#leafHash,
      });
      tx.addOutput({ script: hex.decode(script), amount });
      tx.signIdx(this.#key, 0);
      tx.finalize();
      return tx;
    };
    // A key signature has a fixed length, so the size does not depend on the amount.
    const feeSats = feeSatsAtRate(signed(BigInt(coin.value)).vsize, feeRatePerVbyte);
    const amountSats = coin.value - feeSats;
    if (amountSats < getMinimumUtxoSize(address)) return null;
    const tx = signed(BigInt(amountSats));
    return { txid: tx.id, hex: tx.hex, amountSats, feeSats, address, coin };
  }
}

/** The two transactions by their ids, and the coins the first one spends. A page that stored them holds no more than that. */
export interface InscribedPair {
  readonly commit: { readonly txid: string };
  readonly reveal: { readonly txid: string };
  readonly commitInputs: readonly string[];
}

/** What the page's list gets for the time after the pair went out. The key is in none of it that a page can read. */
interface ForTheList {
  onSetAside?(setAside: SetAside): void;
  onKeeper?(keep: (pair: KeptPair) => Promise<void>): void;
  transport: { history: { storage: WalletHistoryStorage } };
}

/** Hands the page what signs for the amount, and what stores the pair when the browser could not before it went out. */
export function tellSetAside(args: ForTheList, whose: KeptFor, revealHex: string): void {
  args.onKeeper?.(pairKeeper(args.transport.history.storage, whose));
  const setAside = args.onSetAside && SetAside.of(whose.oneTimeKey, revealHex);
  if (setAside) args.onSetAside?.(setAside);
}

/**
 * The amount of an inscribe whose second transaction can never go through, as
 * long as it is unspent. Null in every other case. Rejects when the node has no
 * readable answer: then nobody may say that the inscription is impossible.
 *
 * Impossible means that a block holds another transaction that spends a coin
 * the pair needs. While that one waits for its block it can be replaced itself.
 */
export async function amountLeftBy(
  setAside: SetAside,
  { commit, reveal, commitInputs }: InscribedPair,
  node: Pick<HistoryNodePorts, 'spenderOf' | 'txHex'>,
): Promise<SetAsideCoin | null> {
  const inBlockAndNot = async (coin: string, own: string): Promise<string | null> => {
    const spender = await node.spenderOf(coin);
    return spender.by !== null && spender.by !== own && spender.height !== null ? spender.by : null;
  };
  const coinOf = async (txid: string): Promise<SetAsideCoin | null> => {
    const txHex = await node.txHex(txid);
    if (txidOf(txHex) !== txid) throw new Error(`the node answered ${txid} with another transaction`);
    const coin = setAside.coinIn(txHex);
    return coin !== null && (await node.spenderOf(`${coin.txid}:${coin.vout}`)).by === null ? coin : null;
  };

  const instead = (await coinByCoin(commitInputs, (coin) => inBlockAndNot(coin, commit.txid))).filter((by) => by !== null);
  for (const by of new Set(instead)) {
    const coin = await coinOf(by);
    if (coin !== null) return coin;
  }
  if (instead.length > 0) return null;

  const spentElsewhere = await coinByCoin(setAside.beside, (coin) => inBlockAndNot(coin, reveal.txid));
  if (spentElsewhere.every((by) => by === null)) return null;
  const isCommitInBlock = (await coinByCoin(commitInputs, (coin) => node.spenderOf(coin))).some((s) => s.by === commit.txid && s.height !== null);
  return isCommitInBlock ? coinOf(commit.txid) : null;
}
