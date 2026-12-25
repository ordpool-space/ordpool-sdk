/**
 * @test-kind chain
 * Real:   readSignedPsbt and finalizedTxHex on what Bitcoin Core's wallet signs, its coins on regtest, the node that takes the transaction
 * Faked:  nothing
 * Proves: the signature check agrees with a signer that is not our code, for every address type a watch-only account can
 *         hold, partial and finalized, and what passes it is a transaction the node confirms
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { finalizedTxHex, readSignedPsbt } from '../../src/wallet/signed-psbt';
import { getUtxos, mineBlocks, postTx, rpc, waitForEsploraSync, waitForTxConfirmed, waitForUtxoAt } from './regtest-helpers';

const WALLET = '-rpcwallet=ordpool-e2e';
const COIN_SATS = 1_000_000;
const ADDRESS_TYPES = ['bech32m', 'bech32', 'p2sh-segwit', 'legacy'];

/** One coin of the wallet per address type, spent together: a Taproot signature covers them all. */
async function exportOfEveryType(): Promise<{ exported: Uint8Array; receiver: string }> {
  const addresses = ADDRESS_TYPES.map((type) => rpc(WALLET, 'getnewaddress', '', type));
  // One transaction for all: a second send could spend a coin of the first.
  rpc(WALLET, 'sendmany', '', JSON.stringify(Object.fromEntries(addresses.map((address) => [address, 0.01]))));
  await waitForEsploraSync(mineBlocks(1));

  const tx = new btc.Transaction();
  for (const address of addresses) {
    const { txid, vout } = await waitForUtxoAt(address, COIN_SATS);
    const script = hex.decode(JSON.parse(rpc(WALLET, 'getaddressinfo', address)).scriptPubKey);
    tx.addInput(address === addresses[3]
      ? { txid, index: vout, nonWitnessUtxo: JSON.parse(rpc(WALLET, 'gettransaction', txid)).hex }
      : { txid, index: vout, witnessUtxo: { script, amount: BigInt(COIN_SATS) } });
  }
  const receiver = rpc(WALLET, 'getnewaddress', '', 'bech32');
  tx.addOutput({ script: hex.decode(JSON.parse(rpc(WALLET, 'getaddressinfo', receiver)).scriptPubKey), amount: 3_990_000n });
  return { exported: tx.toPSBT(), receiver };
}

describe('a PSBT signed by Bitcoin Core', () => {
  beforeAll(async () => {
    await waitForEsploraSync(mineBlocks(1));
  });

  it.each([['open', false], ['finalized', true]])('with one input per address type, %s: every signature counts, one changed bit does not, and the node confirms it', async (_, finalize) => {
    const { exported, receiver } = await exportOfEveryType();
    const processed = JSON.parse(rpc(WALLET, '-named', 'walletprocesspsbt', `psbt=${base64.encode(exported)}`, 'sign=true', 'sighashtype=ALL', `finalize=${finalize}`));
    // Core calls a PSBT complete only when every input is final.
    expect(processed.complete).toBe(finalize);
    const signed = base64.decode(processed.psbt);
    expect(readSignedPsbt(signed, exported).problem).toBeNull();

    const tx = btc.Transaction.fromPSBT(signed);
    const codes = ADDRESS_TYPES.map((_type, i) => {
      const { tapKeySig, partialSig, finalScriptWitness, finalScriptSig } = tx.getInput(i);
      const signature = tapKeySig ?? partialSig?.[0][1] ?? finalScriptWitness?.[0] ?? btc.Script.decode(finalScriptSig!)[0]; // why: Core holds the key of every coin
      const changed = signed.slice();
      changed[hex.encode(signed).indexOf(hex.encode(signature as Uint8Array)) / 2 + 20] ^= 1;
      return readSignedPsbt(changed, exported).problem?.code;
    });
    expect(codes).toEqual(ADDRESS_TYPES.map(() => 'signed-psbt-invalid'));

    const txid = await postTx(finalizedTxHex(signed));
    await waitForEsploraSync(mineBlocks(1));
    expect((await waitForTxConfirmed(txid)).vin).toHaveLength(4);
    expect((await getUtxos(receiver)).map((u) => [u.txid, u.value])).toEqual([[txid, 3_990_000]]);
  });
});
