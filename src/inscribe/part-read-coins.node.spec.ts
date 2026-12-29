/**
 * @test-kind unit
 * Real:   previewMint, readFundingLanding, readInscribeLeaving, inscribeConsentRequest,
 *         a built commit and reveal, the statements and the token
 * Faked:  the content scan's detail and the coin read (CatUtxoContentPort)
 * Proves: when a coin an inscribe or a mint spends could not be read to the
 *         end, what the scan or the unfinished read named on it is in the
 *         statements and bound by the token: on the funding coin its rare sats
 *         and what only the read found, on the coin of the chosen sat and on a
 *         padding coin its inscriptions, cats and rare sats as well. A rare sat
 *         that comes back asks nothing. The new inscription is never said to go
 *         onto a padding coin.
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../format/short-id.js';
import { parseCatId, normalizeInscriptionId, type CatUtxoContent, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { previewMint } from '../cat21-core/mint.core.js';
import type { UtxoAssetDetail } from '../cat21-core/ports.js';
import { partContents } from '../cat21-core/unanswered-read.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { inscribeConsentContext, inscribeConsentRequest, inscribeFlowOf, readInscribeLeaving } from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';
import { createInscribeTransactions } from './inscription.service.helper.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const key = (byte: number) => new Uint8Array(32).fill(byte);
const taproot = (byte: number) => btc.p2tr(schnorr.getPublicKey(key(byte)), undefined, scure, true);
const PUB = secp256k1.getPublicKey(key(2), true);
const PAYMENT = btc.p2wpkh(PUB, scure).address!;
const OWNER = taproot(3);
const FOREIGN = taproot(4).address!;

const X = 'e'.repeat(64);
const OUTPOINT = `${X}:0`;
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const CAT = { catId: parseCatId('b'.repeat(64)), number: 2, sat: null };
const rare = (offset: number, block: number) => ({ sat: String(5_000_000_000 + offset), offset, block, kind: 'uncommon' as const });

const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const EMPTY: CatUtxoContent = { indexed: false, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };
const GOODS = { runeNames: ['UNCOMMON•GOODS'], runeBalances: { 'UNCOMMON•GOODS': { amount: '2500', divisibility: 0, symbol: '¤' } } };

/** Both ways a read does not come to its end, with what it found. */
const UNFINISHED: [string, (found: Partial<CatUtxoContent>) => CatUtxoContentPort][] = [
  ['an index is behind', (found) => ({ inspectCatUtxo: async () => ({ ...EMPTY, ...found }) })],
  ['the read fails', (found) => ({ inspectCatUtxo: async (o) => { throw partContents.keep(new Error('no answer'), o, { ...EMPTY, ...found }); } })],
];

