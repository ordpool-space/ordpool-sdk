/**
 * @test-kind unit
 * Real:   previewMint, previewInscribe, readFundingLanding, the statements and the token
 * Faked:  the content scan and the coin read (ports)
 * Proves: when the scan names what the funding coin carries but the read cannot say on which sat, the
 *         refusal has its own code ('funding-sat-position-unknown'), its sentence names the asset in short
 *         form, and the statement names it in full with the full address it goes to, never "could not be
 *         checked" for content the notice names; a scan that named nothing keeps the unchecked statement;
 *         the two requests carry different tokens.
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { previewMint } from '../cat21-core/mint.core.js';
import { previewInscribe } from '../cat21-core/inscribe.core.js';
import { shortenIdentifier } from '../cat21-fee/coin-card.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PRIV = new Uint8Array(32).fill(0xab);
const PUB = secp256k1.getPublicKey(PRIV, true);
const mintPayment = btc.p2wpkh(PUB, scure).address!;
const tr = btc.p2tr(schnorr.getPublicKey(PRIV), undefined, scure, true).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;
const X = 'a'.repeat(64);
const INSC = normalizeInscriptionId(`${'d'.repeat(64)}i0`);
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const lone = { spendableUtxos: async () => [{ txid: X, vout: 0, value: 60_000 }] };
const scanNaming = (detail: Partial<UtxoAssetDetail>): ContentScanPort => ({ classify: async () => ({ verdict: 'has-assets', assets: { ...NOTHING, ...detail } }) });
const unreadable: CatUtxoContentPort = { inspectCatUtxo: async () => { throw new Error('read failed'); } };

const mint = (scan: ContentScanPort) => previewMint({
  walletType: KnownOrdinalWalletType.cat21wallet, network: NETWORK, paymentPublicKey: PUB, paymentAddress: mintPayment,
  recipientAddress: FOREIGN, ownAddresses: [], feeRatePerVbyte: 10, fundingTopology: 'separate-payment-address',
}, { utxos: lone, scan, catUtxoContent: unreadable });

describe('the scan names what the funding coin carries, the read cannot say on which sat', () => {
  it('mint: its own code, the asset named in the sentence and in the statement with the full address', async () => {
    const { simulation, refusal } = await mint(scanNaming({ inscriptionIds: [INSC] }));
    expect({ code: refusal?.code, userMessage: refusal?.userMessage, statements: simulation.assetConsentRequests.map((r) => r.statements) }).toEqual({
      code: 'funding-sat-position-unknown',
      userMessage: `The coin paying for this mint carries Inscription ${shortenIdentifier(INSC)}, but on which of its sats could not be checked. Confirm it below to use this coin.`,
      statements: [[`I know that this coin carries Inscription ${shortenIdentifier(INSC)}, but not on which of its sats, so the new cat may go onto it, and it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`]],
    });
  });

  it('inscribe: the same for the new inscription', async () => {
    const { simulation, refusal } = await previewInscribe({
      walletType: KnownOrdinalWalletType.xpub, paymentPublicKey: PUB, paymentAddress: tr, recipientAddress: FOREIGN, ownAddresses: [],
      body: new TextEncoder().encode('x'), contentType: 'text/plain', postageSats: 600, feeRatePerVbyte: 3, network: NETWORK, fundingTopology: 'separate-payment-address',
    }, { utxos: lone, scan: scanNaming({ inscriptionIds: [INSC] }), catUtxoContent: unreadable });
    expect({ code: refusal?.code, statement: simulation.assetConsentRequests[0]?.statements[0] }).toEqual({
      code: 'funding-sat-position-unknown',
      statement: `I know that this coin carries Inscription ${shortenIdentifier(INSC)}, but not on which of its sats, so the new inscription may go onto it, and it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`,
    });
  });

  it('a scan that named only runes: the runes with their destination and the unchecked statement, with its own token', async () => {
    const runesOnly = await mint(scanNaming({ runeNames: ['UNCOMMONGOODS'] }));
    const named = await mint(scanNaming({ inscriptionIds: [INSC] }));
    expect({
      code: runesOnly.refusal?.code,
      statements: runesOnly.simulation.assetConsentRequests[0]?.statements,
      tokensDiffer: runesOnly.simulation.assetConsentRequests[0]?.token !== named.simulation.assetConsentRequests[0]?.token,
    }).toEqual({
      code: 'funding-sat-unconfirmed',
      statements: [
        `I know that Rune UNCOMMONGOODS (amount unknown) goes to the recipient (${FOREIGN}).`,
        `I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${FOREIGN}) and the miner as fee, where it is lost.`,
      ],
      tokensDiffer: true,
    });
  });

  it('a confirmation for one named inscription does not count for another: the names are bound into the token', async () => {
    const other = normalizeInscriptionId(`${'e'.repeat(64)}i0`);
    const a = await mint(scanNaming({ inscriptionIds: [INSC] }));
    const b = await mint(scanNaming({ inscriptionIds: [other] }));
    expect({ codes: [a.refusal?.code, b.refusal?.code], tokensDiffer: a.simulation.assetConsentRequests[0]?.token !== b.simulation.assetConsentRequests[0]?.token })
      .toEqual({ codes: ['funding-sat-position-unknown', 'funding-sat-position-unknown'], tokensDiffer: true });
  });
});
