/**
 * @test-kind unit
 * Real:   joinAssetNames, mentionOf, namedAssetOf
 * Faked:  the assets, written by hand
 * Proves: a sentence that names an inscription by its shortened id hands the page the full one next to it, and a
 *         sentence that names everything in full hands over nothing extra
 */
import { describe, expect, it } from '@jest/globals';

import { joinAssetNames, NAMED_ONE_BY_ONE_MAX } from './asset-names.js';
import { mentionOf, namedAssetOf } from './named-asset.js';

const id = (n: number) => `${n.toString(16).padStart(64, 'a')}i0`;
const inscription = (n: number) => ({ kind: 'inscription' as const, inscriptionId: id(n), number: n, sat: null });
const cat = { kind: 'cat' as const, catId: 'c'.repeat(64), number: 7, sat: null };

describe('a shortened id in a sentence', () => {
  it('comes with the full one, under the words of the sentence', () => {
    const told = joinAssetNames([mentionOf(inscription(1) as never), mentionOf(cat as never), mentionOf(inscription(2) as never)]);
    expect(told.text).toBe('Inscription aaaaaaaa…aaaaa1i0 and Cat #7 and Inscription aaaaaaaa…aaaaa2i0');
    expect(told.counts).toEqual([1, 2].map((n) => ({
      label: `Inscription aaaaaaaa…aaaaa${n}i0`, kind: 'inscription', complete: true,
      items: [{ kind: 'inscription', id: id(n), name: `Inscription ${id(n)}`, link: { kind: 'inscription', ref: id(n) } }],
    })));
    expect(told.counts.every((c) => told.text.includes(c.label))).toBe(true);
  });

  it('a name with the whole id brings nothing along', () => {
    const asset = namedAssetOf(inscription(1) as never);
    expect(joinAssetNames([{ name: asset.name, asset }]).counts).toEqual([]);
  });

  it('too many to name are one count with all of them', () => {
    const many = Array.from({ length: NAMED_ONE_BY_ONE_MAX + 1 }, (_, i) => mentionOf(inscription(i) as never));
    expect(joinAssetNames(many).counts.map((c) => [c.kind, c.items.length])).toEqual([['inscription', NAMED_ONE_BY_ONE_MAX + 1]]);
  });
});
