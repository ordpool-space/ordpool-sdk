import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { addressOfScript, scriptHexOf } from '../cat21-core/asset-consent-psbt.js';
import { assetDestinations, type AssetDestinations, type AssetLanding, type CoinContent, type DestinationInput } from '../cat21-core/asset-destinations.js';
import type { NamedAsset } from '../cat21-core/asset-names.js';
import { broadcastSigned, spendOfSignedTx } from '../cat21-core/broadcast-spend.js';
import type { BroadcastOutcome, BroadcastPort, SignPort, UtxosPort } from '../cat21-core/ports.js';
import { isReadPrevout, readPrevouts, readTransaction, type RawTransactionPort, type ReadPrevout } from '../cat21-core/read-prevouts.js';
import { readRunestone } from '../cat21-core/rune-allocation.js';
import { computePsbtVsize, vsizeWithMaxSignatures } from '../cat21-fee/compute-psbt-vsize.helper.js';
import { feeRateInputError } from '../cat21-fee/fee-rate-input.js';
import { feeSatsAtRate } from '../cat21-fee/fee-sats.js';
import { checkReplacementFee } from '../cat21-fee/replacement-fee.js';
import { CAT21_WALLET_INPUT_SEQUENCE } from '../cat21-protocol/cat21-sequence.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import { addCat21Input, prepareCat21Input } from '../cat21-script/prepare-cat21-input.js';
import { toScureNetwork, type Network } from '../network.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { FeeBumpChangedError, FeeBumpRefusedError, type FeeBumpRefusal } from './fee-bump-refusal.js';
import { readDescendants, type Descendant, type DescendantsPort, type ReplacedTransaction } from './replacement-descendants.js';

/**
 * Raising the fee of a waiting transaction by replacing it (RBF).
 *
 * The replacement spends the same coins in the same order and pays the same
 * outputs the same values, so every asset stays on the same output, at the
 * same sat, at the same address. The higher fee comes from one of two places:
 *   1. the wallet's change gets smaller, when it carries no asset at all;
 *   2. a confirmed coin without assets joins as the last input, and its
 *      change as the last output. The sats the first transaction paid as fee
 *      then begin that change, so an asset on them comes home when the change
 *      is large enough to hold it.
 * Where every asset lands is computed for the original and for the finished
 * replacement (`assetDestinations`) and compared. Whatever cannot be read, or
 * would move, refuses.
 */

/**
 * Who built the transaction. A website can hold a second transaction back
 * that spends an output of this one, and nothing on the network shows it:
 * ord itself keeps the reveal of a rune etching until its commit has 6
 * confirmations (ord 0.27.0, `crates/ordinals/src/runestone.rs`
 * `COMMIT_CONFIRMATIONS`, waited for by `wait_for_maturation` in
 * `src/wallet.rs`). A replacement has another txid and strands it.
 */
export type FeeBumpOrigin = 'wallet-dialog' | 'wallet-agent' | 'website' | 'unknown';

/** An address of the wallet and the public key it signs with. */
export interface OwnAddress {
  address: string;
  publicKey: Uint8Array;
}

export interface FeeBumpParams {
  /** The waiting transaction. */
  txid: string;
  origin: FeeBumpOrigin;
  /** The new rate, in sat/vB. */
  feeRatePerVbyte: number;
  /** Every address of the wallet, those of its other accounts too. */
  ownAddresses: ReadonlyArray<OwnAddress>;
  /** The one of them that pays: added coins come from it, and their change goes back to it. */
  paymentAddress: string;
  network: Network;
}

export interface FeeBumpReadPorts {
  transactions: RawTransactionPort;
  /** Whether a transaction is in a block. Rejects when that is not known, also for a transaction nobody knows. */
  confirmation: { isConfirmed(txid: string): Promise<boolean> };
  /** What a coin carries; `spender` is the waiting transaction, or null for a coin that must be unspent (`readCoinContent`). */
  content: { read(outpoint: string, spender: string | null): Promise<CoinContent> };
  descendants: DescendantsPort;
  utxos: UtxosPort;
}

