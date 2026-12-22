import { satLanding, type FlowTx } from './asset-consent.js';
import type { NamedAsset } from './asset-names.js';
import type { ReadPrevout } from './read-prevouts.js';
import { allocateRune, readRunestone, type RuneIdParts } from './rune-allocation.js';

/**
 * Where every asset on a transaction's inputs ends up, one entry per asset.
 *
 * Pure: the caller reads the coins and their content, this only follows them.
 * - Cats, inscriptions and rare sats follow their sat (ord's
 *   first-in-first-out assignment, `satLanding`).
 * - Runes follow the runestone, or go to the first output that is not
 *   OP_RETURN (`rune-allocation.ts`), and can be burned.
 * - A transaction with nLockTime 21 mints a cat on its first sat; that cat is
 *   an entry of its own.
 *
 * An answer holds only for these inputs in this order and these outputs. It
 * is final once every input's signature covers all of them (SIGHASH_ALL, or
 * Taproot's default); a caller judging a transaction to sign checks that.
 */

/** A cat, an inscription or a rare sat, and the offset of its sat in the coin; null when the index gives none. */
export interface AssetOnSat {
  asset: NamedAsset;
  offset: bigint | null;
}

/** A rune on the coin. */
export interface RuneOnCoin {
  asset: NamedAsset;
  /** Null when it was not looked up. Needed only when the runestone has edicts, which name runes by id. */
  id: RuneIdParts | null;
  /** In the rune's smallest unit; null when it is not known to the last digit. */
  amount: bigint | null;
}

/** What one spent coin carries, read completely unless `moreRareSats` says otherwise. */
export interface ReadCoinContent {
  known: true;
  onSats: AssetOnSat[];
  runes: RuneOnCoin[];
  /** More rare sats than `onSats` lists. */
  moreRareSats: boolean;
}

/** The answer to reading one coin's content. */
export type CoinContent = ReadCoinContent | { known: false; /** For a log line. */ detail: string };

/** A coin whose value and content are read; there is no answer for any other. */
export interface DestinationInput {
  prevout: ReadPrevout;
  content: ReadCoinContent;
}

export interface DestinationTx {
  inputs: ReadonlyArray<DestinationInput>;
  outputs: FlowTx['outputs'];
  lockTime: number;
}

/** An output an asset lands on. */
export interface LandedOutput {
  vout: number;
  script: string;
  address: string | null;
}

export type UnknownDestination =
  /** The index does not say on which sat of the coin the asset sits. */
  | 'no-position'
  /** The runestone mints or etches: what ends up where depends on the rune's state. */
  | 'runestone-mints'
  /** The runestone has edicts, and the rune's id or exact amount is not known. */
  | 'rune-not-read';

export type AssetLanding =
  /** On this output, `position` sats from its start. */
  | ({ kind: 'output'; position: bigint } & LandedOutput)
  /** Lost to the miner. */
  | { kind: 'fee' }
  /** A rune's balance: what each output gets, and what is burned (0n: nothing). Amounts are null when the balance is not known to the last digit; it then goes to one place whole. */
  | { kind: 'rune'; outputs: Array<LandedOutput & { amount: bigint | null }>; burned: bigint | null }
  | { kind: 'unknown'; reason: UnknownDestination };

export interface AssetDestinationEntry {
  asset: NamedAsset;
  /** The input it comes from: every input that carries the rune, for a rune; none for the cat this transaction mints. */
  inputs: number[];
  landing: AssetLanding;
}

export interface AssetDestinations {
  assets: AssetDestinationEntry[];
  /** The fee in sats. */
  feeSats: bigint;
}

/** What names the cat a transaction with nLockTime 21 mints: it has no number before a block holds it. */
export const NEW_CAT: NamedAsset = { kind: 'cat', id: 'new', name: 'The new cat of this transaction', link: null };

export function assetDestinations(tx: DestinationTx): AssetDestinations {
  const flow: FlowTx = { inputValues: tx.inputs.map((i) => i.prevout.value), outputs: tx.outputs };
  const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
  const feeSats = sum(flow.inputValues) - sum(tx.outputs.map((o) => o.value));
  if (feeSats < 0n) throw new Error('Internal error: the outputs are worth more than the inputs');
  const outputAt = (vout: number): LandedOutput => ({ vout, script: tx.outputs[vout].script, address: tx.outputs[vout].address });
  const landingOf = (input: number, offset: bigint | null): AssetLanding => {
    if (offset === null) return { kind: 'unknown', reason: 'no-position' };
    const { vout, offsetInOutput } = satLanding(flow, input, offset);
    return vout === null ? { kind: 'fee' } : { kind: 'output', position: offsetInOutput, ...outputAt(vout) };
  };

  const assets: AssetDestinationEntry[] = [];
  const runes = new Map<string, { asset: NamedAsset; inputs: number[]; id: RuneIdParts | null; amount: bigint | null }>();
  for (const [input, { content }] of tx.inputs.entries()) {
    if (content.moreRareSats) throw new Error(`Internal error: input ${input} carries more rare sats than were read`);
    for (const { asset, offset } of content.onSats) assets.push({ asset, inputs: [input], landing: landingOf(input, offset) });
    for (const rune of content.runes) {
      // ord sums a rune over all inputs before it allocates.
      const sofar = runes.get(rune.asset.id);
      runes.set(rune.asset.id, sofar
        ? { ...sofar, inputs: [...sofar.inputs, input], id: sofar.id ?? rune.id, amount: sofar.amount === null || rune.amount === null ? null : sofar.amount + rune.amount }
        : { ...rune, inputs: [input] });
    }
  }
  const scripts = tx.outputs.map((o) => o.script);
  for (const { asset, inputs, id, amount } of runes.values()) {
    assets.push({ asset, inputs, landing: runeLanding(scripts, id, amount, outputAt) });
  }
  // cat21-ord `inscription_updater.rs`: one cat per nLockTime-21 transaction, at offset 0 of its first input.
  if (tx.lockTime === 21) assets.push({ asset: NEW_CAT, inputs: [], landing: landingOf(0, 0n) });
  return { assets, feeSats };
}

function runeLanding(scripts: string[], id: RuneIdParts | null, amount: bigint | null, outputAt: (vout: number) => LandedOutput): AssetLanding {
  const stone = readRunestone(scripts);
  if (stone.kind === 'runestone' && stone.edicts.length > 0 && (id === null || amount === null)) return { kind: 'unknown', reason: 'rune-not-read' };
  // Without edicts the whole balance goes to one place, whatever its amount.
  const allocation = allocateRune(scripts, id ?? { block: 0n, tx: 0n }, amount ?? 1n);
  if (allocation === null) return { kind: 'unknown', reason: 'runestone-mints' };
  return {
    kind: 'rune',
    outputs: allocation.outputs.map((o) => ({ ...outputAt(o.vout), amount: amount === null ? null : o.amount })),
    burned: amount === null && allocation.burned > 0n ? null : allocation.burned,
  };
}
