/**
 * @test-kind unit
 * Real:   rareSatGroupInSentence, previewMint, previewInscribe (funding coin and
 *         sat source), the information line, the statements, landingCovered
 * Faked:  the content scan and the coin read (ports)
 * Proves: a sat the scan lists once per kind it has is one sat in every
 *         sentence: the information line and a statement name it once with
 *         all its kinds, landingCovered holds it once; a sat chosen through
 *         the sat source is named in the information line the same way as
 *         the funding coin's landing sat.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, RareSatKind, RareSatOnCoin, UtxoAssetDetail } from '../cat21-core/ports.js';

import { previewMint, type MintCoreParams } from '../cat21-core/mint.core.js';
import { previewInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { rareSatGroupInSentence, shortenIdentifier } from '../cat21-fee/coin-card.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintPayment = btc.p2wpkh(PUB, scure).address!;
const tr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true);
const OWNER_PRIV = new Uint8Array(32).fill(0xcd);
const owner = btc.p2tr(schnorr.getPublicKey(OWNER_PRIV), undefined, scure, true);
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;

const X = 'a'.repeat(64);
const SRC = 'e'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const NBSP = / /g;
const plain = (t: string) => t.replace(NBSP, ' ');

const pal = (sat: string, offset: number, kind: RareSatKind): RareSatOnCoin => ({ sat, offset, block: 1, kind });
/** One sat, two palindrome kinds, as the scan lists it: one entry per kind. */
const TWO_KINDS = [pal('5000110005', 0, 'paliblock'), pal('5000110005', 0, 'palindrome-3d')];

const reading = (answers: Record<string, CatUtxoAsset[]>): CatUtxoContentPort => ({
  inspectCatUtxo: async (o) => ({ indexed: true, assets: answers[o] ?? [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false }),
});
const scanOf = (details: Record<string, Partial<UtxoAssetDetail>>): ContentScanPort => ({
  classify: async (o) => (details[o] ? { verdict: 'has-assets', assets: { ...NOTHING, ...details[o] } } : 'clean'),
});
const coinsOf = (...c: Array<[string, number]>) => ({ spendableUtxos: async () => c.map(([txid, value]) => ({ txid, vout: 0, value })) });
const mintParams = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: owner.address!, ownAddresses: [owner.address!], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', ...over,
});

