/**
 * @test-kind unit
 * Real:   assetConsentRequest, previewMint, previewInscribe, CatUtxoRefusedError, assertActionInput,
 *         coinCardView, namedAssetLines
 * Faked:  the content scan and the coin read (ports)
 * Proves: wherever a sentence counts assets instead of naming them, the counted assets stand beside it, one list per
 *         count: as long as the number says, split by where they go, none missing and none twice; only a coin with more
 *         rare sats than the scan lists says "more than"; and a confirmation covers exactly the listed assets, also
 *         where the sentence reads the same for others. An inscription is named by its short id with the full one and its
 *         link beside the sentence, two that read the same are written in full, and an agent reads every id in full. What stays the wallet's own is told before the confirmation of
 *         what leaves, the same as after it
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { assetConsentRequest, consentItem, type AssetConsent, type AssetConsentItem, type AssetConsentRequestInput, type AssetDestination } from '../cat21-core/asset-consent.js';
import { assetConsentFactsOf } from '../cat21-core/asset-consent-facts.js';
import { agentMessageOf, type AssetKind, type NamedAsset, type ToldSentence } from '../cat21-core/asset-names.js';
import { catUtxoRefusal, CatUtxoRefusedError, normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContent } from '../cat21-core/cat-utxo-content.js';
import { previewInscribe } from '../cat21-core/inscribe.core.js';
import { previewMint } from '../cat21-core/mint.core.js';
import type { UtxoAssetDetail } from '../cat21-core/ports.js';
import { coinAssetLines, namedAssetLines } from '../cat21-fee/coin-card.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { assertActionInput, judgeActionInput } from './action-input-check.js';
import { InscribeInputError } from './inscribe-errors.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const PAYMENT = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const ORDINALS = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;
const TXID = 'a'.repeat(64);
const COIN = 60_000;

const idOf = (n: number) => n.toString(16).padStart(64, '0');
const inscriptionId = (n: number) => normalizeInscriptionId(`${idOf(n)}i0`);
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

const FEE: AssetDestination = { kind: 'fee', vout: null, script: null, address: null };
const RECIPIENT: AssetDestination = { kind: 'recipient', vout: 0, script: '5120' + 'ab'.repeat(32), address: FOREIGN };
const NAMES: Record<AssetKind, string> = { inscription: 'inscriptions', cat: 'cats', rune: 'runes', 'rare-sat': 'rare sats' };

const asset = (kind: AssetKind, n: number): NamedAsset => ({ kind, id: `${kind} ${n}`, name: `the ${kind} ${n}`, link: null });
const item = (kind: AssetKind, n: number, destination: AssetDestination): AssetConsentItem => ({ kind, id: `${kind} ${n}`, text: `the ${kind} ${n}`, link: null, destination });
const input = (over: Partial<AssetConsentRequestInput>): AssetConsentRequestInput => ({
  network: NETWORK, action: 'mint', role: 'funding', outpoint: `${TXID}:0`, reason: 'funding-assets', items: [], unchecked: null, moreRareSats: null, reinscription: null, ...over,
});

/** The number a count's words say, without the no-break spaces between its groups. */
const saidIn = (label: string) => Number(/\d{1,3}(?:\u00a0\d{3})*/.exec(label)?.[0].replace(/\u00a0/g, ''));
/** What each count of a sentence says and lists, after checking that the two agree. */
function listsOf(told: ToldSentence): Array<{ said: number; kind: AssetKind; ids: string[]; complete: boolean }> {
  return told.counts.map((c) => {
    expect(told.text).toContain(c.label);
    expect({ label: c.label, listed: c.items.length }).toEqual({ label: c.label, listed: saidIn(c.label) });
    expect(new Set(c.items.map((i) => i.id)).size).toBe(c.items.length);
    expect({ label: c.label, complete: !/^more than/i.test(c.label) }).toEqual({ label: c.label, complete: c.complete });
    return { said: saidIn(c.label), kind: c.kind, ids: c.items.map((i) => i.id), complete: c.complete };
  });
}

