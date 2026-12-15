/**
 * @test-kind chain
 * Real:   bitcoind 30 (the shared `ordpool-e2e` funding wallet), cat21-ord
 *         (--index-cat21), stock ord
 * Faked:  nothing
 * Proves: a cat parked on an address of the funding wallet is locked by
 *         `lockFundingWalletAssetCoins`, so Bitcoin Core's coin selection
 *         never spends it as money, while the plain change of the same
 *         transaction stays spendable.
 *
 * LOAD-BEARING: without the lock, a later spec's `sendtoaddress` can pick
 * such a coin and hand the cat to its recipient as payment. An ord wallet
 * funded that way locks the coin as non-cardinal and answers "Insufficient
 * funds" (offer-ord-parity-sizes, E2E regtest run 49518739990).
 */
import { describe, expect, it } from '@jest/globals';

import {
  catInscriptionId,
  lockFundingWalletAssetCoins,
  mineBlocks,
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
  it('a cat minted onto a funding-wallet address is locked; the plain change next to it is not', async () => {
    // A lockTime-21 transaction, funded and signed by the wallet itself: output
    // 0 is a cat (cat21-ord indexes output 0 of any lockTime-21 tx), at an
    // address of the same wallet; output 1 is the wallet's change.
    const catAddress = rpc(WALLET, 'getnewaddress', '', 'bech32m');
    const raw = rpc('createrawtransaction', '[]', JSON.stringify([{ [catAddress]: 0.00000546 }]), '21');
    const funded = rpcJson<{ hex: string; changepos: number }>(WALLET, 'fundrawtransaction', raw, JSON.stringify({ changePosition: 1 }));
    expect(funded.changepos).toBe(1);
    const signed = rpcJson<{ hex: string; complete: boolean }>(WALLET, 'signrawtransactionwithwallet', funded.hex);
    expect(signed.complete).toBe(true);
    const txid = rpc('sendrawtransaction', signed.hex);
    const tip = mineBlocks(1);
    await waitForTxConfirmed(txid);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    await waitForCatAtAddress(catInscriptionId(txid), catAddress);

    // Both outputs belong to the wallet, and neither is locked yet: the setup
    // run before this file could not see a coin that did not exist.
    expect(lockedOutpoints()).not.toContain(`${txid}:0`);

    await lockFundingWalletAssetCoins();

    const locked = lockedOutpoints();
    expect(locked).toContain(`${txid}:0`);
    expect(locked).not.toContain(`${txid}:1`);
  });
});