/** One asset in both transactions. */
export interface FeeBumpAsset {
  asset: NamedAsset;
  before: AssetLanding;
  after: AssetLanding;
}

export interface FeeBumpPlan {
  ok: true;
  /** The unsigned replacement. */
  psbt: Uint8Array;
  /** Per input, which address signs it. */
  signers: OwnAddress[];
  way: 'smaller-output' | 'added-coin';
  /**
   * The output that pays, in the replacement; `before` is 0 for the change of
   * an added coin. Show both values when it is the only output of the
   * transaction: the amount that arrives is then smaller.
   */
  payingOutput: { vout: number; address: string; before: number; after: number };
  addedCoin: { txid: string; vout: number; value: number } | null;
  vsize: number;
  feeSats: { before: number; after: number };
  feeRatePerVbyte: { before: number; after: number };
  assets: FeeBumpAsset[];
  /** Later transactions of others that disappear with the original. */
  descendants: Descendant[];
}

export type FeeBumpPreview = FeeBumpPlan | { ok: false; refusal: FeeBumpRefusal };

interface Output { value: bigint; script: string; address: string | null }

interface Original {
  replaced: ReplacedTransaction;
  version: number;
  lockTime: number;
  vsize: number;
  inputs: DestinationInput[];
  outputs: Output[];
  destinations: AssetDestinations;
  feeSats: number;
}

class Refused extends Error {
  constructor(readonly refusal: FeeBumpRefusal) { super(refusal.reason); }
}
const refuse = (refusal: FeeBumpRefusal): never => { throw new Refused(refusal); };

/** What the replacement would look like. Reads, builds and checks; signs nothing. */
export async function previewFeeBump(params: FeeBumpParams, ports: FeeBumpReadPorts): Promise<FeeBumpPreview> {
  try {
    if (feeRateInputError(params.feeRatePerVbyte) !== null) refuse({ reason: 'fee-rate-invalid', feeRatePerVbyte: params.feeRatePerVbyte });
    const own = ownScripts(params);
    const original = await readOriginal(params, own, ports);
    const read = await readDescendants(original.replaced, new Set(own.keys()), ports.descendants);
    if (!read.ok) return read;
    return await plan(params, own, original, read, ports);
  } catch (err) {
    if (err instanceof Refused) return { ok: false, refusal: err.refusal };
    throw err;
  }
}

/**
 * Signs and sends the replacement `shown`, the plan a person or an agent
 * agreed to. Everything is read again first: a replacement that is no longer
 * exactly `shown` is not signed (`FeeBumpChangedError`), one that is refused
 * by now throws `FeeBumpRefusedError`.
 */
export async function executeFeeBump(
  params: FeeBumpParams,
  ports: FeeBumpReadPorts & { sign: SignPort; broadcast: BroadcastPort },
  shown: FeeBumpPlan,
): Promise<BroadcastOutcome & { feeSats: number }> {
  const now = await previewFeeBump(params, ports);
  if (!now.ok) throw new FeeBumpRefusedError(now.refusal);
  const facts = (p: FeeBumpPlan) => JSON.stringify([hex.encode(p.psbt), p.assets, p.descendants], (_, v) => (typeof v === 'bigint' ? String(v) : v));
  if (facts(now) !== facts(shown)) throw new FeeBumpChangedError();

  const signed = await ports.sign.sign(now.psbt, 'all');
  assertSameTransaction(now.psbt, signed.hex);
  const outcome = await broadcastSigned(ports.broadcast, signed.hex, () => spendOfSignedTx(now.psbt, signed.hex, params.paymentAddress, params.network));
  return { ...outcome, feeSats: now.feeSats.after };
}

/** The wallet's output scripts, hex, and the address behind each. */
function ownScripts(params: FeeBumpParams): Map<string, OwnAddress> {
  const own = new Map(params.ownAddresses.map((a) => [scriptHexOf(a.address, params.network), a]));
  if (!own.has(scriptHexOf(params.paymentAddress, params.network))) throw new Error('Internal error: paymentAddress is not one of ownAddresses');
  return own;
}

