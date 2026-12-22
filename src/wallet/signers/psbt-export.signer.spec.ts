import { describe, expect, it } from '@jest/globals';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of, throwError } from 'rxjs';

import { Network, toScureNetwork } from '../../network.js';
import { getDummyKeypair } from '../../cat21-mint/cat21.service.helper.js';
import { psbtExportSigner } from './psbt-export.signer.js';


/**
 * Produce a real signed PSBT round-trip using the dummy keypair —
 * the same fixture machinery the cat21 byte-snapshot tests use, but
 * we don't care about the cat21 mint shape here. Just any PSBT
 * that scure accepts as "signed and ready to finalize".
 */
function makeSignedPsbtAndExpectedTxHex(): { unsignedPsbtBytes: Uint8Array; signedPsbtBase64: string; expectedTxHex: string } {
  const network = toScureNetwork(Network.Mainnet);
  const kp = getDummyKeypair(network);
  const tx = new btc.Transaction({ allowLegacyWitnessUtxo: true, disableScriptCheck: true });
  tx.addInput({
    txid: '0000000000000000000000000000000000000000000000000000000000000000',
    index: 0,
    witnessUtxo: {
      script: btc.p2wpkh(kp.dummyPublicKey, network).script,
      amount: BigInt(10000),
    },
    sighashType: btc.SigHash.ALL,
  });
  tx.addOutputAddress(kp.addressP2WPKH, BigInt(9000), network);
  const unsignedPsbtBytes = tx.toPSBT(0);
  tx.signIdx(kp.dummyPrivateKey, 0, [btc.SigHash.ALL]);
  // intentionally do NOT finalize — the signer's job is to finalize.

  const signedPsbtBase64 = base64.encode(tx.toPSBT(0));

  // Independently produce the expected finalized hex so the assertion
  // is anchored to scure's own output, not the signer's internal copy.
  const expected = btc.Transaction.fromPSBT(tx.toPSBT(0));
  expected.finalize();
  return { unsignedPsbtBytes, signedPsbtBase64, expectedTxHex: expected.hex };
}


describe('psbtExportSigner.signSingleFundingInput', () => {

  const { unsignedPsbtBytes } = makeSignedPsbtAndExpectedTxHex(); // the dummy key signs deterministically, so every test's signed PSBT is this one

  it('throws when no promptForSignedPsbt callback is provided', async () => {
    const result$ = psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('broadcasted-txid'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(
      /Watch-only signing requires a promptForSignedPsbt callback/
    );
  });

  it('hands the unsigned PSBT to the prompt as both base64 and hex', async () => {
    const { signedPsbtBase64 } = makeSignedPsbtAndExpectedTxHex();

    let receivedBase64: string | undefined;
    let receivedHex: string | undefined;
    await firstValueFrom(psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('broadcasted-txid'),
      promptForSignedPsbt: (unsigned) => {
        receivedBase64 = unsigned.base64;
        receivedHex = unsigned.hex;
        return of(signedPsbtBase64);
      },
    }));

    expect(receivedBase64).toBe(base64.encode(unsignedPsbtBytes));
    expect(receivedHex).toBe(hex.encode(unsignedPsbtBytes));
  });

  it('finalizes the signed PSBT and broadcasts the resulting tx-hex', async () => {
    const { signedPsbtBase64, expectedTxHex } = makeSignedPsbtAndExpectedTxHex();

    let broadcastedHex: string | undefined;
    const result = await firstValueFrom(psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: (txHex) => {
        broadcastedHex = txHex;
        return of('returned-txid');
      },
      promptForSignedPsbt: () => of(signedPsbtBase64),
    }));

    expect(broadcastedHex).toBe(expectedTxHex);
    expect(result).toEqual({ txId: 'returned-txid' });
  });

  it('accepts the signed PSBT as hex as well as base64', async () => {
    const { signedPsbtBase64, expectedTxHex } = makeSignedPsbtAndExpectedTxHex();
    const signedPsbtHex = hex.encode(base64.decode(signedPsbtBase64));

    let broadcastedHex: string | undefined;
    await firstValueFrom(psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: (txHex) => { broadcastedHex = txHex; return of('txid'); },
      promptForSignedPsbt: () => of(signedPsbtHex),
    }));

    expect(broadcastedHex).toBe(expectedTxHex);
  });

  it('rejects an empty signed-PSBT input', async () => {
    const result$ = psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('txid'),
      promptForSignedPsbt: () => of('   '),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/empty/i);
  });

  it('rejects garbage that is neither base64 PSBT nor hex PSBT', async () => {
    const result$ = psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => of('txid'),
      promptForSignedPsbt: () => of('not a psbt at all'),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow(/base64 or hex/);
  });

  it('accepts an already-finalized PSBT (external wallet that runs its own finalize step) and broadcasts without re-finalizing', async () => {
    // Some external wallets — Bitcoin Core via walletprocesspsbt
    // with `finalize=true`, plus some hardware-wallet desktop suites
    // — return a fully-finalized PSBT (final_scriptWitness in place,
    // ready to extract). scure throws "Not enough partial sign" if
    // we call finalize() again on that shape. The signer must
    // detect isFinal and skip the re-finalize.
    const { signedPsbtBase64, expectedTxHex } = makeSignedPsbtAndExpectedTxHex();
    const partial = btc.Transaction.fromPSBT(base64.decode(signedPsbtBase64));
    partial.finalize();
    const finalizedPsbtBase64 = base64.encode(partial.toPSBT(0));

    let broadcastedHex: string | undefined;
    await firstValueFrom(psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: (txHex) => { broadcastedHex = txHex; return of('txid'); },
      promptForSignedPsbt: () => of(finalizedPsbtBase64),
    }));

    expect(broadcastedHex).toBe(expectedTxHex);
  });

  it('propagates an error from the prompt without touching broadcast', async () => {
    let broadcastCalled = false;
    const result$ = psbtExportSigner.signSingleFundingInput({
      psbtBytes: unsignedPsbtBytes,
      paymentAddress: 'bc1qpayment',
      network: Network.Mainnet,
      broadcast: () => { broadcastCalled = true; return of('txid'); },
      promptForSignedPsbt: () => throwError(() => new Error('user cancelled')),
    });

    await expect(firstValueFrom(result$)).rejects.toThrow('user cancelled');
    expect(broadcastCalled).toBe(false);
  });
});
