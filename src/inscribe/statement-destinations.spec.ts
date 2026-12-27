/**
 * @test-kind unit
 * Real:   createInscribeTransactions, inscribeFlowOf, inscribeConsentRequest,
 *         simulateInscribe, simulateMint (consentedMint), asset-consent.ts
 * Faked:  the content scan and the coin read (ports); the coin's content is
 *         an InscribeLeaving literal where the request is built directly
 * Proves: no sentence a person confirms names a destination twice, over
 *         every kind of statement (an item, an item carried with the new
 *         inscription or cat, a reinscription, unchecked content) and every
 *         flow that builds one (a sat source, a padding coin, the funding
 *         coin of an inscribe across commit and reveal, a mint, a tip). The
 *         sentences are shown word for word, so a repeated destination is a
 *         defect the person reads.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { createInscribeTransactions, type CreateInscribeTransactionsArgs } from './inscription.service.helper.js';
import { consentRequestsOf, inscribeConsentContext, inscribeConsentRequest, inscribeFlowOf, type InscribeLeaving } from './inscribe-asset-consent.js';
import { InscribeInputError } from './inscribe-errors.js';
import { simulateInscribe } from '../cat21-core/inscribe.core.js';
import { simulateMint } from '../cat21-core/mint.core.js';
import { normalizeInscriptionId, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort } from '../cat21-core/ports.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const payTr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const payWpkh = btc.p2wpkh(secp256k1.getPublicKey(PRIV, true), scure).address!;
const OWNER_PRIV = new Uint8Array(32).fill(0xef);
const owner = btc.p2tr(schnorr.getPublicKey(OWNER_PRIV), undefined, scure, true);
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const TIP = btc.p2tr(hex.decode('c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'), undefined, scure).address!;
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const SOURCE = `${'e'.repeat(64)}:0`;
const FUNDING_TXID = 'd'.repeat(64);

/** Every destination phrase a statement can contain, counted in each sentence. */
const PHRASES = [/the recipient/g, /the buyer/g, /the miner as fee/g, /an address that is not yours \([^)]*\)/g, /an output that is not yours \(output \d+\)/g];
function repeatedDestinations(statement: string): string[] {
  return PHRASES.flatMap((re) => {
    const hits = statement.match(re) ?? [];
    return hits.length > 1 ? hits.slice(0, 1) : [];
  });
}

const build = (over: Partial<CreateInscribeTransactionsArgs> = {}) => createInscribeTransactions({
  paymentOutput: { txid: FUNDING_TXID, vout: 0, value: 100_000, status: { confirmed: true } },
  paymentPublicKey: secp256k1.getPublicKey(PRIV, true),
  paymentAddress: payTr,
  recipientAddress: FOREIGN,
  body: new TextEncoder().encode('statements'),
  contentType: 'text/plain',
  feeRatePerVbyte: 3,
  postageSats: 600,
  satSource: { txid: 'e'.repeat(64), vout: 0, value: 20_000, scriptPubKey: owner.script, tapInternalKey: schnorr.getPublicKey(OWNER_PRIV), address: owner.address!, offset: 5_000 },
  network: NETWORK,
  ...over,
});
const ctx = (tip: string | null = null) => inscribeConsentContext({ action: 'inscribe', network: NETWORK, paymentAddress: payTr, ownAddresses: [], spentCoinScripts: [owner.script], tipAddress: tip });
const leaving = (over: Partial<InscribeLeaving>): InscribeLeaving => ({
  role: 'sat-source', outpoint: SOURCE, refusal: new InscribeInputError('action-input-carries-assets', 'm', 'u', {}), placed: [], rareSats: [], moreRareSats: false, runes: [], unchecked: false, known: [], ...over,
});
const placed = (offset: number, kind: 'inscription' | 'cat' = 'cat', onChosenSat = false) => ({ kind, id: kind === 'cat' ? 'e'.repeat(64) : INSC, link: null, text: kind === 'cat' ? 'Cat #7' : `Inscription ${INSC}`, offset: BigInt(offset), onChosenSat });

describe('no statement names a destination twice', () => {
  it('a sat source: items at every destination, a reinscription, a cat carried, runes, unchecked content, with and without a tip', () => {
    const statements: string[] = [];
    for (const tip of [null, TIP]) {
      const flow = inscribeFlowOf(build(tip ? { tip: { address: tip, value: 1_000 } } : {}), NETWORK);
      for (const l of [
        leaving({ placed: [placed(1_000), placed(5_010), placed(5_000 + 600), placed(19_999)] }),
        leaving({ placed: [placed(5_000, 'inscription', true)] }),
        leaving({ placed: [placed(5_000, 'cat', true)] }),
        leaving({ runes: [{ name: 'UNCOMMON•GOODS', text: 'UNCOMMON•GOODS 1' }] }),
        leaving({ unchecked: true }),
        leaving({ unchecked: true, placed: [placed(5_010)] }),
      ]) {
        const r = inscribeConsentRequest(l, flow, ctx(tip));
        if (r !== null && r !== 'underivable') statements.push(...r.statements);
      }
    }
    expect(statements.length).toBeGreaterThan(6);
    expect(statements.flatMap((s) => repeatedDestinations(s).map((p) => `${p} twice in: ${s}`))).toEqual([]);
  });

  it('the funding coin of an inscribe (commit and reveal both pay a fee) and of a mint (one fee), unchecked and carrying', async () => {
    const scan: ContentScanPort = { classify: async (o) => (o === `${FUNDING_TXID}:0` ? { verdict: 'has-assets', assets: { inscriptionIds: [INSC], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } : 'clean') };
    const unread: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('ord down'); } };
    const onFirst: CatUtxoContentPort = { inspectCatUtxo: async (op) => ({ indexed: true, assets: [{ kind: 'inscription', inscriptionId: INSC, number: 1, satpoint: `${op}:0`, sat: null }], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false}) };
    const utxos = { spendableUtxos: async () => [{ txid: FUNDING_TXID, vout: 0, value: 100_000 }] };
    const statementsOf = async (p: Promise<unknown>) => {
      const err = await p.then(() => null, (e: unknown) => e);
      return err instanceof InscribeInputError ? consentRequestsOf(err).flatMap((r) => r.statements) : [];
    };
    const inscribe = (recipient: string, port: CatUtxoContentPort, tip?: { address: string; value: number }) => simulateInscribe({
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: secp256k1.getPublicKey(PRIV, true), paymentAddress: payTr, recipientAddress: recipient,
      body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK, fundingTopology: 'separate-payment-address', tip,
    }, { utxos, scan, catUtxoContent: port });
    const mint = (port: CatUtxoContentPort) => simulateMint({
      walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: secp256k1.getPublicKey(PRIV, true), paymentAddress: payWpkh,
      recipientAddress: FOREIGN, feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address',
    }, { utxos, scan, catUtxoContent: port });
    const statements = [
      ...await statementsOf(inscribe(payTr, unread)),
      ...await statementsOf(inscribe(FOREIGN, unread)),
      ...await statementsOf(inscribe(FOREIGN, unread, { address: TIP, value: 1_000 })),
      ...await statementsOf(inscribe(FOREIGN, onFirst)),
      ...await statementsOf(mint(unread)),
      ...await statementsOf(mint(onFirst)),
    ];
    expect(statements.length).toBe(6);
    expect(statements.flatMap((s) => repeatedDestinations(s).map((p) => `${p} twice in: ${s}`))).toEqual([]);
  });
});
