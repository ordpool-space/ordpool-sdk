/**
 * @test-kind unit
 * Real:   judgeActionInput, assertActionInput, checkActionInputs
 * Faked:  the content scan (a port answering per outpoint)
 * Proves: a coin an inscription spends for its own sake may carry nothing but
 *         the chosen sat (sat-source, satpoint) or the parent inscription
 *         (parent): every other inscription, rune, cat and rare sat refuses
 *         it, named; a rare sat at the chosen or the parent offset does not;
 *         a failed, partial or unnamed scan refuses it; a parent coin without
 *         its parent inscription is refused as not found
 */
import { describe, expect, it } from '@jest/globals';

import { UtxoAssetDetail, UtxoClassification } from '../cat21-core/ports.js';
import { parseCatId } from '../cat21-core/cat-id.js';
import { ActionInputExpectation, checkActionInputs, judgeActionInput, parentCoinView } from './action-input-check.js';
import { InscribeInputError } from './inscribe-errors.js';

const PARENT = `${'ab'.repeat(32)}i0`;
const OTHER = `${'cd'.repeat(32)}i0`;
const none: UtxoAssetDetail = {
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null,
  rareSat: null, rareSats: [], incomplete: false,
};
const has = (over: Partial<UtxoAssetDetail>): UtxoClassification => ({ verdict: 'has-assets', assets: { ...none, ...over } });
const rare = (offset: number) => ({ sat: String(5_000_000_000 + offset), offset, block: 1, kind: 'uncommon' as const });

const satSource: ActionInputExpectation = { role: 'sat-source', txid: 'a'.repeat(64), vout: 0, offset: 100 };
const parent: ActionInputExpectation = { role: 'parent', txid: 'b'.repeat(64), vout: 0, offset: 7, parentInscriptionId: PARENT };

describe('judgeActionInput: sat-source and satpoint', () => {
  it.each<[string, UtxoClassification | 'failed', string]>([
    ['a clean coin', 'clean', 'ok'],
    ['the chosen sat is rare', has({ rareSats: [rare(100)] }), 'ok'],
    ['an inscription on the coin (ord refuses it)', has({ inscriptionIds: [OTHER] }), 'carries-assets'],
    ['a rune', has({ runeNames: ['UNCOMMON•GOODS'] }), 'carries-assets'],
    ['a cat', has({ catIds: [parseCatId('c'.repeat(64))], cats: [{ catId: parseCatId('c'.repeat(64)), number: 7 }] }), 'carries-assets'],
    ['a rare sat elsewhere on the coin', has({ rareSats: [rare(100), rare(9)] }), 'carries-assets'],
    ['only a headline rare sat, position unknown', has({ rareSat: { sat: '5000000100', block: 1, rarity: 'uncommon' } }), 'carries-assets'],
    ['a partial scan', has({ inscriptionIds: [OTHER], incomplete: true }), 'unknown-content'],
    ['assets the scan could not name', 'has-assets', 'unnamed-assets'],
    ['a scan that failed', 'failed', 'unknown-content'],
  ])('%s => %s', (_name, answer, expected) => {
    const v = judgeActionInput(satSource, answer);
    expect(v.ok ? 'ok' : v.reason).toBe(expected);
    expect(judgeActionInput({ ...satSource, role: 'satpoint' }, answer)).toEqual(v);
  });

  it('names only what is besides the chosen sat', () => {
    const v = judgeActionInput(satSource, has({ rareSats: [rare(100), rare(9)], runeNames: ['UNCOMMON•GOODS'] }));
    expect(v.ok === false && v.reason === 'carries-assets' && { rareSats: v.others.rareSats, runeNames: v.others.runeNames })
      .toEqual({ rareSats: [rare(9)], runeNames: ['UNCOMMON•GOODS'] });
  });
});

