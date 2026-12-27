/**
 * @test-kind unit
 * Real:   CatUtxoRefusedError (every refusal reason and unknown cause), readFundingLanding (every refusal it
 *         throws), CONSENT_STALE, droppedPickLine (every reason)
 * Faked:  the coin read (port), with a numbered cat, a cat known only by its kind and an ord inscription
 * Proves: every sentence a person reads without a checkbox opens with a capital, names an inscription only by
 *         the short form of its id ("Inscription dddddddd…ddddddi0") and never writes "inscription <id>" in
 *         lower case. Statements with a checkbox are not sentences of this kind: they keep the full id and
 *         the full address.
 */
import { describe, expect, it } from '@jest/globals';

import { CatUtxoRefusedError, normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContent, type CatUtxoContentPort, type CatUtxoRefusal } from '../cat21-core/cat-utxo-content.js';
import { CONSENT_STALE } from '../cat21-core/asset-consent.js';
import { droppedPickLine } from '../cat21-fee/coin-card.js';
import { readFundingLanding } from './inscribe-asset-consent.js';

const X = 'a'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const UNNAMED_CAT = parseCatId('f'.repeat(64));
const at = (offset: number | null) => (offset === null ? null : `${X}:0:${offset}`);
const cat = (offset: number | null, number: number | null = 9, id = CAT): CatUtxoAsset => ({ kind: 'cat', catId: id, number, satpoint: at(offset), sat: null });
const insc = (offset: number | null, notFound = false): CatUtxoAsset => ({ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: at(offset), sat: null, ...(notFound ? { notFound: true as const } : {}) });
const content = (...assets: CatUtxoAsset[]): CatUtxoContent => ({ indexed: true, assets, runeNames: ['UNCOMMON•GOODS'], runeBalances: null, rareSats: [], moreRareSats: false, spent: false});

/** A refusal of every reason, about the cats and the inscription on the coin. */
function refusals(): Array<[string, CatUtxoRefusal]> {
  const c = content(cat(0), insc(400), cat(null, null, UNNAMED_CAT));
  const about = { catIds: [UNNAMED_CAT, CAT], inscriptionIds: [INSC] };
  const r = (reason: CatUtxoRefusal['reason'], unknownCause: CatUtxoRefusal['unknownCause'] = null, ids = about): CatUtxoRefusal => ({ reason, content: c, unknownCause, unitSatpoint: c.assets[0].satpoint, ...ids });
  return [
    ['content-unknown read-failed', r('content-unknown', { kind: 'read-failed', detail: 'x' }, { catIds: [], inscriptionIds: [] })],
    ['content-unknown http-status', r('content-unknown', { kind: 'http-status', status: 503, detail: 'x' }, { catIds: [], inscriptionIds: [] })],
    ['content-unknown not-indexed', r('content-unknown', { kind: 'not-indexed' }, { catIds: [], inscriptionIds: [] })],
    ['content-unknown unplaced', r('content-unknown', { kind: 'unplaced' }, { catIds: [], inscriptionIds: [] })],
    ['no-cat', r('no-cat', null, { catIds: [], inscriptionIds: [] })],
    ['multiple-cats', r('multiple-cats', null, { catIds: [], inscriptionIds: [] })],
    ['additional-inscriptions', r('additional-inscriptions', null, { catIds: [], inscriptionIds: [] })],
    ['runes', r('runes', null, { catIds: [], inscriptionIds: [] })],
    ['duplicate-name', r('duplicate-name')],
    ['nothing-on-input', r('nothing-on-input', null, { catIds: [], inscriptionIds: [] })],
    ['not-named', r('not-named')],
    ['not-on-input', r('not-on-input')],
    ['offset-not-zero', r('offset-not-zero')],
  ];
}

const reading = (assets: CatUtxoAsset[]): CatUtxoContentPort => ({ inspectCatUtxo: async () => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) });
const failing: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('read failed'); } };

