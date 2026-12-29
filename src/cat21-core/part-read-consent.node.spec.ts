/**
 * @test-kind unit
 * Real:   simulateTransfer, acceptBid, the rules and the consent request of a
 *         cat's coin, the built transfer and bid PSBTs, asset-consent.ts
 * Faked:  the coin's content (CatUtxoContentPort), funding coins, the seller's
 *         wallet and the broadcast
 * Proves: on a coin the indexes read only in part, everything read beside what
 *         the action moves is named in the sentence to confirm and bound by its
 *         token, for a transfer and an accepted bid: another rune, another cat,
 *         a changed amount, more rare sats than are listed, and whether the cat
 *         itself was read each ask again. "The cat may not be on it" is said
 *         only while the cat was not read, "all of it goes" only when nothing
 *         of the coin comes back. With nothing read, the sentence stays the one
 *         for contents that could not be checked. The line above the checkbox
 *         speaks of what is named below as soon as anything was read, also
 *         when that is only the cat.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../format/short-id.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';
import { Network } from '../network.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { acceptBid } from './accept-bid.core.js';
import type { AssetConsent } from './asset-consent.js';
import { CatUtxoRefusedError, normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContent } from './cat-utxo-content.js';
import { simulateTransfer } from './transfer.core.js';
import { partContents } from './unanswered-read.js';

const KEY = (byte: number) => secp256k1.getPublicKey(new Uint8Array(32).fill(byte), true);
const TAPROOT = (byte: number) => btc.p2tr(KEY(byte).slice(1), undefined, btc.NETWORK).address!;
const SEGWIT = (byte: number) => btc.p2wpkh(KEY(byte), btc.NETWORK).address!;
const OWNER = 2;
const OTHER = 1;

const COIN = { txid: 'a'.repeat(64), vout: 0, value: 9_000 };
const CAT = parseCatId('a'.repeat(64));
const cat = (id: string, number: number, offset = 0): CatUtxoAsset => ({ kind: 'cat', catId: parseCatId(id), number, satpoint: `${COIN.txid}:0:${offset}`, sat: null });
const THE_CAT = cat(CAT, 1);
const CAT_2 = cat('b'.repeat(64), 2, 100);
const INSCRIPTION = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const AN_INSCRIPTION: CatUtxoAsset = { kind: 'inscription', inscriptionId: INSCRIPTION, number: 7, satpoint: `${COIN.txid}:0:0`, sat: null };
const rare = (offset: number, block: number) => ({ sat: String(1_000_000 + offset), offset, block, kind: 'uncommon' as const });
const runes = (...of: [string, string][]): Partial<CatUtxoContent> => ({
  runeNames: of.map(([name]) => name),
  runeBalances: Object.fromEntries(of.map(([name, amount]) => [name, { amount, divisibility: 0, symbol: '¤' }])),
});
const GOODS = ['UNCOMMON•GOODS', '2500'] as [string, string];

/** What both indexes answered, one of them behind. */
const partly = (over: Partial<CatUtxoContent> = {}): CatUtxoContent => ({
  indexed: false, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, valueSats: COIN.value, ...over,
});

/** The refusal of the action on a coin with this content, or 'done' when it goes through. */
type Ask = (content: CatUtxoContent | Error, given?: AssetConsent[]) => Promise<CatUtxoRefusedError | 'done'>;
const portOf = (read: CatUtxoContent | Error) => ({
  inspectCatUtxo: async () => {
    if (read instanceof Error) throw read;
    return read;
  },
});
const outcomeOf = (action: Promise<unknown>) => action.then(() => 'done' as const, (e: unknown) => {
  if (e instanceof CatUtxoRefusedError) return e;
  throw e;
});

const transferTo = (targetPostageSats?: number): Ask => (content, assetConsents) => outcomeOf(simulateTransfer({
  walletType: KnownOrdinalWalletType.cat21wallet,
  network: Network.Mainnet,
  ordinalsPublicKey: KEY(OWNER).slice(1),
  ordinalsAddress: TAPROOT(OWNER),
  paymentPublicKey: KEY(OWNER),
  paymentAddress: SEGWIT(OWNER),
  catUtxo: COIN,
  expectedCatId: CAT,
  recipientAddress: TAPROOT(OTHER),
  feeRatePerVbyte: 10,
  targetPostageSats,
  assetConsents,
}, {
  utxos: { spendableUtxos: async () => [{ txid: 'f'.repeat(64), vout: 0, value: 100_000 }] },
  scan: { classify: async () => 'clean' as const },
  catUtxoContent: portOf(content),
}));

