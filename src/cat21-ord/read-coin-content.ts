import type { CoinContent, RuneOnCoin } from '../cat21-core/asset-destinations.js';
import { namedAssetOf, namedRuneOf } from '../cat21-core/named-asset.js';
import { satpointOffset } from '../cat21-core/cat-utxo-content.js';
import type { RuneIdParts } from '../cat21-core/rune-allocation.js';
import { rareSatGroupInSentence } from '../cat21-fee/coin-card.js';
import type { ContentScanSetting } from '../cat21-mint/content-scan-setting.js';
import { readRuneBalances, type RuneBalance } from '../cat21-mint/rune-amount.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { cat21OrdFetchReader, type Cat21OrdReader } from './cats-at-output.js';
import { placeAssets, readSpender } from './inspect-cat-utxo.js';

export interface CoinContentOptions {
  ordApiUrl: string;
  cat21OrdApiUrl: string;
  esploraApiUrl: string;
  contentScan: ContentScanSetting;
  signal?: AbortSignal;
}

/**
 * What the coin `outpoint` carries, each cat, inscription and rare sat with
 * its offset and each rune with its id and balance (`assetDestinations`).
 *
 * `spender` is the transaction expected to spend the coin: null for a coin
 * that must still be unspent, or the txid of a transaction waiting in the
 * mempool. ord's index follows blocks (`Index::get_output_info` reads the
 * content from the index and only the `spent` flag from bitcoind), so such a
 * coin still answers with its full content. A coin spent by any other
 * transaction, or in a block, is not known: what was on it has moved.
 *
 * Never rejects. Whatever cannot be read, or is read incompletely, is
 * `known: false` with the detail for a log line.
 */
export async function readCoinContent(outpoint: string, spender: string | null, options: CoinContentOptions): Promise<CoinContent> {
  const unknown = (detail: string): CoinContent => ({ known: false, detail: `${outpoint}: ${detail}` });
  try {
    const [c, spend] = await Promise.all([
      classifyOutpoint(outpoint, { ...options, catNumbers: false }),
      readSpender(options.esploraApiUrl, outpoint, options.signal),
    ]);
    if ((spend?.txid ?? null) !== spender) return unknown(spend ? `spent by ${spend.txid}` : `not spent by ${spender}`);
    if (spend?.confirmed) return unknown(`spent in a block by ${spend.txid}`);
    if (c.spent && spender === null) return unknown('spent, says an index');
    if (!c.indexed || !c.rarityChecked || !c.networkChecked) return unknown('not indexed yet');

    const placed = (await placeAssets(outpoint, c, options)).map((a) => ({
      asset: namedAssetOf(a),
      offset: a.satpoint === null ? null : BigInt(satpointOffset(a.satpoint)),
    }));
    const rareSats = [...new Set(c.rareSats.map((r) => r.sat))].map((sat) => {
      const group = c.rareSats.filter((r) => r.sat === sat);
      return { asset: { kind: 'rare-sat' as const, id: sat, name: rareSatGroupInSentence(group), link: { kind: 'sat' as const, ref: sat } }, offset: BigInt(group[0].offset) };
    });
    const balances = readRuneBalances(c.runes);
    const ord = cat21OrdFetchReader(options.ordApiUrl, { signal: options.signal });
    const runes = await Promise.all(Object.keys(c.runes ?? {}).map(async (name): Promise<RuneOnCoin> => ({
      asset: namedRuneOf(name, balances),
      id: await readRuneId(ord, name),
      amount: exactAmount(balances?.[name]),
    })));
    return { known: true, onSats: [...placed, ...rareSats], runes, moreRareSats: c.moreRareSats };
  } catch (err) {
    return unknown(errorMessage(err));
  }
}

/** ord writes a balance as a JSON number, so above 2^53 its last digits are gone (`readRuneBalance`). */
function exactAmount(balance: RuneBalance | undefined): bigint | null {
  if (!balance) return null;
  const amount = BigInt(balance.amount);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? amount : null;
}

/** The rune's id from ord's `GET /rune/<name>` (`id`, "<block>:<tx>"); null when ord does not give one. */
async function readRuneId(ord: Cat21OrdReader, name: string): Promise<RuneIdParts | null> {
  const body = (await ord.getJson(`/rune/${encodeURIComponent(name)}`)) as { id?: unknown } | null;
  const parts = typeof body?.id === 'string' ? /^(\d+):(\d+)$/.exec(body.id) : null;
  return parts ? { block: BigInt(parts[1]), tx: BigInt(parts[2]) } : null;
}
