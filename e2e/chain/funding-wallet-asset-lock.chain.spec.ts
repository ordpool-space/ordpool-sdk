/**
 * @test-kind chain
 * Real:   bitcoind 30 (the shared `ordpool-e2e` funding wallet), cat21-ord
 *         (--index-cat21), stock ord
 * Faked:  nothing
 * Proves: a cat parked on an address of the funding wallet is locked by
 *         `lockFundingWalletAssetCoins`, so Bitcoin Core's coin selection
 *         never spends it as money, while a plain coin of the same wallet
 *         stays spendable; and the coins of a wallet with more than 1,000 of
 *         them are all read, past the batch limit of cat21-ord.
 *
 * LOAD-BEARING: without the lock, a later spec's `sendtoaddress` can pick
 * such a coin and hand the cat to its recipient as payment. An ord wallet
 * funded that way locks the coin as non-cardinal and answers "Insufficient
 * funds" (bid-ord-parity-sizes, E2E regtest run 49518739990).
 */
import { describe, expect, it } from '@jest/globals';

import {
  ORD_STOCK_URL,
  ORD_URL,
  cat21OrdKeyOfMint,
  lockFundingWalletAssetCoins,
  mineBlocks,
  ordBatchOutputs,
  rpc,
  rpcJson,
  waitForCatAtAddress,
  waitForOrdStockSync,
  waitForOrdSync,
  waitForTxConfirmed,
} from '../regtest/regtest-helpers';

const WALLET = '-rpcwallet=ordpool-e2e';
const lockedOutpoints = (): string[] =>
  rpcJson<Array<{ txid: string; vout: number }>>(WALLET, 'listlockunspent').map((u) => `${u.txid}:${u.vout}`);

describe('the funding wallet never spends a parked asset as money', () => {
  it('a cat minted onto a funding-wallet address is locked; a plain coin of the wallet is not', async () => {
    // A lockTime-21 transaction, funded and signed by the wallet itself: output
    // 0 is a cat (cat21-ord indexes output 0 of any lockTime-21 tx), at an
    // address of the same wallet. Whether Core adds change is its own choice;
    // the plain coin to compare with is a separate send.
    const catAddress = rpc(WALLET, 'getnewaddress', '', 'bech32m');
    const raw = rpc('createrawtransaction', '[]', JSON.stringify([{ [catAddress]: 0.00000546 }]), '21');
    const funded = rpcJson<{ hex: string }>(WALLET, 'fundrawtransaction', raw, JSON.stringify({ changePosition: 1 }));
    const signed = rpcJson<{ hex: string; complete: boolean }>(WALLET, 'signrawtransactionwithwallet', funded.hex);
    expect(signed.complete).toBe(true);
    const catTxid = rpc('sendrawtransaction', signed.hex);
    const plainAddress = rpc(WALLET, 'getnewaddress', '', 'bech32');
    const plainTxid = rpc(WALLET, 'sendtoaddress', plainAddress, '0.1');
    const tip = mineBlocks(1);
    await waitForTxConfirmed(catTxid);
    await waitForTxConfirmed(plainTxid);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    await waitForCatAtAddress(cat21OrdKeyOfMint(catTxid), catAddress);
    const plain = rpcJson<{ vout: Array<{ n: number; value: number; scriptPubKey: { address?: string } }> }>('getrawtransaction', plainTxid, 'true')
      .vout.find((o) => o.scriptPubKey.address === plainAddress);
    if (!plain) throw new Error(`no output to ${plainAddress} in ${plainTxid}`);

    // Neither coin is locked yet: the setup run before this file could not
    // see a coin that did not exist.
    expect(lockedOutpoints()).not.toContain(`${catTxid}:0`);

    await lockFundingWalletAssetCoins();

    const locked = lockedOutpoints();
    expect(locked).toContain(`${catTxid}:0`);
    expect(locked).not.toContain(`${plainTxid}:${plain.n}`);
  });

  it.each([['cat21-ord', ORD_URL], ['stock ord', ORD_STOCK_URL]])('%s: 1,001 coins, more than cat21-ord takes in one request, are answered in the order asked', async (_, url) => {
    const [a, b] = rpcJson<Array<{ txid: string; vout: number }>>(WALLET, 'listunspent', '1').map((u) => `${u.txid}:${u.vout}`);
    const asked = Array.from({ length: 1_001 }, (_, i) => (i === 1_000 ? b : a));
    expect((await ordBatchOutputs(url, asked)).map((o) => o.outpoint)).toEqual(asked);
  });
});
