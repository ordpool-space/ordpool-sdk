/**
 * Inscribing onto a sat that already carries an inscription, on the regtest
 * stack: the SDK reads the coin with the real scanner (stock ord and
 * cat21-ord), refuses the reinscription until it is confirmed by the token of
 * exactly the built request, and once confirmed the transactions land and the
 * recipient's output holds both inscriptions, the old one and the new one.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr } from '@noble/curves/secp256k1';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { shortenIdentifier } from '../../src/format/short-id';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { createInscribeTransactions } from '../../src/inscribe/inscription.service.helper';
import {
  assertInscribeConsented, consentRequestsOf, inscribeConsentContext, inscribeFlowOf, readActionInputs,
} from '../../src/inscribe/inscribe-asset-consent';
import { InscribeInputError } from '../../src/inscribe/inscribe-errors';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import {
  ordStockUrl,
  ordUrl,
  fundUninscribed,
  getStockOrdOutputInscriptions,
  mineBlocks,
  postTx,
  rpc,
  seedInscribedCoin,
  waitForEsploraSync,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdSync,
  mempoolApiUrl,
} from './regtest-helpers';
import { keepNumbersOnOneLine as nb } from '../../src/format/mempool-format';

const FEE_RATE = 5;
const scureRegtest = toScureNetwork(Network.Regtest);
const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});

describe('a reinscription on regtest is refused until confirmed, and confirmed it lands with both inscriptions', () => {
  const ownerKey = schnorr.utils.randomPrivateKey();
  const ownerXonly = schnorr.getPublicKey(ownerKey);
  const owner = btc.p2tr(ownerXonly, undefined, scureRegtest, true);
  const recipient = btc.p2tr(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()), undefined, scureRegtest, true).address!;

  beforeAll(async () => {
    await waitForOrdStockReady();
  });

  it('reads the inscription on the chosen sat, states the reinscription, refuses without the token and inscribes with it', async () => {
    const seeded = await seedInscribedCoin({ address: owner.address!, valueSats: 10_000 });
    await waitForOrdSync(Number(rpc('getblockcount').trim()));
    const satSource = {
      txid: seeded.txid, vout: seeded.vout, value: seeded.value,
      scriptPubKey: owner.script, tapInternalKey: ownerXonly, address: owner.address!, offset: 0,
    };

    const { leavings } = await readActionInputs(scanner, scanner, [{ role: 'sat-source', txid: seeded.txid, vout: seeded.vout, offset: 0 }]);
    expect(leavings.map((l) => l.placed.map((p) => p.onChosenSat))).toEqual([[true]]);

    const f = await fundUninscribed();
    const built = createInscribeTransactions({
      paymentOutput: { ...f.utxo, status: { confirmed: true } },
      paymentPublicKey: f.fundingPubkey,
      paymentAddress: f.fundingAddr,
      recipientAddress: recipient,
      body: new TextEncoder().encode('a second inscription on the same sat'),
      contentType: 'text/plain;charset=utf-8',
      satSource,
      feeRatePerVbyte: FEE_RATE,
      network: Network.Regtest,
    });
    const flow = inscribeFlowOf(built, Network.Regtest);
    const ctx = inscribeConsentContext({ action: 'inscribe', network: Network.Regtest, paymentAddress: f.fundingAddr, ownAddresses: [], spentCoinScripts: [owner.script], tipAddress: null });

    let refused: unknown;
    try {
      assertInscribeConsented(leavings, flow, ctx, null, []);
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(InscribeInputError);
    const [request] = consentRequestsOf(refused as InscribeInputError);
    expect({ reason: request.reason, statements: request.statements }).toEqual({
      reason: 'reinscription',
      statements: [nb(`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${shortenIdentifier(seeded.inscriptionId)}, and both go to the recipient (${recipient}).`)],
    });

    expect(assertInscribeConsented(leavings, flow, ctx, null, [{ token: request.token }])).toEqual([request]);

    // The funder wallet signs the funding input (1); the owner key the sat's coin (0).
    const processed = JSON.parse(rpc(
      '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
      `psbt=${base64.encode(built.commitPsbt)}`, 'sign=true', 'finalize=false',
    )) as { psbt: string };
    const commit = btc.Transaction.fromPSBT(base64.decode(processed.psbt));
    commit.signIdx(ownerKey, 0);
    commit.finalize();
    expect(await postTx(commit.hex)).toBe(built.commitTxid);
    expect(await postTx(built.revealHex)).toBe(built.revealTxid);
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdStockSync(tip);

    const held = await getStockOrdOutputInscriptions(`${built.revealTxid}:0`);
    expect([...held].sort()).toEqual([seeded.inscriptionId, `${built.revealTxid}i0`].sort());
  });
});