function bid(): Uint8Array {
  const { psbt } = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { ...COIN, scriptPubKey: btc.p2tr(KEY(OWNER).slice(1), undefined, btc.NETWORK).script },
    buyerInputs: [prepareBidBuyerInput({
      utxo: { txid: 'b'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
      paymentPublicKey: KEY(OTHER), paymentAddress: SEGWIT(OTHER), isSimulation: false, network: Network.Mainnet,
    })],
    destinations: { buyerReceiveAddress: TAPROOT(OTHER), sellerPaymentAddress: SEGWIT(OWNER), buyerChangeAddress: SEGWIT(OTHER) },
    priceSats: 21_000,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(psbt);
  tx.signIdx(new Uint8Array(32).fill(OTHER), 1);
  return tx.toPSBT();
}

/** 'done' once the seller's wallet is asked to sign. */
const accept: Ask = async (content, assetConsents) => {
  let isAsked = false;
  const outcome = await acceptBid({
    walletType: KnownOrdinalWalletType.xpub,
    network: Network.Mainnet,
    ordinalsAddress: TAPROOT(OWNER),
    ordinalsPublicKey: hex.encode(KEY(OWNER).slice(1)),
    bidPsbt: bid(),
    expectedSellerUtxo: { txid: COIN.txid, vout: COIN.vout },
    expectedCatIds: [CAT],
    expectedInscriptionIds: [],
    floorPriceSats: 21_000,
    expectedSellerPaymentAddress: toPaymentAddress(SEGWIT(OWNER)),
    assetConsents,
  }, {
    catUtxoContent: portOf(content),
    broadcast: { broadcast: async () => { throw new Error('nothing is sent here'); } },
    onWalletAsked: () => { isAsked = true; },
    promptForSignedPsbt: async () => { throw new Error('the seller closed the wallet'); },
  }).then(() => null, (e: unknown) => e);
  if (outcome instanceof CatUtxoRefusedError) return outcome;
  if (isAsked) return 'done';
  throw outcome;
};

/** The one sentence to confirm, and its token. */
async function asked(ask: Ask, content: CatUtxoContent | Error, given?: AssetConsent[]) {
  const refused = await ask(content, given);
  if (refused === 'done' || !refused.consentRequest) throw new Error('nothing was asked');
  const { statements, token, statementDetails, moreRareSats, items } = refused.consentRequest;
  return { statements, token, counts: statementDetails.flatMap((s) => s.counts), moreRareSats, items, refused };
}

const TO = { transfer: `the recipient (${TAPROOT(OTHER)})`, accept: `the buyer (${TAPROOT(OTHER)})` };
const ACTIONS: ['transfer' | 'accept', Ask][] = [['transfer', transferTo()], ['accept', accept]];
const MORE_TO_READ = nb('Not everything on this coin could be read, so there may be more on it than is named below. Try again in a moment, or confirm below.');

describe.each(ACTIONS)('%s: a coin read only in part', (action, ask) => {
  const mayNotBeOnIt = action === 'transfer' ? ' so the cat may not be on it,' : '';

  it.each<[string, Partial<CatUtxoContent>, string]>([
    ['a rune', runes(GOODS), 'Rune UNCOMMON•GOODS 2500 ¤'],
    ['a rune and another cat', { ...runes(GOODS), assets: [CAT_2] }, 'Rune UNCOMMON•GOODS 2500 ¤ and Cat #2'],
    ['an inscription', { assets: [AN_INSCRIPTION] }, `Inscription ${shortenIdentifier(INSCRIPTION)}`],
    ['a rare sat', { rareSats: [rare(5, 51)] }, 'the uncommon sat from block 51'],
    ['more rare sats than are listed', { rareSats: [rare(5, 51), rare(6, 52)], moreRareSats: true }, 'more than 2 rare sats'],
    ['a rune, another cat and more rare sats than are listed', { ...runes(GOODS), assets: [CAT_2], rareSats: [rare(5, 51), rare(6, 52)], moreRareSats: true },
      'Rune UNCOMMON•GOODS 2500 ¤, Cat #2 and more than 2 rare sats'],
  ])('%s was read: the sentence names it, says that there may be more, and confirmed it goes on', async (_, read, named) => {
    const catUnread = await asked(ask, partly(read));
    const catRead = await asked(ask, partly({ ...read, assets: [THE_CAT, ...(read.assets ?? [])] }));
    const sentence = (middle: string) => [nb(`I know that this coin carries ${named}, that the rest of its contents could not be checked,${middle} and that all of it goes to ${TO[action]}.`)];
    expect([catUnread.statements, catRead.statements]).toEqual([sentence(mayNotBeOnIt), sentence('')]);
    expect([catUnread.refused.userMessage, catUnread.refused.consentRequest?.unchecked?.unanswered]).toEqual([MORE_TO_READ, undefined]);
    expect(await ask(partly(read), [{ token: catUnread.token }])).toBe('done');
  });

  it('more rare sats than are listed are one open count, in this sentence only', async () => {
    const { counts, moreRareSats, items } = await asked(ask, partly({ rareSats: [rare(5, 51), rare(6, 52)], moreRareSats: true }));
    expect({ counts: counts.map((c) => [c.kind, c.items.map((i) => i.id), c.complete]), moreRareSats, items }).toEqual({ counts: [['rare-sat', ['1000005', '1000006'], false]], moreRareSats: null, items: [] });
  });

  it('nothing was read: the sentence for contents that could not be checked', async () => {
    const { statements, refused } = await asked(ask, partly());
    expect({ statements, userMessage: refused.userMessage }).toEqual({
      statements: [nb(`I know that the contents of this coin could not be checked,${mayNotBeOnIt} and whatever is on it goes to ${TO[action]}.`)],
      userMessage: 'The content of this coin is not known yet, so we cannot say what is on it. Try again once the indexes have caught up, or confirm below.',
    });
  });

  it('only the cat was read: nothing says that it may not be on the coin', async () => {
    expect((await asked(ask, partly({ assets: [THE_CAT] }))).statements)
      .toEqual([nb(`I know that the contents of this coin could not be checked, and whatever is on it goes to ${TO[action]}.`)]);
  });

  it.each<[string, (read: CatUtxoContent) => CatUtxoContent | Error]>([
    ['an index is behind', (read) => read],
    ['an index did not answer', (read) => {
      const err = new Error('no answer');
      partContents.keep(err, `${COIN.txid}:${COIN.vout}`, read);
      return err;
    }],
  ])('%s and only the cat was read: the line above the checkbox does not say that nothing is known', async (_, answered) => {
    const { refused } = await asked(ask, answered(partly({ assets: [THE_CAT] })));
    expect({ line: refused.userMessage, moved: refused.consentRequest?.unchecked?.moved?.map((a) => a.name) }).toEqual({ line: MORE_TO_READ, moved: ['Cat #1'] });
  });

  const GOODS_READ = partly(runes(GOODS));
  it.each<[string, CatUtxoContent, CatUtxoContent]>([
    ['nothing, then a rune', partly(), GOODS_READ],
    ['a rune, then another one beside it', GOODS_READ, partly(runes(GOODS, ['DOG•GO•TO•THE•MOON', '1']))],
    ['a rune, then more of it', GOODS_READ, partly(runes(['UNCOMMON•GOODS', '2501']))],
    ['a rune, then another cat beside it', GOODS_READ, partly({ ...runes(GOODS), assets: [CAT_2] })],
    ['two rare sats, then more than are listed', partly({ rareSats: [rare(5, 51), rare(6, 52)] }), partly({ rareSats: [rare(5, 51), rare(6, 52)], moreRareSats: true })],
    ['nothing, then the cat', partly(), partly({ assets: [THE_CAT] })],
    ['the cat, then nothing', partly({ assets: [THE_CAT] }), partly()],
    ['a rune, then the cat beside it', GOODS_READ, partly({ ...runes(GOODS), assets: [THE_CAT] })],
    ['the cat and a rune, then only the rune', partly({ ...runes(GOODS), assets: [THE_CAT] }), GOODS_READ],
  ])('confirmed with %s: asked again', async (_, before, atClick) => {
    const { token } = await asked(ask, before);
    const again = await asked(ask, atClick, [{ token }]);
    expect({ code: again.refused.code, isNew: again.token !== token }).toEqual({ code: 'asset-consent-stale', isNew: true });
  });
});

it('a transfer that brings a part of the coin back does not say that all of it goes', async () => {
  const { statements } = await asked(transferTo(546), partly(runes(GOODS)));
  expect(statements).toEqual([nb(`I know that this coin carries Rune UNCOMMON•GOODS 2500 ¤, that the rest of its contents could not be checked, so the cat may not be on it, and that whatever of it leaves goes to ${TO.transfer}.`)]);
});