describe.each(UNFINISHED)('the coin paying for a mint, %s', (_, port) => {
  const VALUE = 60_000;
  const mint = async (scanned: Partial<UtxoAssetDetail>, found: Partial<CatUtxoContent> = {}) => {
    const { simulation } = await previewMint({
      walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: PAYMENT,
      recipientAddress: FOREIGN, ownAddresses: [], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address',
      selectedFundingUtxo: { txid: X, vout: 0, value: VALUE, bucket: 'assets', assets: { ...NOTHING, ...scanned } },
    }, {
      utxos: { spendableUtxos: async () => [{ txid: X, vout: 0, value: VALUE }] },
      scan: { classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, ...scanned } }) },
      catUtxoContent: port(found),
    });
    const [request] = simulation.assetConsentRequests;
    return { statements: request.statements, token: request.token };
  };
  const UNCHECKED = nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`);
  const runesOnly = { runeNames: ['DOG'] };
  const DOG = nb(`I know that Rune DOG (amount unknown) goes to the recipient (${FOREIGN}).`);

  it('a rare sat the scan named goes to the miner: said and bound; one that comes back asks nothing', async () => {
    const [without, lost, home] = [await mint(runesOnly), await mint({ ...runesOnly, rareSats: [rare(VALUE - 1, 51)] }), await mint({ ...runesOnly, rareSats: [rare(20_000, 51)] })];
    expect(lost.statements).toEqual([nb('I know that the uncommon sat from block 51 goes to the miner as fee and is lost.'), DOG, UNCHECKED]);
    expect(lost.token).not.toBe(without.token);
    expect(home).toEqual(without);
  });

  it('more rare sats than are listed: said and bound', async () => {
    const more = await mint({ ...runesOnly, rareSats: [rare(20_000, 51), rare(20_001, 52)], moreRareSats: true });
    expect(more.statements).toEqual([DOG, nb(`I know that this coin carries more than 2 rare sats, and whatever of them leaves goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`), UNCHECKED]);
    expect(more.token).not.toBe((await mint(runesOnly)).token);
  });

  it('what only the read found is said and bound as well', async () => {
    const found = await mint(runesOnly, { ...GOODS, assets: [{ kind: 'inscription', inscriptionId: INSC, number: null, satpoint: null, sat: null }] });
    expect(found.statements).toEqual([
      DOG,
      nb(`I know that Rune UNCOMMON•GOODS 2500 ¤ goes to the recipient (${FOREIGN}).`),
      nb(`I know that this coin carries Inscription ${shortenIdentifier(INSC)}, but not on which of its sats, so the new cat may go onto it, and it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`),
    ]);
  });
});

describe.each(UNFINISHED)('a coin an inscribe spends for its own sake, %s', (_, port) => {
  const CHOSEN = 5_000;
  const flow = inscribeFlowOf(createInscribeTransactions({
    paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
    paymentPublicKey: PUB, paymentAddress: PAYMENT, recipientAddress: FOREIGN,
    body: new TextEncoder().encode('onto a chosen sat'), contentType: 'text/plain', feeRatePerVbyte: 3, postageSats: 600,
    satSource: { txid: X, vout: 0, value: 20_000, scriptPubKey: OWNER.script, tapInternalKey: schnorr.getPublicKey(key(3)), address: OWNER.address!, offset: CHOSEN },
    network: NETWORK,
  }), NETWORK);
  const ctx = inscribeConsentContext({ action: 'inscribe', network: NETWORK, paymentAddress: PAYMENT, ownAddresses: [], spentCoinScripts: [OWNER.script], tipAddress: null });
  const request = async (role: 'sat-source' | 'padding', scanned: Partial<UtxoAssetDetail>, found: Partial<CatUtxoContent> = {}) => {
    const refusal = new InscribeInputError('action-input-carries-assets', 'carries more', 'The coin carries more.', { role, outpoint: OUTPOINT });
    const leaving = await readInscribeLeaving({ role, txid: X, vout: 0, offset: CHOSEN }, refusal, { ...NOTHING, ...scanned }, [], port(found));
    if (leaving instanceof InscribeInputError) throw leaving;
    const asked = inscribeConsentRequest(leaving, flow, ctx);
    if (asked === null || asked === 'underivable') throw new Error('nothing was asked');
    return asked;
  };
  const WHERE = `the recipient (${FOREIGN}) and the miner as fee, where it is lost`;

  it('the coin of the chosen sat: the inscription the scan named, and the rare sat that leaves', async () => {
    const asked = await request('sat-source', { inscriptionIds: [INSC], rareSats: [rare(CHOSEN + 10, 51)] });
    expect(asked.statements).toEqual([
      nb(`I know that the uncommon sat from block 51 goes to the recipient (${FOREIGN}).`),
      nb(`I know that this coin carries Inscription ${shortenIdentifier(INSC)}, but not on which of its sats, so the new inscription may go onto it, and it goes to ${WHERE}.`),
    ]);
  });

  it('a padding coin: the cat the scan named, without the new inscription going onto it', async () => {
    const asked = await request('padding', { catIds: [CAT.catId], cats: [CAT] });
    expect(asked.statements).toEqual([nb(`I know that this coin carries Cat #2, but not on which of its sats, and that it can go to the recipient (${FOREIGN}) and the miner as fee, where it would be lost.`)]);
  });

  it.each(['sat-source', 'padding'] as const)('%s: another inscription, or one only the read found, is another confirmation', async (role) => {
    const other = normalizeInscriptionId(`${'f'.repeat(64)}i0`);
    const tokens = [
      await request(role, { inscriptionIds: [INSC] }),
      await request(role, { inscriptionIds: [other] }),
      await request(role, { inscriptionIds: [INSC] }, { assets: [{ kind: 'inscription', inscriptionId: other, number: null, satpoint: null, sat: null }] }),
    ].map((r) => r.token);
    expect(new Set(tokens).size).toBe(3);
  });
});