describe('a sat with several kinds is one sat in every sentence', () => {
  it.each([
    ['two palindrome kinds', TWO_KINDS, 'the rare sat 5000110005 (Paliblock palindrome, 3D palindrome)'],
    ['a block rarity and a palindrome', [{ sat: '5000000000', block: 1, kind: 'uncommon' }, { sat: '5000000000', block: 1, kind: 'palindrome-2d' }], 'the uncommon sat from block 1, also a 2D palindrome'],
    ['a block rarity and two palindromes', [{ sat: '5000000000', block: 1, kind: 'uncommon' }, { sat: '5000000000', block: 1, kind: 'palindrome-2d' }, { sat: '5000000000', block: 1, kind: 'paliblock' }], 'the uncommon sat from block 1, also a 2D palindrome and a Paliblock palindrome'],
    ['one kind', [{ sat: '5000000000', block: 1, kind: 'uncommon' }], 'the uncommon sat from block 1'],
  ])('%s', (_name, entries, sentence) => {
    expect(plain(rareSatGroupInSentence(entries))).toBe(sentence);
  });

  it('mint onto it, home: one information line names the sat once; landingCovered holds it once', async () => {
    const ports = { utxos: coinsOf([X, 60_000]), scan: scanOf({ [`${X}:0`]: { rareSats: TWO_KINDS } }), catUtxoContent: reading({}) };
    const { simulation } = await previewMint(mintParams(), ports);
    expect({ info: simulation.landingInfo.map(plain), covered: simulation.fundingUtxo?.landingCovered?.rareSats, requests: simulation.assetConsentRequests }).toEqual({
      info: ['The new cat is minted on the rare sat 5000110005 (Paliblock palindrome, 3D palindrome). The rare sat is not lost: it stays yours and now carries the new cat.'],
      covered: ['5000110005'],
      requests: [],
    });
  });

  it('the same sat in the fee: one statement, not one per kind', async () => {
    const inFee = TWO_KINDS.map((r) => ({ ...r, offset: 14_454 }));
    const ports = { utxos: coinsOf([X, 15_000]), scan: scanOf({ [`${X}:0`]: { rareSats: inFee } }), catUtxoContent: reading({}) };
    const { simulation } = await previewMint(mintParams(), ports);
    expect(simulation.assetConsentRequests[0]?.statements.map(plain)).toEqual([
      'I know that the rare sat 5000110005 (Paliblock palindrome, 3D palindrome) goes to the miner as fee and is lost.',
    ]);
  });

  it('inscribe through the sat source onto a sat that carries an inscription and is a block-start sat: the information line names the rare sat too', async () => {
    const rare: RareSatOnCoin = { sat: '45000005000', offset: 5_000, block: 9, kind: 'uncommon' };
    const params: InscribeCoreParams = {
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr.address!, recipientAddress: owner.address!,
      ownAddresses: [owner.address!], body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3,
      network: NETWORK, fundingTopology: 'separate-payment-address',
      satSource: { txid: SRC, vout: 0, value: 20_000, scriptPubKey: owner.script, tapInternalKey: schnorr.getPublicKey(OWNER_PRIV), address: owner.address!, offset: 5_000 },
    };
    const inscription: CatUtxoAsset = { kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${SRC}:0:5000`, sat: null };
    const ports = {
      utxos: coinsOf([X, 60_000]),
      scan: scanOf({ [`${SRC}:0`]: { inscriptionIds: [INSC], rareSats: [rare], rareSat: { sat: rare.sat, block: 9, rarity: 'uncommon' } } }),
      catUtxoContent: reading({ [`${SRC}:0`]: [inscription] }),
    };
    const { simulation } = await previewInscribe(params, ports);
    expect(simulation.landingInfo.map(plain)).toEqual([
      `The new inscription is inscribed on a sat that already carries Inscription ${shortenIdentifier(INSC)}, which is also the uncommon sat from block 9. Both stay yours.`,
    ]);
  });

  describe('the rare sat a sat source was chosen for', () => {
    const rare: RareSatOnCoin = { sat: '45000005000', offset: 5_000, block: 9, kind: 'uncommon' };
    const satSourceParams = (recipient: string): InscribeCoreParams => ({
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr.address!, recipientAddress: recipient,
      ownAddresses: [owner.address!], body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3,
      network: NETWORK, fundingTopology: 'separate-payment-address',
      satSource: { txid: SRC, vout: 0, value: 20_000, scriptPubKey: owner.script, tapInternalKey: schnorr.getPublicKey(OWNER_PRIV), address: owner.address!, offset: 5_000 },
    });
    const run = async (recipient: string, withInscription: boolean, token?: string) => {
      const inscription: CatUtxoAsset = { kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${SRC}:0:5000`, sat: null };
      const { simulation } = await previewInscribe({ ...satSourceParams(recipient), assetConsents: token ? [{ token }] : [] }, {
        utxos: coinsOf([X, 60_000]),
        scan: scanOf({ [`${SRC}:0`]: { inscriptionIds: withInscription ? [INSC] : [], rareSats: [rare], rareSat: { sat: rare.sat, block: 9, rarity: 'uncommon' } } }),
        catUtxoContent: reading({ [`${SRC}:0`]: withInscription ? [inscription] : [] }),
      });
      return {
        info: simulation.landingInfo.map(plain),
        statements: simulation.assetConsentRequests.flatMap((q) => q.statements).map(plain),
        token: simulation.assetConsentRequests[0]?.token,
      };
    };

    it('alone, kept: the information line, nothing asked', async () => {
      expect(await run(owner.address!, false)).toEqual({
        info: ['The new inscription is inscribed on the uncommon sat from block 9. The rare sat is not lost: it stays yours and now carries the new inscription.'],
        statements: [], token: undefined,
      });
    });

    it('alone, to someone else: no box, the information line names the recipient in full', async () => {
      expect(await run(FOREIGN, false)).toEqual({
        info: [`The new inscription is inscribed on the uncommon sat from block 9 you picked, which goes to the recipient (${FOREIGN}) with it.`],
        statements: [], token: undefined,
      });
    });

    it('carrying an inscription, to someone else: the usual box for the inscription; the rare sat is told with the recipient, the same before and after the tick', async () => {
      const asked = await run(FOREIGN, true);
      const given = await run(FOREIGN, true, asked.token);
      const info = [`The new inscription is inscribed on the uncommon sat from block 9 you picked, which goes to the recipient (${FOREIGN}) with it.`];
      expect({ asked: { info: asked.info, statements: asked.statements }, given: given.info }).toEqual({
        asked: {
          info,
          statements: [`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(INSC)}, and both go to the recipient (${FOREIGN}).`],
        },
        given: info,
      });
    });
  });
});
