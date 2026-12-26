import { describe, expect, it } from '@jest/globals';

import type { InscribeBatchContent, InscribeContent } from '../inscribe/inscribe-mint-orchestrator';
import { INSCRIBE_CONTENT_PARTS, inscribeBatchContentId, inscribeContentId } from './inscribe-content-id';

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => new TextEncoder().encode(s);
const A = `${'a'.repeat(64)}i0`;
const B = `${'b'.repeat(64)}i0`;
const coin = { txid: 'c'.repeat(64), vout: 0, value: 1000, status: { confirmed: true } };

const base: InscribeContent = { source: { kind: 'file', body: text('hello'), contentType: 'text/plain' } };
type Entry = InscribeBatchContent['inscriptions'][number];
const entry: Entry = { source: base.source };
const batch: InscribeBatchContent = { mode: 'separate-outputs', inscriptions: [entry, { source: { kind: 'delegate', delegate: A } }] };

/** Another value for every option. The types keep the lists complete. */
const SINGLE: Required<InscribeContent> = {
  source: { kind: 'file', body: text('hellp'), contentType: 'text/plain' },
  envelopeFields: [{ tag: 9, value: bytes(1) }] as unknown as Required<InscribeContent>['envelopeFields'],
  note: 'n', contentEncoding: 'br', pointer: 1, metadata: bytes(1), metaprotocol: 'm', rune: 1n, properties: bytes(1), propertyEncoding: 'br',
  title: '', traits: [['a', 1]], gallery: [A],
  tip: { address: 'x', value: 1 }, minimalTagPush: true, recipient: 'x', compressProperties: true, compressBody: true, postageSats: 600,
  satTarget: { kind: 'in-funding', offset: 1 }, paddingUtxo: coin as Required<InscribeContent>['paddingUtxo'], commitFeeRatePerVbyte: 2,
};
const ENTRY: Required<Entry> = {
  source: SINGLE.source, contentEncoding: 'br', metadata: bytes(1), metaprotocol: 'm', title: '', traits: [['a', 1]], gallery: [A], rune: 1n, note: 'n', envelopeFields: SINGLE.envelopeFields,
  compressProperties: true, compressBody: true, destination: 'x', satpoint: coin as unknown as Required<Entry>['satpoint'],
};
const BATCH: Required<InscribeBatchContent> = {
  inscriptions: [entry], parents: [{ id: A }] as unknown as Required<InscribeBatchContent>['parents'], parentIds: [A],
  mode: 'shared-output', postageSats: 600, recipient: 'x', tip: { address: 'x', value: 1 }, commitFeeRatePerVbyte: 2, minimalTagPush: true,
};

describe('the id of what is inscribed', () => {
  it.each(Object.entries(SINGLE))('one inscription: %s', (name, value) => {
    const changes = inscribeContentId({ ...base, [name]: value }) !== inscribeContentId(base);
    expect(changes).toBe(INSCRIBE_CONTENT_PARTS.single[name as keyof InscribeContent]);
  });

  it.each(Object.entries(ENTRY))('an inscription of a batch: %s', (name, value) => {
    const changes = inscribeBatchContentId({ ...batch, inscriptions: [{ ...entry, [name]: value }, batch.inscriptions[1]] }) !== inscribeBatchContentId(batch);
    expect(changes).toBe(INSCRIBE_CONTENT_PARTS.entry[name as keyof Entry]);
  });

  it.each(Object.entries(BATCH))('a batch: %s', (name, value) => {
    const changes = inscribeBatchContentId({ ...batch, [name]: value }) !== inscribeBatchContentId(batch);
    expect(changes).toBe(INSCRIBE_CONTENT_PARTS.batch[name as keyof InscribeBatchContent]);
  });

  it('a field that is undefined counts as absent, an empty one does not', () => {
    expect(inscribeContentId({ ...base, title: undefined, traits: undefined })).toBe(inscribeContentId(base));
    expect(inscribeContentId({ ...base, metadata: bytes() })).not.toBe(inscribeContentId(base));
  });

  it('the order of inscriptions and of parents counts', () => {
    expect(inscribeBatchContentId({ ...batch, inscriptions: [...batch.inscriptions].reverse() })).not.toBe(inscribeBatchContentId(batch));
    expect(inscribeBatchContentId({ ...batch, parentIds: [A, B] })).not.toBe(inscribeBatchContentId({ ...batch, parentIds: [B, A] }));
  });

  it('the same thing given in another form has the same id', () => {
    const traits = [['a', 1], ['b', null]] as const;
    expect(inscribeContentId({ ...base, traits: new Map(traits) })).toBe(inscribeContentId({ ...base, traits }));
    expect(inscribeContentId({ ...base, gallery: [A] })).toBe(inscribeContentId({ ...base, gallery: [{ id: A }] }));
    expect(inscribeBatchContentId({ ...batch, parentIds: [A] })).toBe(inscribeBatchContentId({ ...batch, parents: BATCH.parents }));
    expect(inscribeBatchContentId({ ...batch, inscriptions: [entry] })).toBe(inscribeContentId(base));
  });

  it('text that moves from one field to the next changes the id', () => {
    const id = (title: string, note: string) => inscribeContentId({ ...base, title, note });
    expect(new Set([id('ab', 'c'), id('a', 'bc'), id('abc', ''), id('', 'abc')]).size).toBe(4);
    const trait = (name: string, value: string | number) => inscribeContentId({ ...base, traits: [[name, value]] });
    expect(new Set([trait('a', '1'), trait('a', 1), trait('a1', '')]).size).toBe(3);
  });

  it('refuses a value it could not tell apart', () => {
    expect(() => inscribeContentId({ ...base, metadata: new Date(0) as unknown as Uint8Array })).toThrow('plain data only');
  });
});