/** Every refusal readFundingLanding throws, for a mint and an inscribe. */
async function landingSentences(): Promise<Array<[string, string]>> {
  const cases: Array<[string, CatUtxoContentPort, { bucket?: string; assets?: never }]> = [
    ['inscription on the landing sat', reading([insc(0)]), {}],
    ['cat on the landing sat', reading([cat(0)]), {}],
    ['cat known only by its kind on the landing sat', reading([cat(0, null, UNNAMED_CAT)]), {}],
    ['asset without a position', reading([insc(null), cat(null, null, UNNAMED_CAT)]), {}],
    ['inscription the index cannot find', reading([insc(null, true)]), {}],
    ['read failed', failing, {}],
  ];
  const out: Array<[string, string]> = [];
  for (const action of ['mint', 'inscribe'] as const) {
    for (const [name, port] of cases) {
      try {
        const leaving = await readFundingLanding({ txid: X, vout: 0 }, 0, action, port);
        if (leaving) out.push([`${action}: ${name}`, leaving.refusal.userMessage]);
      } catch (err) {
        out.push([`${action}: ${name}`, (err as { userMessage: string }).userMessage]);
      }
    }
  }
  // The scan names what is on the coin while the read fails: its own sentence.
  try {
    const scanned = { bucket: 'assets', assets: { inscriptionIds: [INSC], runeNames: [], runeBalances: null, catIds: [CAT], cats: [{ catId: CAT, number: 9, sat: null }], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } };
    const leaving = await readFundingLanding({ txid: X, vout: 0, ...scanned }, 0, 'mint', failing);
    if (leaving) out.push(['mint: named by the scan, sat unknown', leaving.refusal.userMessage]);
  } catch (err) {
    out.push(['mint: named by the scan, sat unknown', (err as { userMessage: string }).userMessage]);
  }
  return out;
}

/** What breaks the rule in one sentence; empty when it holds. */
function breaches(sentence: string): string[] {
  const text = sentence.replace(/ /g, ' ');
  return [
    ...(/^[A-Z]/.test(text) ? [] : ['opens in lower case']),
    ...(/[0-9a-f]{64}i\d+/.test(text) ? ['full inscription id'] : []),
    ...(/\binscription [0-9a-f]{8}/.test(text) ? ['lower-case "inscription <id>"'] : []),
  ];
}

describe('every sentence without a checkbox opens with a capital and names an inscription by its short id', () => {
  it.each(refusals())('cat coin refusal: %s', (_name, refusal) => {
    const err = new CatUtxoRefusedError(`${X}:0`, refusal);
    expect({ sentence: err.userMessage, breaches: breaches(err.userMessage) }).toEqual({ sentence: err.userMessage, breaches: [] });
  });

  it('every funding refusal, for a mint and an inscribe', async () => {
    const sentences = await landingSentences();
    expect({ count: sentences.length >= 13, breaches: sentences.filter(([, s]) => breaches(s).length > 0) }).toEqual({ count: true, breaches: [] });
  });

  it('the stale confirmation and every set-aside pick', () => {
    const lines = [CONSENT_STALE.userMessage, ...(['gone', 'below-requirement', 'contents-changed', 'scan-failed', 'not-scanned'] as const).map((reason) => droppedPickLine({ reason }) ?? '')];
    expect(lines.filter((l) => breaches(l).length > 0)).toEqual([]);
  });

  it('the rule itself: it catches each kind of breach', () => {
    expect([
      breaches(`a cat whose number is not known is named twice.`),
      breaches(`This coin carries Inscription ${INSC}.`),
      breaches(`This coin carries inscription ${INSC.slice(0, 8)}….`),
      breaches('This coin carries Inscription dddddddd…ddddddi0.'),
      breaches('The coin paying for this inscription carries Cat #9.'),
    ]).toEqual([['opens in lower case'], ['full inscription id'], ['lower-case "inscription <id>"'], [], []]);
  });
});