async function isConfirmed(ports: FeeBumpReadPorts, txid: string): Promise<boolean> {
  try {
    return await ports.confirmation.isConfirmed(txid);
  } catch (err) {
    return refuse({ reason: 'transaction-unread', detail: `status of ${txid}: ${errorMessage(err)}` });
  }
}

async function readOriginal(params: FeeBumpParams, own: ReadonlyMap<string, OwnAddress>, ports: FeeBumpReadPorts): Promise<Original> {
  const { txid } = params;
  if (await isConfirmed(ports, txid)) refuse({ reason: 'already-confirmed' });
  const read = await readTransaction(ports.transactions, txid);
  if ('unread' in read) return refuse({ reason: 'transaction-unread', detail: read.detail });
  const { tx } = read;
  if (tx.version !== 1 && tx.version !== 2) refuse({ reason: 'transaction-unread', detail: `${txid} has version ${tx.version}` });

  const outputs = Array.from({ length: tx.outputsLength }, (_, i): Output => {
    const { script, amount } = tx.getOutput(i);
    if (script === undefined || amount === undefined) return refuse({ reason: 'transaction-unread', detail: `${txid}: output ${i}` });
    return { value: amount, script: hex.encode(script), address: addressOfScript(script, params.network) };
  });
  if ((params.origin !== 'wallet-dialog' && params.origin !== 'wallet-agent') && outputs.some((o) => !own.has(o.script) && !cannotHoldFollowUp(o.script))) {
    refuse({ reason: 'follow-up-possible' });
  }
  const stone = readRunestone(outputs.map((o) => o.script));
  // What a mint or an etching does depends on the rune's state, and a malformed runestone can turn valid with one more output.
  if (stone.kind === 'cenotaph' || (stone.kind === 'runestone' && (stone.mints || stone.etches))) refuse({ reason: 'runestone' });

  const outpoints = Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid: parent, index } = tx.getInput(i);
    if (parent === undefined || index === undefined) return refuse({ reason: 'transaction-unread', detail: `${txid}: input ${i}` });
    return { txid: hex.encode(parent), vout: index };
  });
  const prevouts = (await readPrevouts(ports.transactions, outpoints)).map((p) => (isReadPrevout(p) ? p : refuse({ reason: 'transaction-unread', detail: p.detail })));
  if (!prevouts.every((p) => own.has(p.script))) refuse({ reason: 'foreign-input' });
  for (const parent of new Set(prevouts.map((p) => p.txid))) {
    if (!(await isConfirmed(ports, parent))) refuse({ reason: 'unconfirmed-input' });
  }

  const inputs: DestinationInput[] = [];
  for (const prevout of prevouts) {
    const content = await ports.content.read(`${prevout.txid}:${prevout.vout}`, txid);
    if (!content.known) return refuse({ reason: 'content-unknown', detail: content.detail });
    if (content.moreRareSats) refuse({ reason: 'many-rare-sats' });
    inputs.push({ prevout, content });
  }
  const destinations = assetDestinations({ inputs, outputs, lockTime: tx.lockTime });
  const unknown = destinations.assets.filter((a) => a.landing.kind === 'unknown');
  if (unknown.length > 0) refuse({ reason: 'position-unknown', assets: unknown.map((a) => a.asset) });
  const burned = destinations.assets.filter((a) => a.landing.kind === 'rune' && a.landing.burned !== 0n);
  if (burned.length > 0) refuse({ reason: 'asset-lost', assets: burned.map((a) => a.asset) });

  const taken = new Set(destinations.assets.flatMap(({ landing }) =>
    landing.kind === 'output' ? [landing.vout] : landing.kind === 'rune' ? landing.outputs.map((o) => o.vout) : []));
  return {
    replaced: { txid, outputs: outputs.map((o, vout) => ({ script: o.script, carriesNothing: !taken.has(vout) })) },
    version: tx.version,
    lockTime: tx.lockTime,
    vsize: vsizeOf(tx, txid),
    inputs, outputs, destinations, feeSats: Number(destinations.feeSats),
  };
}