describe('a confirmation sentence carries the list of what it counts', () => {
  it('12 to the recipient and 11 as fee: two sentences, each with its own complete list, no asset in both and none missing', () => {
    const items = [...range(1, 12).map((n) => item('inscription', n, RECIPIENT)), ...range(13, 11).map((n) => item('inscription', n, FEE))];
    const r = assetConsentRequest(input({ items }));
    expect(r.statementDetails.map((s) => s.text)).toEqual(r.statements);
    const [toRecipient, asFee] = r.statementDetails;
    expect([toRecipient.text.includes('to the recipient'), asFee.text.includes('the miner as fee')]).toEqual([true, true]);
    expect([listsOf(toRecipient), listsOf(asFee)]).toEqual([
      [{ said: 12, kind: 'inscription', ids: range(1, 12).map((n) => `inscription ${n}`), complete: true }],
      [{ said: 11, kind: 'inscription', ids: range(13, 11).map((n) => `inscription ${n}`), complete: true }],
    ]);
  });

  it.each(Object.keys(NAMES) as AssetKind[])('%s: the number and the list come from the same assets, as items, in a reinscription and in unchecked content', (kind) => {
    const assets = range(1, 13).map((n) => asset(kind, n));
    const r = assetConsentRequest(input({
      items: range(1, 14).map((n) => item(kind, n, FEE)),
      reinscription: { items: assets, destination: RECIPIENT },
      unchecked: { destinations: [FEE], known: assets.slice(0, 11) },
    }));
    expect(r.statementDetails.flatMap(listsOf).map(({ said, kind: k, complete }) => ({ said, k, complete })).sort((a, b) => a.said - b.said)).toEqual([
      { said: 11, k: kind, complete: true }, { said: 13, k: kind, complete: true }, { said: 14, k: kind, complete: true },
    ]);
  });

  it('two kinds counted in one sentence: a list for each', () => {
    const r = assetConsentRequest(input({ reinscription: { items: [...range(1, 11).map((n) => asset('inscription', n)), ...range(1, 12).map((n) => asset('cat', n))], destination: RECIPIENT } }));
    expect(listsOf(r.statementDetails[0]).map(({ said, kind }) => [said, kind])).toEqual([[11, 'inscription'], [12, 'cat']]);
  });

  it('more rare sats than the scan lists: the list is marked as not complete', () => {
    const r = assetConsentRequest(input({ moreRareSats: { items: range(1, 1_000).map((n) => asset('rare-sat', n)), destinations: [FEE] } }));
    expect(listsOf(r.statementDetails[0])).toEqual([{ said: 1_000, kind: 'rare-sat', ids: range(1, 1_000).map((n) => `rare-sat ${n}`), complete: false }]);
  });

  it('named one by one: nothing is counted', () => {
    const r = assetConsentRequest(input({ items: range(1, 10).map((n) => item('inscription', n, FEE)) }));
    expect(r.statementDetails.map((s) => s.counts)).toEqual(Array(10).fill([]));
  });
});

