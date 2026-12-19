/**
 * One entry per outpoint.
 *
 * Around the moment a transaction confirms, electrs can list the SAME outpoint
 * twice on `/address/<a>/utxo`: once with `status.confirmed: true` and once
 * still unconfirmed. Anything that sums such a list, or renders one row per
 * entry, then double-counts. Observed live on regtest 2026-09-12: two identical
 * `<txid>:0` entries of 500 000 sats for an address that had received 500 000
 * once.
 *
 * Both copies describe the same output and carry the same value, but not the
 * same status, and the status decides what a wallet does with the coin: an
 * unconfirmed copy counts as inbound, not as spendable. So the confirmed copy
 * survives (`status.confirmed === true`); among copies with the same status,
 * the first. The survivor takes the place of the outpoint's first copy, so
 * the endpoint's own ordering is preserved.
 *
 * This lives here, and every UTXO source in the SDK runs its result through it,
 * because the alternative is each consumer remembering a quirk of an indexer
 * they never call directly.
 */
export function dedupeUtxosByOutpoint<T extends { txid: string; vout: number; status?: { confirmed?: boolean } }>(
  utxos: ReadonlyArray<T>,
): T[] {
  const byOutpoint = new Map<string, T>();
  for (const utxo of utxos) {
    const key = `${utxo.txid}:${utxo.vout}`;
    const kept = byOutpoint.get(key);
    // A Map keeps the position of the first set for a key, so replacing keeps the order.
    if (!kept || (utxo.status?.confirmed === true && kept.status?.confirmed !== true)) byOutpoint.set(key, utxo);
  }
  return [...byOutpoint.values()];
}
