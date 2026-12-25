/**
 * @jest-environment node
 *
 * @test-kind chain
 * Real:   bitcoind, the chosen Esplora server, the coins, the SDK's PSBTs, the replica's signatures
 * Faked:  Xverse's in-app browser: the replica answers without a page
 * Proves: a node accepts what the replica signs: one input over `signTransaction` with the sighash the request names, and a
 *         cat with two paying coins over `signPsbt`; a cat of 3,000 sats keeps its size
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { hex, base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { createTransaction } from '../../src/cat21-mint/cat21.service.helper';
import { buildCat21TransferPsbt } from '../../src/cat21-transfer/cat21-transfer.helper';
import { Network, toScureNetwork } from '../../src/network';
import { extractWireTxFromPsbt } from '../../src/wallet/psbt-extract';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { createXverseAppWallet } from '../playwright/xverse-app-wallet';
import { mineIndexed, postTx, rpc, waitForTxConfirmed, waitForUtxoOf } from './regtest-helpers';

const NET = toScureNetwork(Network.Regtest);
const wallet = createXverseAppWallet();
const send = (address: string, btcAmount: string) => rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', address, btcAmount).trim();
const scriptOf = (address: string) => btc.OutScript.encode(btc.Address(NET).decode(address));
const token = (payload: object) => `.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.`;
function answered<T>(method: string, args: unknown[]): T {
  const outcome = wallet.answer(method, args);
  if ('reject' in outcome) throw new Error(String(outcome.reject));
  return outcome.resolve as T;
}
async function mined(psbt: string) {
  const txid = await postTx(extractWireTxFromPsbt(base64.decode(psbt)));
  await mineIndexed();
  return waitForTxConfirmed(txid);
}

describe('the replica of Xverse on a phone signs what a node accepts', () => {
  let coins: Awaited<ReturnType<typeof waitForUtxoOf>>[];
  let cat: Awaited<ReturnType<typeof waitForUtxoOf>>;
  beforeAll(async () => {
    const paid = Array.from({ length: 4 }, () => send(wallet.paymentAddress, '0.0002'));
    const held = send(wallet.ordinalsAddress, '0.00003');
    await mineIndexed();
    coins = await Promise.all(paid.map((txid) => waitForUtxoOf(wallet.paymentAddress, txid, 20_000)));
    cat = await waitForUtxoOf(wallet.ordinalsAddress, held, 3_000);
  });

  it.each([['ALL', btc.SigHash.ALL], ['SINGLE|ANYONECANPAY', btc.SigHash.SINGLE_ANYONECANPAY]])('a mint, signed with %s', async (_name, sigHash) => {
    const { tx } = createTransaction(KnownOrdinalWalletType.xverse, wallet.ordinalsAddress, coins.pop()!,
      hex.decode(wallet.paymentPublicKey), wallet.paymentAddress, 1_000n, false, Network.Regtest);
    // The PSBT and the request name the same sighash, as the SDK's signers do; the replica refuses two different ones.
    tx.updateInput(0, { sighashType: sigHash }, true);
    const { psbtBase64 } = answered<{ psbtBase64: string }>('signTransaction', [token({
      network: { type: 'Regtest' }, psbtBase64: base64.encode(tx.toPSBT(0)), broadcast: false,
      inputsToSign: [{ address: wallet.paymentAddress, signingIndexes: [0], sigHash }],
    })]);
    const confirmed = await mined(psbtBase64);
    expect([confirmed.locktime, confirmed.vout[0].scriptpubkey_address, confirmed.vout[0].value]).toEqual([21, wallet.ordinalsAddress, 546]);
    expect(confirmed.vin[0].witness?.[0].slice(-2)).toBe(sigHash.toString(16).padStart(2, '0'));
  });

  it('a transfer with two paying coins', async () => {
    const recipient = createXverseAppWallet().ordinalsAddress;
    const { psbt } = buildCat21TransferPsbt({
      walletType: KnownOrdinalWalletType.xverse, network: Network.Regtest, feeSats: 1_000,
      catUtxo: { ...cat, scriptPubKey: scriptOf(wallet.ordinalsAddress), tapInternalKey: hex.decode(wallet.ordinalsPublicKey) },
      fundingInputs: coins.splice(0, 2).map((coin) => ({ ...coin, scriptPubKey: scriptOf(wallet.paymentAddress) })),
      destinations: { recipientAddress: recipient, senderChangeAddress: wallet.paymentAddress },
    });
    const { result } = answered<{ result: { psbt: string } }>('request', ['signPsbt', {
      psbt: base64.encode(psbt), signInputs: { [wallet.ordinalsAddress]: [0], [wallet.paymentAddress]: [1, 2] }, broadcast: false,
    }]);
    const confirmed = await mined(result.psbt);
    expect(confirmed.vin).toHaveLength(3);
    expect([confirmed.vout[0].scriptpubkey_address, confirmed.vout[0].value]).toEqual([recipient, 3_000]);
  });
});