describe('a cat without a number inside a sentence to confirm', () => {
  const named = (name: string): NamedAsset => ({ kind: 'cat', id: 'd'.repeat(64), name, link: null });
  const toConfirm: [string, (cat: NamedAsset) => Partial<AssetConsentRequestInput>][] = [
    ['it goes to the miner', (cat) => ({ items: [{ ...item('cat', 0, FEE), id: cat.id, text: cat.name }] })],
    ['it goes to the recipient', (cat) => ({ items: [{ ...item('cat', 0, RECIPIENT), id: cat.id, text: cat.name }] })],
    ['it was read on a coin of a transfer, the rest was not', (cat) => ({ action: 'transfer', unchecked: { destinations: [RECIPIENT], known: [cat], moved: [] } })],
    ['the index does not say where on the coin it sits', (cat) => ({ unchecked: { destinations: [FEE], known: [cat] } })],
    ['the same on a coin nothing new goes onto', (cat) => ({ unchecked: { destinations: [FEE], known: [cat], nothingLandsHere: true } })],
  ];
  it.each(toConfirm)('%s: written small, while a numbered cat keeps its capital', (_, of) => {
    const said = (name: string) => assetConsentRequest(input(of(named(name)))).statements.map((s) => s.replace(/\u00a0/g, ' ')).join(' ');
    const sentence = said('Cat #7');
    expect(sentence).toMatch(/ (that|carries) Cat #7\b/);
    expect(said('A cat whose number is not known')).toBe(sentence.replace('Cat #7', 'a cat whose number is not known'));
    expect(said('A cat on sat 42')).toBe(sentence.replace('Cat #7', 'a cat on sat 42'));
  });
});

describe('an inscription inside a sentence to confirm', () => {
  const ID = normalizeInscriptionId('6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0');
  /** The same first and last eight characters as `ID`. */
  const TWIN = normalizeInscriptionId('6fb976ab00000000000000000000000000000000000000000000000000442799i0');
  const OTHER = normalizeInscriptionId('521f8eccffa4c41a3a7728dd012ea5a4a02feed81f41159231251ecf1e5c79dai0');
  const inscription = (id: string): NamedAsset => ({ kind: 'inscription', id, name: `Inscription ${id}`, link: { kind: 'inscription', ref: id } });
  const leaving = (id: string, destination: AssetDestination, carrying?: 'cat'): AssetConsentItem => consentItem(inscription(id), destination, carrying);
  const unchecked = (known: NamedAsset[], over: Partial<NonNullable<AssetConsentRequestInput['unchecked']>> = {}) => ({ unchecked: { destinations: [RECIPIENT], known, ...over } });
  const spaced = (text: string) => text.replace(/\u00a0/g, ' ');

  it.each<[string, Partial<AssetConsentRequestInput>, string]>([
    ['as fee', { items: [leaving(ID, FEE)] }, 'I know that Inscription 6fb976ab…442799i0 goes to the miner as fee and is lost.'],
    ['to someone else', { items: [leaving(ID, RECIPIENT)] }, `I know that Inscription 6fb976ab…442799i0 goes to the recipient (${FOREIGN}).`],
    ['under a new cat', { items: [leaving(ID, RECIPIENT, 'cat')] }, `I know that Inscription 6fb976ab…442799i0 goes to the recipient (${FOREIGN}), together with the new cat on its sat.`],
    ['under a new inscription', { reinscription: { items: [inscription(ID)], destination: RECIPIENT } }, `I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription 6fb976ab…442799i0, and both go to the recipient (${FOREIGN}).`],
    ['on an unknown sat', unchecked([inscription(ID)], { onlyPlaceUnknown: true }), `I know that this coin carries Inscription 6fb976ab…442799i0, but not on which of its sats, so the new cat may go onto it, and it goes to the recipient (${FOREIGN}).`],
    ['on a coin where nothing lands', unchecked([inscription(ID)], { nothingLandsHere: true, onlyPlaceUnknown: true }), `I know that this coin carries Inscription 6fb976ab…442799i0, but not on which of its sats, and that it can go to the recipient (${FOREIGN}).`],
    ['on a cat coin read in part', { action: 'transfer', ...unchecked([inscription(ID)], { moved: [asset('cat', 1)] }) }, `I know that this coin carries Inscription 6fb976ab…442799i0, that the rest of its contents could not be checked, and that all of it goes to the recipient (${FOREIGN}).`],
  ])('%s: the short id in the sentence, the full one with its link beside it, an agent reads the full one', (_, over, sentence) => {
    const request = assetConsentRequest(input(over));
    expect(request.statements.map(spaced)).toEqual([sentence]);
    expect(request.statementDetails.map((s) => s.counts.map((c) => ({ ...c, label: spaced(c.label) }))))
      .toEqual([[{ label: 'Inscription 6fb976ab…442799i0', kind: 'inscription', items: [inscription(ID)], complete: true }]]);
    expect(request.statementDetails.every((s) => s.counts.every((c) => s.text.includes(c.label)))).toBe(true);
    expect(spaced(agentMessageOf({ userMessage: '', stale: false, requests: [request] })).split('What has to be confirmed: ')[1])
      .toBe(sentence.replace('6fb976ab…442799i0', ID));
  });

  it.each<[string, Partial<AssetConsentRequestInput>]>([
    ['in one sentence', { reinscription: { items: [ID, TWIN, OTHER].map(inscription), destination: RECIPIENT } }],
    ['one sentence each, to one place', { items: [ID, TWIN, OTHER].map((id) => leaving(id, RECIPIENT)) }],
    ['in the sentence of a reinscription and in one of its own', { reinscription: { items: [ID, OTHER].map(inscription), destination: RECIPIENT }, items: [leaving(TWIN, FEE)] }],
    ['in one of its own and in the one about an unknown sat', { items: [leaving(ID, FEE)], ...unchecked([TWIN, OTHER].map(inscription)) }],
    ['in the sentence of a reinscription and in the one about an unknown sat', { reinscription: { items: [inscription(ID)], destination: RECIPIENT }, ...unchecked([TWIN, OTHER].map(inscription)) }],
    ['one sentence each, to different places', { items: [leaving(ID, RECIPIENT), leaving(TWIN, FEE), leaving(OTHER, FEE)] }],
  ])('two that read the same when shortened, %s: both in full, a third one short', (_, over) => {
    const { statements, statementDetails } = assetConsentRequest(input(over));
    const text = statements.join(' ');
    expect([ID, TWIN, OTHER].map((id) => text.includes(id))).toEqual([true, true, false]);
    expect(text).toContain('521f8ecc…5c79dai0');
    expect(statementDetails.flatMap((s) => s.counts.flatMap((c) => c.items.map((i) => i.id)))).toEqual([OTHER]);
  });

  it('two that read the same when shortened have different tokens', () => {
    const [one, two] = [ID, TWIN].map((id) => assetConsentRequest(input({ items: [leaving(id, FEE)] })));
    expect([one.statements[0] === two.statements[0], one.token === two.token]).toEqual([true, false]);
  });

  it('an agent reads every full id where a sentence names several, and a count stays a count', () => {
    const several = assetConsentRequest(input({ reinscription: { items: [inscription(OTHER), inscription(ID)], destination: RECIPIENT } }));
    const many = assetConsentRequest(input({ items: range(1, 11).map((n) => leaving(inscriptionId(n), FEE)) }));
    const told = spaced(agentMessageOf({ userMessage: '', stale: false, requests: [several, many] }));
    expect(told).toContain(`already carries Inscription ${OTHER} and Inscription ${ID}, and all go`);
    expect(told).toContain('I know that 11 inscriptions on this coin go to the miner as fee and are lost.');
  });
});

describe('the token covers every asset, also where the sentences read the same', () => {
  const assets = range(1, 12).map((n) => asset('inscription', n));
  const swapped = [...assets.slice(0, 11), asset('inscription', 99)];
  const cats = (second: string) => ['1', second].map((c) => ({ ...item('cat', 0, FEE), id: c.repeat(64), text: 'A cat whose number is not known' }));
  it.each<[string, Partial<AssetConsentRequestInput>, Partial<AssetConsentRequestInput>]>([
    ['items', { items: assets.map((a) => ({ ...item(a.kind, 0, FEE), id: a.id, text: a.name })) }, { items: swapped.map((a) => ({ ...item(a.kind, 0, FEE), id: a.id, text: a.name })) }],
    ['a reinscription', { reinscription: { items: assets, destination: RECIPIENT } }, { reinscription: { items: swapped, destination: RECIPIENT } }],
    ['unchecked content', { unchecked: { destinations: [FEE], known: assets } }, { unchecked: { destinations: [FEE], known: swapped } }],
    ['rare sats beyond the list', { moreRareSats: { items: assets, destinations: [FEE] } }, { moreRareSats: { items: swapped, destinations: [FEE] } }],
    ['two cats without a number', { items: cats('2') }, { items: cats('3') }],
  ])('%s: one exchanged for another', (_name, before, after) => {
    const [a, b] = [assetConsentRequest(input(before)), assetConsentRequest(input(after))];
    expect(b.statements).toEqual(a.statements);
    expect(b.token).not.toBe(a.token);
  });
});

const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const inscriptionsAt = (from: number, count: number, offset: (i: number) => number | null): CatUtxoAsset[] =>
  range(from, count).map((n, i) => {
    const at = offset(i);
    return { kind: 'inscription', inscriptionId: inscriptionId(n), number: n, satpoint: at === null ? null : `${TXID}:0:${at}`, sat: null };
  });
const idsIn = (assets: CatUtxoAsset[]) => assets.map((a) => (a.kind === 'inscription' ? a.inscriptionId : a.catId));

describe('the previews carry the lists to the page', () => {
  const scanned = (assets: CatUtxoAsset[]): UtxoAssetDetail => ({ ...NOTHING, inscriptionIds: assets.flatMap((a) => (a.kind === 'inscription' ? [a.inscriptionId] : [])) });
  const portsFor = (assets: CatUtxoAsset[]) => ({
    utxos: { spendableUtxos: async () => [{ txid: TXID, vout: 0, value: COIN }] },
    scan: { classify: async () => ({ verdict: 'has-assets' as const, assets: scanned(assets) }) },
    catUtxoContent: { inspectCatUtxo: async (): Promise<CatUtxoContent> => ({ indexed: true, assets, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }) },
  });
  const common = (recipientAddress: string, assets: CatUtxoAsset[], assetConsents: AssetConsent[]) => ({
    assetConsents,
    walletType: KnownOrdinalWalletType.xpub, network: NETWORK, paymentPublicKey: PUB, paymentAddress: PAYMENT, recipientAddress, ownAddresses: [ORDINALS], feeRatePerVbyte: 10,
    fundingTopology: 'separate-payment-address' as const,
    // A coin that carries this many assets is only ever spent by an explicit pick.
    selectedFundingUtxo: { txid: TXID, vout: 0, value: COIN, bucket: 'assets' as const, assets: scanned(assets) },
  });
  const preview = {
    mint: (to: string, assets: CatUtxoAsset[], consents: AssetConsent[] = []) => previewMint(common(to, assets, consents), portsFor(assets)),
    inscribe: (to: string, assets: CatUtxoAsset[], consents: AssetConsent[] = []) => previewInscribe({ ...common(to, assets, consents), body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600 }, portsFor(assets)),
  };
  const onLanding = inscriptionsAt(1, 12, () => 0);
  /** The coin's last sats: the miner gets them. */
  const inFee = inscriptionsAt(13, 11, (i) => COIN - 1 - i);

  it.each(['mint', 'inscribe'] as const)('%s to someone else: the refusal and the confirmations list 12 on the landing sat apart from 11 in the fee', async (action) => {
    const r = await preview[action](FOREIGN, [...onLanding, ...inFee]);
    const refusal = r.refusal!;
    expect(listsOf({ text: refusal.userMessage, counts: refusal.userMessageCounts }).map((l) => l.ids)).toEqual([idsIn(onLanding), idsIn(inFee)]);
    const lists = r.simulation.assetConsentRequests.flatMap((q) => q.statementDetails).flatMap(listsOf).map((l) => [...l.ids].sort());
    expect(lists.sort((a, b) => a[0].localeCompare(b[0]))).toEqual([[...idsIn(onLanding)].sort(), [...idsIn(inFee)].sort()]);
  });

  it.each(['mint', 'inscribe'] as const)('%s home: the information line lists the 12 it counts, once', async (action) => {
    const { simulation } = await preview[action](ORDINALS, onLanding);
    expect(simulation.landingInfoDetails.map((d) => d.text)).toEqual(simulation.landingInfo);
    expect(simulation.landingInfoDetails.map(listsOf).map((lists) => lists.map((l) => l.ids))).toEqual([[idsIn(onLanding)]]);
  });

  it.each(['mint', 'inscribe'] as const)('%s home, with 11 of the coin in the fee: the 12 that stay are told before the confirmation and after it, the 11 are asked', async (action) => {
    const coin = [...onLanding, ...inFee];
    const before = await preview[action](ORDINALS, coin);
    const requests = before.simulation.assetConsentRequests;
    const after = await preview[action](ORDINALS, coin, requests.map((q) => ({ token: q.token })));
    const told = (r: typeof before) => ({ refused: r.refusal !== null, picked: r.simulation.fundingUtxo !== null, stays: r.simulation.landingInfoDetails.map(listsOf).map((lists) => lists.map((l) => l.ids)), lines: r.simulation.landingInfo });
    const lines = before.simulation.landingInfo;
    expect(lines).toHaveLength(1);
    expect(told(before)).toEqual({ refused: true, picked: false, stays: [[idsIn(onLanding)]], lines });
    expect(told(after)).toEqual({ refused: false, picked: true, stays: [[idsIn(onLanding)]], lines });
    // The same assets, so the same request and the same token.
    expect(after.simulation.assetConsentRequests).toEqual(requests);
    expect(requests.flatMap((q) => q.statementDetails).flatMap(listsOf).map((l) => [...l.ids].sort())).toEqual([[...idsIn(inFee)].sort()]);
    // An agent gets the same lines with the refusal.
    expect(assetConsentFactsOf(before.refusal)).toMatchObject({ requests, landingInfo: lines, landingInfoDetails: before.simulation.landingInfoDetails });
  });

  it.each(['mint', 'inscribe'] as const)('%s from a coin whose 12 inscriptions have no position: the refusal lists them', async (action) => {
    const unplaced = inscriptionsAt(1, 12, () => null);
    const { refusal } = await preview[action](FOREIGN, unplaced);
    expect(listsOf({ text: refusal!.userMessage, counts: refusal!.userMessageCounts }).map((l) => l.ids)).toEqual([idsIn(unplaced)]);
  });
});

describe('a refused coin lists what its sentence counts', () => {
  const cat: CatUtxoAsset = { kind: 'cat', catId: parseCatId('f'.repeat(64)), number: 7, satpoint: `${TXID}:0:0`, sat: null };
  const content = (over: Partial<CatUtxoContent>): CatUtxoContent => ({ indexed: true, assets: [cat], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, ...over });
  const refused = (c: CatUtxoContent) => {
    const err = new CatUtxoRefusedError(`${TXID}:0`, catUtxoRefusal(c)!);
    return listsOf({ text: err.userMessage, counts: err.userMessageCounts });
  };

  it('a cat coin: 12 other inscriptions, 12 other cats, 12 runes, 12 without a position', () => {
    const elsewhere = inscriptionsAt(1, 12, (i) => 100 + i);
    const cats = range(1, 12).map((n): CatUtxoAsset => ({ kind: 'cat', catId: parseCatId(idOf(n)), number: null, satpoint: `${TXID}:0:${100 + n}`, sat: null }));
    const runeNames = range(1, 12).map((n) => `RUNE${n}`);
    const unplaced = inscriptionsAt(1, 12, () => null);
    expect([
      refused(content({ assets: [cat, ...elsewhere] })), refused(content({ assets: [cat, ...cats] })), refused(content({ runeNames })), refused(content({ assets: [cat, ...unplaced] })),
    ].map((lists) => lists.map((l) => l.ids))).toEqual([[idsIn(elsewhere)], [idsIn(cats)], [runeNames], [idsIn(unplaced)]]);
  });

  const rareSats = (n: number) => range(1, n).map((i) => ({ sat: String(5_000_000_000 * i), offset: i, block: i, kind: 'uncommon' as const }));
  const MANY: UtxoAssetDetail = {
    ...NOTHING, inscriptionIds: range(1, 12).map(inscriptionId), runeNames: range(1, 13).map((n) => `RUNE${n}`),
    catIds: range(1, 14).map((n) => parseCatId(idOf(n))), cats: range(1, 14).map((n) => ({ catId: parseCatId(idOf(n)), number: n < 4 ? n : null, sat: null })),
    // The first sat is rare in two ways: one sat, counted and listed once.
    rareSats: [...rareSats(15), { ...rareSats(1)[0], kind: 'palindrome-2d' }],
  };

  it('a coin spent for its own sake: one list per kind; a coin with more rare sats than listed is marked', () => {
    const refusalFor = (assets: UtxoAssetDetail) => {
      const expected = { role: 'padding' as const, txid: TXID, vout: 0, offset: -1 };
      try {
        assertActionInput(expected, judgeActionInput(expected, { verdict: 'has-assets', assets }));
      } catch (err) {
        if (err instanceof InscribeInputError) return listsOf({ text: err.userMessage, counts: err.userMessageCounts }).map(({ said, kind, complete }) => [said, kind, complete]);
        throw err;
      }
      throw new Error('not refused');
    };
    expect(refusalFor(MANY).sort()).toEqual([[12, 'inscription', true], [13, 'rune', true], [14, 'cat', true], [15, 'rare-sat', true]]);
    expect(refusalFor({ ...NOTHING, rareSats: rareSats(3), moreRareSats: true })).toEqual([[3, 'rare-sat', false]]);
  });

  it('the coin card lists as many lines as its line counts', () => {
    expect(coinAssetLines(MANY).map((l) => [saidIn(l.text), l.items?.length])).toEqual(coinAssetLines(MANY).map((l) => [saidIn(l.text), saidIn(l.text)]));
    expect(coinAssetLines(MANY).map((l) => l.items?.length).sort()).toEqual([12, 13, 14, 15]);
  });
});

it('namedAssetLines: the listed assets in the form and with the links of the coin card', () => {
  const id = inscriptionId(1);
  const lines = namedAssetLines([
    { kind: 'inscription', id, name: `Inscription ${id}`, link: { kind: 'inscription', ref: id } },
    { kind: 'cat', id: 'c'.repeat(64), name: 'Cat #7', link: { kind: 'cat', ref: '7' } },
    { kind: 'cat', id: 'd'.repeat(64), name: 'A cat whose number is not known', link: null },
    { kind: 'rare-sat', id: '5000000000', name: 'the uncommon sat from block 1', link: { kind: 'sat', ref: '5000000000' } },
  ]);
  const [card] = coinAssetLines({ ...NOTHING, inscriptionIds: [id] });
  expect(lines[0]).toEqual(card);
  expect(lines.map((l) => [l.text.replace(/\u00a0/g, ' '), l.href !== null, l.title?.replace(/\u00a0/g, ' ') ?? null]).slice(1)).toEqual([
    ['Cat #7', true, null],
    ['A cat whose number is not known', false, `The cat minted in ${'d'.repeat(64)}`],
    ['Uncommon sat from block 1', true, 'Sat 5000000000'],
  ]);
});