function vsizeOf(tx: btc.Transaction, txid: string): number {
  try {
    return tx.vsize;
  } catch (err) {
    return refuse({ reason: 'transaction-unread', detail: `size of ${txid}: ${errorMessage(err)}` });
  }
}

/** P2WPKH and P2PKH outputs hold no script a second transaction could be waiting to reveal, and OP_RETURN cannot be spent. */
function cannotHoldFollowUp(script: string): boolean {
  return /^0014[0-9a-f]{40}$/.test(script) || /^76a914[0-9a-f]{40}88ac$/.test(script) || script.startsWith('6a');
}

async function plan(
  params: FeeBumpParams,
  own: ReadonlyMap<string, OwnAddress>,
  original: Original,
  read: { descendants: Descendant[]; feeSats: number },
  ports: FeeBumpReadPorts,
): Promise<FeeBumpPreview> {
  const oldFee = original.feeSats;
  const change: Output = { value: 0n, script: scriptHexOf(params.paymentAddress, params.network), address: params.paymentAddress };

  /** The fee at the chosen rate for a replacement of this shape; refuses one the network would not accept. */
  const feeFor = (inputs: ReadPrevout[], outputs: Output[]): number => {
    const vsize = vsizeOfReplacement(params, own, original, inputs, outputs);
    const fee = feeSatsAtRate(vsize, params.feeRatePerVbyte);
    const check = checkReplacementFee({ originalFeeSats: oldFee, descendantFeeSats: read.feeSats, originalVsize: original.vsize, replacementVsize: vsize, replacementFeeSats: fee });
    if (!check.ok) refuse({ reason: 'fee-too-low', minimumFeeSats: check.minimumFeeSats, minimumFeeRatePerVbyte: Math.ceil((check.minimumFeeSats / vsize) * 100) / 100 });
    return fee;
  };
  /** Builds the replacement and checks the finished PSBT; null when an asset would not stay where it is. */
  const finish = (way: FeeBumpPlan['way'], inputs: DestinationInput[], outputs: Output[], vout: number): FeeBumpPlan | null => {
    const psbt = buildReplacement(params, own, original, inputs.map((i) => i.prevout), outputs, false);
    const after = checkedDestinations(psbt, original, inputs, { way, vout }, params.network);
    if (after === null) return null;
    const vsize = vsizeOfReplacement(params, own, original, inputs.map((i) => i.prevout), outputs);
    const newFee = Number(after.feeSats);
    const added = way === 'added-coin' ? inputs[inputs.length - 1].prevout : null;
    return {
      ok: true, psbt, way, vsize,
      signers: inputs.map((i) => ownerOf(own, i.prevout.script)),
      payingOutput: { vout, address: ownerOf(own, outputs[vout].script).address, before: Number(original.outputs[vout]?.value ?? 0n), after: Number(outputs[vout].value) },
      addedCoin: added && { txid: added.txid, vout: added.vout, value: Number(added.value) },
      feeSats: { before: oldFee, after: newFee },
      feeRatePerVbyte: { before: oldFee / original.vsize, after: newFee / vsize },
      assets: original.destinations.assets.map((a, i) => ({ asset: a.asset, before: a.landing, after: after.assets[i].landing })),
      descendants: read.descendants,
    };
  };

  const prevouts = original.inputs.map((i) => i.prevout);
  const extra = BigInt(feeFor(prevouts, original.outputs) - oldFee);
  // An own address that paid nothing in is the receiver of an amount somebody entered, for example another
  // account of the wallet: that amount stays. The only output of a transaction is whatever was left after the fee.
  const changeScripts = new Set([change.script, ...prevouts.map((p) => p.script)]);
  const changeLike = original.outputs.flatMap((o, vout) => (
    own.has(o.script) && original.replaced.outputs[vout].carriesNothing && (original.outputs.length === 1 || changeScripts.has(o.script)) ? [vout] : []));
  // Of two outputs that look like change, one may be an amount somebody entered: neither is touched.
  if (changeLike.length === 1) {
    const [vout] = changeLike;
    const left = original.outputs[vout].value - extra;
    if (left >= BigInt(changeDustFloor(ownerOf(own, original.outputs[vout].script).address))) {
      const done = finish('smaller-output', original.inputs, original.outputs.map((o, i) => (i === vout ? { ...o, value: left } : o)), vout);
      if (done) return done;
    }
  }

  const spent = new Set(prevouts.map((p) => `${p.txid}:${p.vout}`));
  const coins = (await ports.utxos.spendableUtxos(params.paymentAddress))
    .filter((c) => c.txid !== params.txid && !spent.has(`${c.txid}:${c.vout}`))
    .sort((a, b) => a.value - b.value);
  // Any coin of the address gives the same size: the first is measured, whatever it holds.
  let requiredSats: number | null = null;
  let unchecked: string | null = null;
  const dust = changeDustFloor(params.paymentAddress);
  for (const coin of coins) {
    if (requiredSats !== null && coin.value < requiredSats) continue;
    const [prevout] = await readPrevouts(ports.transactions, [coin]);
    if (!isReadPrevout(prevout)) { unchecked = prevout.detail; continue; }
    if (prevout.script !== change.script) continue;
    const newFee = feeFor([...prevouts, prevout], [...original.outputs, change]);
    requiredSats = newFee - oldFee + dust;
    const left = prevout.value - BigInt(newFee - oldFee);
    if (left < BigInt(dust) || !(await isConfirmed(ports, coin.txid))) continue;
    const content = await ports.content.read(`${coin.txid}:${coin.vout}`, null);
    if (!content.known) { unchecked = content.detail; continue; }
    if (content.moreRareSats || content.onSats.length > 0 || content.runes.length > 0) continue;
    const done = finish('added-coin', [...original.inputs, { prevout, content }], [...original.outputs, { ...change, value: left }], original.outputs.length);
    if (done) return done;
  }
  const inFee = original.destinations.assets.filter((a) => a.landing.kind === 'fee');
  if (inFee.length > 0) refuse({ reason: 'asset-lost', assets: inFee.map((a) => a.asset) });
  if (unchecked !== null) refuse({ reason: 'coins-unchecked', detail: unchecked });
  return refuse({ reason: 'no-coin', requiredSats: requiredSats ?? Number(extra) + dust });
}

