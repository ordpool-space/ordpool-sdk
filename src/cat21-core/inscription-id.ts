/**
 * Inscription ids as ord reads, compares and lists them
 * (`InscriptionId`, `src/inscriptions/inscription_id.rs`). Shared by the
 * offer rule (`offerAcceptRefusal`) and the listing message, so a bundle
 * names its ids in the same spelling and order the rule reports them.
 */

const INSCRIPTION_ID = /^([0-9a-fA-F]{64})i(\d+)$/;

/**
 * An inscription id as ord parses it (`InscriptionId::from_str`): 64 hex
 * digits, `i`, a u32 index. Lower-case hex and the index without leading
 * zeros, so two spellings of one id compare equal. Throws otherwise.
 */
export function normalizeInscriptionId(raw: string): string {
  const m = INSCRIPTION_ID.exec(raw);
  const index = m ? Number(m[2]) : NaN;
  if (!m || !Number.isSafeInteger(index) || index > 0xffff_ffff) throw new TypeError(`invalid inscription id ${raw}`);
  return `${m[1].toLowerCase()}i${index}`;
}

/**
 * ord's order of inscription ids (`#[derive(Ord)] InscriptionId { txid, index }`):
 * the txid by its bytes in internal order, which is the displayed hex read
 * from the end, then the index. ord lists unexpected and missing ids this way.
 */
export function compareInscriptionIds(a: string, b: string): number {
  const x = internalTxidHex(a);
  const y = internalTxidHex(b);
  if (x !== y) return x < y ? -1 : 1;
  return Number(a.slice(65)) - Number(b.slice(65));
}

/** The txid's bytes in internal order as lower-case hex: the displayed hex, byte by byte from the end. */
function internalTxidHex(id: string): string {
  return (id.slice(0, 64).toLowerCase().match(/../g) ?? []).reverse().join('');
}

/**
 * Ids as one canonical list: each in ord's spelling, each once, in ord's
 * order. Throws on a string that is not an inscription id.
 */
export function canonicalInscriptionIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map(normalizeInscriptionId))].sort(compareInscriptionIds);
}