describe('judgeActionInput: parent', () => {
  it.each<[string, UtxoClassification | 'failed', string]>([
    ['only the parent', has({ inscriptionIds: [PARENT] }), 'ok'],
    ['the parent on a rare sat', has({ inscriptionIds: [PARENT], rareSats: [rare(7)] }), 'ok'],
    // Anything else on the parent coin returns home with it (assertParentsReturnHome).
    ['the parent and another inscription', has({ inscriptionIds: [PARENT, OTHER] }), 'ok'],
    ['the parent and a rare sat elsewhere', has({ inscriptionIds: [PARENT], rareSats: [rare(8)] }), 'ok'],
    ['the parent and a rune', has({ inscriptionIds: [PARENT], runeNames: ['UNCOMMON•GOODS'] }), 'ok'],
    ['a partial scan that still shows the parent', has({ inscriptionIds: [PARENT], incomplete: true }), 'ok'],
    ['a partial scan without the parent', has({ inscriptionIds: [OTHER], incomplete: true }), 'unknown-content'],
    ['assets the scan could not name', 'has-assets', 'unnamed-assets'],
    ['a clean coin: the parent is gone', 'clean', 'parent-missing'],
    ['another inscription only', has({ inscriptionIds: [OTHER] }), 'parent-missing'],
    ['a scan that failed', 'failed', 'unknown-content'],
  ])('%s => %s', (_name, answer, expected) => {
    const v = judgeActionInput(parent, answer);
    expect(v.ok ? 'ok' : v.reason).toBe(expected);
  });

  it('what else is on the parent coin comes back as returning, named for the page', () => {
    const v = judgeActionInput(parent, has({ inscriptionIds: [PARENT, OTHER], rareSats: [rare(8)] }));
    expect(v.ok && v.returning && { inscriptionIds: v.returning.inscriptionIds, rareSats: v.returning.rareSats })
      .toEqual({ inscriptionIds: [OTHER], rareSats: [rare(8)] });
    const view = parentCoinView(v.ok ? v.returning : null);
    expect(view).toEqual({
      lines: [expect.objectContaining({ text: 'Inscription cdcdcdcd…cdcdcdi0' }), expect.objectContaining({ text: 'Uncommon sat from block\u00a01' })],
      sentence: 'These stay on the parent\'s coin and go back to the same address unchanged.',
    });
    expect(judgeActionInput(parent, has({ inscriptionIds: [PARENT] }))).toEqual({ ok: true, returning: null });
    expect(parentCoinView(null)).toBeNull();
  });
});

describe('judgeActionInput: padding', () => {
  const padding: ActionInputExpectation = { role: 'padding', txid: 'c'.repeat(64), vout: 0, offset: -1 };
  it.each<[string, UtxoClassification | 'failed', string]>([
    ['a clean coin', 'clean', 'ok'],
    ['an inscription', has({ inscriptionIds: [OTHER] }), 'carries-assets'],
    ['a rare sat anywhere', has({ rareSats: [rare(0)] }), 'carries-assets'],
    ['a partial scan', has({ inscriptionIds: [OTHER], incomplete: true }), 'unknown-content'],
    ['a scan that failed', 'failed', 'unknown-content'],
  ])('%s => %s', (_name, answer, expected) => {
    const v = judgeActionInput(padding, answer);
    expect(v.ok ? 'ok' : v.reason).toBe(expected);
  });
});

describe('checkActionInputs', () => {
  const scanAnswering = (answers: Record<string, UtxoClassification | Error>) => ({
    classify: async (outpoint: string) => {
      const a = answers[outpoint];
      if (a instanceof Error) throw a;
      return a ?? 'clean';
    },
  });

  it('refuses with the assets named, for the person and in the error details', async () => {
    const scan = scanAnswering({ [`${satSource.txid}:0`]: has({ inscriptionIds: [OTHER], runeNames: ['UNCOMMON•GOODS'] }) });
    const err = await checkActionInputs(scan, [satSource]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InscribeInputError);
    if (!(err instanceof InscribeInputError)) throw new Error('expected the error');
    expect(err.code).toBe('action-input-carries-assets');
    expect(err.userMessage).toBe('The coin holding the chosen sat also carries Inscription cdcdcdcd…cdcdcdi0; Rune UNCOMMON•GOODS, amount unknown. Spending it would move or lose them, so it is not used.');
  });

  it('a scan that throws refuses as unchecked, never as clean', async () => {
    const scan = scanAnswering({ [`${satSource.txid}:0`]: new Error('ord down') });
    await expect(checkActionInputs(scan, [satSource])).rejects.toMatchObject({ code: 'action-input-unchecked' });
  });

  it('a parent coin without the parent is refused as not found', async () => {
    await expect(checkActionInputs(scanAnswering({}), [parent])).rejects.toMatchObject({ code: 'parent-not-found' });
  });

  it('clean coins pass, each with its verdict', async () => {
    await expect(checkActionInputs(scanAnswering({}), [satSource])).resolves.toEqual([{ ok: true }]);
  });
});