function ownerOf(own: ReadonlyMap<string, OwnAddress>, script: string): OwnAddress {
  const owner = own.get(script);
  if (!owner) throw new Error('Internal error: not a script of the wallet');
  return owner;
}

function vsizeOfReplacement(params: FeeBumpParams, own: ReadonlyMap<string, OwnAddress>, original: Original, inputs: ReadPrevout[], outputs: Output[]): number {
  return computePsbtVsize({ psbt: buildReplacement(params, own, original, inputs, outputs, true), network: toScureNetwork(params.network) });
}

/** The unsigned replacement; with `isSimulation` its inputs belong to the dummy key, for measuring. */
function buildReplacement(params: FeeBumpParams, own: ReadonlyMap<string, OwnAddress>, original: Original, inputs: ReadPrevout[], outputs: Output[], isSimulation: boolean): Uint8Array {
  const tx = new btc.Transaction({ version: original.version, lockTime: original.lockTime, allowUnknownOutputs: true, disableScriptCheck: true });
  for (const { txid, vout, value, script, transactionHex } of inputs) {
    const owner = ownerOf(own, script);
    const input = prepareCat21Input({
      utxo: { txid, vout, value: Number(value), transactionHex, status: { confirmed: true } },
      paymentAddress: owner.address, paymentPublicKey: owner.publicKey, isSimulation, network: params.network,
    });
    if (!isSimulation && hex.encode(input.scriptPubKey) !== script) throw new Error(`Internal error: the public key does not belong to ${owner.address}`);
    addCat21Input(tx, input, CAT21_WALLET_INPUT_SEQUENCE, true);
  }
  for (const { script, value } of outputs) tx.addOutput({ script: hex.decode(script), amount: value });
  return tx.toPSBT();
}

