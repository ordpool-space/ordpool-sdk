/**
 * @test-kind unit
 * Real:   previewInscribe, previewMint, executeInscribe, InscribeMintOrchestrator (single and satpoints batch), the built
 *         commit and reveal, the requests and statements, landingCovered, fundingNoticeView, the avoidance
 * Faked:  the content scan and the coin read (ports), the transport (recording), the wallet's signature
 * Proves: when the new inscription goes onto a sat of another coin, the coin that pays is read and followed
 *         through commit and reveal like in every other inscribe: what ends in the fee or at another address is
 *         asked about before a wallet is asked, what returns stays in the notice, a coin that cannot be read is
 *         never said to stay, and another coin is taken when one covers.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../format/short-id.js';
import { executeInscribe, previewInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { previewMint } from '../cat21-core/mint.core.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoAsset, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { fundingNoticeView } from '../cat21-fee/funding-notice-view.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { InscribeMintOrchestrator, type InscribeSnapshot } from './inscribe-mint-orchestrator.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const NETWORK = Network.Mainnet;
const PRIV = new Uint8Array(32).fill(7);
const PUB = secp256k1.getPublicKey(PRIV, true);
const XONLY = schnorr.getPublicKey(PRIV);
const PAYMENT = btc.p2wpkh(PUB, btc.NETWORK).address!;
const ORDINALS = btc.p2tr(XONLY, undefined, btc.NETWORK, true);
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;

const VALUE = 200_000;
const X = 'a'.repeat(64);
const Y = 'b'.repeat(64);
const SOURCE = { txid: 'c'.repeat(64), vout: 0, value: 546, scriptPubKey: ORDINALS.script, tapInternalKey: XONLY, address: ORDINALS.address!, offset: 0 };
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const CAT = parseCatId('e'.repeat(64));
const SAT = '5000000000';
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

/** What sits on the paying coin: the scan's detail and what the coin read places. */
interface OnCoin { detail: Partial<UtxoAssetDetail>; placed: CatUtxoAsset[]; runes: string[] }
const inscription = (offset: number): OnCoin => ({ detail: { inscriptionIds: [INSC] }, placed: [{ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${X}:0:${offset}`, sat: null }], runes: [] });
const cat = (offset: number): OnCoin => ({ detail: { catIds: [CAT], cats: [{ catId: CAT, number: 7, sat: null }] }, placed: [{ kind: 'cat', catId: CAT, number: 7, satpoint: `${X}:0:${offset}`, sat: null }], runes: [] });
const rareSat = (offset: number): OnCoin => ({ detail: { rareSats: [{ sat: SAT, offset, block: 1, kind: 'uncommon' }] }, placed: [], runes: [] });
const rune: OnCoin = { detail: { runeNames: ['UNCOMMON•GOODS'] }, placed: [], runes: ['UNCOMMON•GOODS'] };

type Read = 'answers' | 'fails' | 'names nothing';
const scanOf = (on: OnCoin | null): ContentScanPort => ({
  classify: async (o) => (on && o === `${X}:0` ? { verdict: 'has-assets', assets: { ...NOTHING, ...on.detail } } : 'clean'),
});
const readOf = (on: OnCoin | null, read: Read = 'answers'): CatUtxoContentPort => ({
  inspectCatUtxo: async (o) => {
    if (read === 'fails') throw new Error('no answer');
    const here = on && o === `${X}:0` && read === 'answers' ? on : null;
    return { indexed: true, assets: here?.placed ?? [], runeNames: here?.runes ?? [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };
  },
});
const coins = (...txids: string[]) => txids.map((txid) => ({ txid, vout: 0, value: VALUE, status: { confirmed: true } }));
const BODY = new TextEncoder().encode('onto a chosen sat');

type Mode = 'single' | 'satpoints';
interface Setup { on: OnCoin | null; read?: Read; txids?: string[]; recipient?: string }

function orchestrator(mode: Mode, { on, read, txids = [X], recipient = ORDINALS.address! }: Setup) {
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    catUtxoContent: readOf(on, read), getUtxos: async () => coins(...txids), scan: scanOf(on),
    transport: recordingInscribeTransport(), network: NETWORK, fundingTopology: 'derive',
  });
  return { o, async start(): Promise<InscribeSnapshot> {
    await o.setWallet({ type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS.address!, paymentAddress: PAYMENT, paymentPublicKey: hex.encode(PUB) });
    o.setFeeRate(10);
    const source = { kind: 'file' as const, body: BODY, contentType: 'text/plain' };
    if (mode === 'single') o.setContent({ source, recipient, satTarget: { kind: 'in-utxo', utxo: SOURCE, offset: 0 } });
    else o.setBatch({ mode: 'satpoints', inscriptions: [{ source, satpoint: SOURCE, destination: recipient }] });
    return new Promise((resolve) => {
      o.subscribe((s) => {
        if (s.previewUpToDate && (s.actionInputRefusal || (s.resolvedFundingStatus && s.resolvedFundingStatus !== 'scanning'))) resolve(s);
      });
    });
  } };
}

const params = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: PAYMENT,
  recipientAddress: ORDINALS.address!, ownAddresses: [ORDINALS.address!], body: BODY, contentType: 'text/plain', feeRatePerVbyte: 10,
  fundingTopology: 'separate-payment-address', satSource: SOURCE, ...over,
});
const corePorts = ({ on, read, txids = [X] }: Setup) => ({ utxos: { spendableUtxos: async () => coins(...txids) }, scan: scanOf(on), catUtxoContent: readOf(on, read) });

/** One answer shape for the core and the orchestrator. */
async function answerOf(surface: Mode | 'core', setup: Setup) {
  const plain = (t: string) => t.replace(/\u00a0/g, ' ');
  if (surface === 'core') {
    const { simulation, refusal } = await previewInscribe(params({ recipientAddress: setup.recipient ?? ORDINALS.address! }), corePorts(setup));
    return { code: refusal?.code ?? null, sentence: refusal ? plain(refusal.userMessage) : null, statements: simulation.assetConsentRequests.flatMap((r) => r.statements).map(plain), coin: simulation.fundingUtxo };
  }
  const s = await orchestrator(surface, setup).start();
  return { code: s.actionInputRefusal?.code ?? null, sentence: s.actionInputRefusal ? plain(s.actionInputRefusal.userMessage) : null, statements: s.assetConsentRequests.flatMap((r) => r.statements).map(plain), coin: s.resolvedFundingUtxo };
}

const SURFACES: Array<Mode | 'core'> = ['core', 'single', 'satpoints'];
const AT_ONCE = [inscription, cat, rareSat] as const;
const NAMES = [`Inscription ${shortenIdentifier(INSC)}`, 'Cat #7', 'the uncommon sat from block 1'];

describe.each(SURFACES)('the coin that pays while the inscription goes onto another coin: %s', (surface) => {
  it.each([0, VALUE - 1])('offset %i ends in the fee: each kind is asked about', async (offset) => {
    const answers = await Promise.all(AT_ONCE.map((kind) => answerOf(surface, { on: kind(offset) })));
    expect(answers.map(({ code, statements, coin }) => ({ code, statements, coin }))).toEqual(
      NAMES.map((name) => ({ code: 'funding-assets-leave', statements: [`I know that ${name} goes to the miner as fee and is lost.`], coin: null })),
    );
  });

  it('in the middle it returns as change: nothing is asked, and the notice names it', async () => {
    const answers = await Promise.all(AT_ONCE.map((kind) => answerOf(surface, { on: kind(100_000) })));
    expect(answers.map((a) => ({ code: a.code, statements: a.statements, sentence: fundingNoticeView(a.coin, { status: 'asset-notice' })?.sentence, lines: fundingNoticeView(a.coin, { status: 'asset-notice' })?.assetLines.length }))).toEqual(
      NAMES.map(() => ({ code: null, statements: [], sentence: 'They leave the coin and come back to you, so they stay yours.', lines: 1 })),
    );
  });

  it('a rune goes with the reveal: home to the own address, asked about to another one', async () => {
    const [home, away] = [await answerOf(surface, { on: rune }), await answerOf(surface, { on: rune, recipient: FOREIGN })];
    expect({ home: [home.code, home.statements], away: [away.code, away.statements] }).toEqual({
      home: [null, []],
      away: ['funding-assets-leave', [`I know that Rune UNCOMMON•GOODS (amount unknown) goes to the recipient (${FOREIGN}).`]],
    });
  });

  it('a coin that could not be read: asked about, by name where the scan has one', async () => {
    const named = await answerOf(surface, { on: inscription(0), read: 'fails' });
    const unnamed = await answerOf(surface, { on: rune, read: 'fails' });
    expect([named, unnamed].map(({ code, sentence, statements }) => ({ code, sentence, statements }))).toEqual([
      {
        code: 'funding-sat-position-unknown',
        sentence: `The coin paying for this inscription carries Inscription dddddddd…ddddddi0, but on which of its sats could not be checked. Confirm it below to use this coin.`,
        statements: [`I know that this coin carries Inscription ${shortenIdentifier(INSC)}, but not on which of its sats, and that it can go to the miner as fee, where it would be lost.`],
      },
      {
        code: 'funding-sat-unconfirmed',
        sentence: 'The contents of the coin paying for this inscription could not be checked. Confirm it below to use this coin.',
        statements: ['I know that the contents of this coin could not be checked, and that whatever is on it can go to the miner as fee, where it would be lost.'],
      },
    ]);
  });

  it('a read that misses what the scan named counts as not read', async () => {
    const answers = await Promise.all([inscription(0), cat(0), rune].map((on) => answerOf(surface, { on, read: 'names nothing' })));
    expect(answers.map((a) => a.code)).toEqual(['funding-sat-position-unknown', 'funding-sat-position-unknown', 'funding-sat-unconfirmed']);
  });

  it('a clean coin needs no word, and is taken over one with something to confirm', async () => {
    const clean = await answerOf(surface, { on: null });
    const beside = await answerOf(surface, { on: inscription(0), txids: [X, Y] });
    expect([clean, beside].map((a) => ({ code: a.code, statements: a.statements, txid: a.coin?.txid, notice: fundingNoticeView(a.coin, { status: 'ready' }) }))).toEqual([
      { code: null, statements: [], txid: X, notice: null },
      { code: null, statements: [], txid: Y, notice: null },
    ]);
  });
});

it('a chosen coin that covers the commit output alone: every sat of the paying coin returns, and nothing is asked', async () => {
  const kindsAt = async (value: number) => {
    const { simulation } = await previewInscribe(params({ satSource: { ...SOURCE, value } }), corePorts({ on: inscription(0) }));
    return simulation.assetConsentRequests.flatMap((r) => r.items).map((i) => i.destination.kind);
  };
  expect([await kindsAt(546), await kindsAt(5_000)]).toEqual([['fee'], []]);
});

describe('nothing is asked of the wallet before the confirmation', () => {
  it('core: refused without the token, asked with it', async () => {
    const setup: Setup = { on: inscription(0) };
    const asked: string[] = [];
    const execute = (assetConsents: Array<{ token: string }>) => executeInscribe(
      { ...params({ walletType: KnownOrdinalWalletType.xpub, assetConsents }), ordinalsAddress: ORDINALS.address! },
      { ...corePorts(setup), transport: recordingInscribeTransport(), promptForSignedPsbt: async () => { asked.push('wallet'); throw new Error('declined'); } },
      { assetSpend: 'after-notice' },
    ).then(() => 'sent', (err: { code?: string }) => err.code ?? 'other');
    const token = (await previewInscribe(params({ walletType: KnownOrdinalWalletType.xpub }), corePorts(setup))).simulation.assetConsentRequests[0].token;
    const without = await execute([]);
    const askedWithout = asked.length;
    await execute([{ token }]);
    expect({ without, askedWithout, askedWith: asked.length }).toEqual({ without: 'funding-assets-leave', askedWithout: 0, askedWith: 1 });
  });

  it.each<Mode>(['single', 'satpoints'])('orchestrator, %s: mint() refuses without the box and no transaction goes out', async (mode) => {
    const { o, start } = orchestrator(mode, { on: inscription(0) });
    const s = await start();
    expect({ coin: s.resolvedFundingUtxo, given: s.assetConsentGiven, requests: s.assetConsentRequests.length }).toEqual({ coin: null, given: false, requests: 1 });
    o.setAssetConsents([{ token: s.assetConsentRequests[0].token }]);
    const after = await new Promise<InscribeSnapshot>((resolve) => { o.subscribe((n) => { if (n.previewUpToDate && n.resolvedFundingUtxo) resolve(n); }); });
    expect({ given: after.assetConsentGiven, notice: fundingNoticeView(after.resolvedFundingUtxo, { status: 'asset-notice' }) }).toEqual({ given: true, notice: null });
  });
});

it.each(['mint', 'inscribe'] as const)('%s: a confirmed coin that could not be read is never said to stay', async (action) => {
  const setup: Setup = { on: inscription(0), read: 'fails' };
  const preview = (assetConsents: Array<{ token: string }>) => (action === 'inscribe'
    ? previewInscribe(params({ satSource: undefined, assetConsents }), corePorts(setup))
    : previewMint({
      walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: PAYMENT, recipientAddress: ORDINALS.address!,
      ownAddresses: [ORDINALS.address!], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address', assetConsents,
    }, corePorts(setup)));
  const token = (await preview([])).simulation.assetConsentRequests[0].token;
  const given = await preview([{ token }]);
  expect({ refusal: given.refusal, covered: given.simulation.fundingUtxo?.landingCovered, sentence: fundingNoticeView(given.simulation.fundingUtxo, { status: 'asset-notice' })?.sentence }).toEqual({
    refusal: null, covered: undefined, sentence: 'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.',
  });
});