/**
 * Reads the finished PSBT back and compares it with the original: the same
 * inputs, outputs and lock time but for the one paying output (and the added
 * coin), and every asset in the same place. Null when an asset is not; an
 * asset the original paid as fee may come home to the added change.
 */
function checkedDestinations(psbt: Uint8Array, original: Original, inputs: DestinationInput[], paying: { way: FeeBumpPlan['way']; vout: number }, network: Network): AssetDestinations | null {
  const built = shapeOf(btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true }));
  const added = paying.way === 'added-coin' ? 1 : 0;
  const expect = (holds: boolean, what: string): void => { if (!holds) throw new Error(`Internal error: the replacement differs from the original in ${what}`); };
  expect(built.version === original.version && built.lockTime === original.lockTime, 'version or lock time');
  expect(inputs.length === original.inputs.length + added && built.inputs.length === inputs.length, 'the number of inputs');
  built.inputs.forEach((input, i) => {
    expect(input.outpoint === `${inputs[i].prevout.txid}:${inputs[i].prevout.vout}` && input.sequence === CAT21_WALLET_INPUT_SEQUENCE, `input ${i}`);
    if (i < original.inputs.length) expect(inputs[i] === original.inputs[i], `input ${i}`);
  });
  expect(built.outputs.length === original.outputs.length + added, 'the number of outputs');
  original.outputs.forEach((o, i) => {
    const now = built.outputs[i];
    expect(now.script === o.script && (now.value === o.value || (added === 0 && i === paying.vout && original.replaced.outputs[i].carriesNothing && now.value < o.value)), `output ${i}`);
  });

  const after = assetDestinations({
    inputs, lockTime: built.lockTime,
    outputs: built.outputs.map((o) => ({ ...o, address: addressOfScript(hex.decode(o.script), network) })),
  });
  expect(after.assets.length === original.destinations.assets.length, 'the assets');
  const stays = original.destinations.assets.every((before, i) => {
    const { asset, landing } = after.assets[i];
    expect(asset.id === before.asset.id, 'the assets');
    if (before.landing.kind === 'fee') return added === 1 && landing.kind === 'output' && landing.vout === paying.vout;
    return sameLanding(before.landing, landing);
  });
  return stays ? after : null;
}

function sameLanding(a: AssetLanding, b: AssetLanding): boolean {
  if (a.kind === 'output') return b.kind === 'output' && a.vout === b.vout && a.position === b.position && a.script === b.script;
  if (a.kind !== 'rune' || b.kind !== 'rune') return false;
  return a.burned === b.burned && a.outputs.length === b.outputs.length
    && a.outputs.every((o, i) => o.vout === b.outputs[i].vout && o.script === b.outputs[i].script && o.amount === b.outputs[i].amount);
}

/** Everything a signature covers. */
function shapeOf(tx: btc.Transaction) {
  return {
    version: tx.version,
    lockTime: tx.lockTime,
    inputs: Array.from({ length: tx.inputsLength }, (_, i) => {
      const { txid, index, sequence } = tx.getInput(i);
      return { outpoint: txid === undefined ? null : `${hex.encode(txid)}:${index}`, sequence };
    }),
    outputs: Array.from({ length: tx.outputsLength }, (_, i) => {
      const { script, amount } = tx.getOutput(i);
      if (script === undefined || amount === undefined) throw new Error(`Internal error: output ${i} is incomplete`);
      return { script: hex.encode(script), value: amount };
    }),
  };
}

/** The signer returns a whole transaction; it is sent only when it is the one that was checked. */
function assertSameTransaction(psbt: Uint8Array, signedTxHex: string): void {
  const options = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true };
  const text = (tx: btc.Transaction) => JSON.stringify(shapeOf(tx), (_, v) => (typeof v === 'bigint' ? String(v) : v));
  if (text(btc.Transaction.fromPSBT(psbt, options)) !== text(btc.Transaction.fromRaw(hex.decode(signedTxHex), options))) {
    throw new Error('The wallet signed a different transaction than the one shown. Nothing was sent.');
  }
}
