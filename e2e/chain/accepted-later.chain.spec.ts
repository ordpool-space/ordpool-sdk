/**
 * @test-kind chain
 * Real:   the accept-bid orchestrator, the coin read against stock ord and cat21-ord, bitcoind, the chosen Esplora server
 * Faked:  the buyer and the person at the wallet, who sign with throwaway keys
 * Proves: a bid that may only go into a later block is taken; until then the server refuses the sale, what it says is
 *         read as refused and not sent, and once the blocks are there the same bid goes through and the seller is paid
 */
import { beforeAll, describe, expect, it } from '@jest/globals';

import { isSurelyUnsent, sendFailure } from '../../src/cat21-broadcast/tx-failure-message';
import { inNode } from '../regtest/in-node';
import {
  esploraUrl, getUtxos, mineBlocks, rpc, waitForCatAtAddress, waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from '../regtest/regtest-helpers';
import { P2WPKH, PRICE_SATS, sellerAndBuyer, VALUE_SATS } from '../regtest/seller-and-buyer';
import { esploraServer } from '../stack-ports';

const WAIT_BLOCKS = 4;
const url = esploraUrl();
const KINDS = [
  { kind: 'a lock time in the future', reason: 'non-final' },
  { kind: 'a coin that has to be older', reason: 'non-BIP68-final' },
] as const;

const tipHeight = () => Number(rpc('getblockcount'));

/** Mines `n` blocks and waits until the server and both ords have read them. */
async function mined(n: number): Promise<void> {
  const height = mineBlocks(n);
  await waitForEsploraSync(height);
  await waitForOrdSync(height);
  await waitForOrdStockSync(height);
}

describe(`a bid that may only go into a later block, sent to ${esploraServer()}`, () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  /** Sends to this server and keeps what it said. */
  const sender = () => {
    const said: string[] = [];
    const send = async (txHex: string) => {
      const res = await fetch(`${url}/tx`, { method: 'POST', body: txHex });
      const text = (await res.text()).trim();
      if (res.ok) return text;
      said.push(text);
      throw new Error(`broadcast failed (${res.status}): ${text}`);
    };
    return { said, to: { url, send } };
  };

  it.each(KINDS)('$kind: refused with $reason and told as not sent, then the sale goes through', async ({ kind, reason }) => {
    const { cat, coin, paidTo, receive, signedBid, pageWith, sellerSigns } = await sellerAndBuyer(P2WPKH);
    await mined(1);
    const tip = tipHeight();
    const coinAge = Number((JSON.parse(rpc('gettxout', coin.txid, String(coin.vout))) as { confirmations: number }).confirmations);
    // Both fit first into the block WAIT_BLOCKS after the next one.
    const bid = signedBid(kind === 'a lock time in the future'
      ? { lockTime: tip + WAIT_BLOCKS, buyerSequence: 0xfffffffd }
      : { buyerSequence: coinAge + WAIT_BLOCKS });

    const early = sender();
    const first = await pageWith(bid, early.to);
    expect([first.read.state, first.read.preview?.pricePaidSats]).toEqual(['parsed', PRICE_SATS]);
    await expect(first.o.acceptBid(sellerSigns)).rejects.toThrow('broadcast failed');
    expect(early.said).toEqual([expect.stringContaining(reason)]);
    // Read from the server's own words: what a seller sees whose wallet signs in the browser.
    expect(sendFailure(early.said[0]).userMessage).toBe('Bitcoin nodes do not accept this transaction yet, so nothing was sent. Try again later.');
    // This seller's wallet is outside the browser and can send by itself, so the page does not claim that nothing was sent.
    const { state, failureCode, userMessage } = first.o.getSnapshot();
    expect({ state, failureCode, userMessage }).toEqual({
      state: 'error', failureCode: 'not-accepted-yet',
      userMessage: 'Bitcoin nodes do not accept this transaction yet. Check your wallet activity before you try again: if you sent this before, it may already be on its way. Try again later.',
    });
    expect(isSurelyUnsent(failureCode!, { sentBefore: false })).toBe(true);

    // One block early it is still refused, so the blocks and not the second try make the difference.
    await mined(WAIT_BLOCKS - 1);
    const before = sender();
    await expect((await pageWith(bid, before.to)).o.acceptBid(sellerSigns)).rejects.toThrow('broadcast failed');
    expect(before.said).toEqual([expect.stringContaining(reason)]);

    await mined(1);
    const { o } = await pageWith(bid, sender().to);
    const { txid } = await o.acceptBid(sellerSigns);
    expect(o.getSnapshot().state).toBe('success');
    await inNode(txid);
    await mined(1);
    const moved = await waitForCatAtAddress(cat.inscriptionId, receive);
    expect([moved.satpoint, moved.value]).toEqual([`${txid}:0:0`, VALUE_SATS]);
    expect((await getUtxos(paidTo)).map((u) => [u.txid, u.vout, u.value, u.status.confirmed])).toEqual([[txid, 1, VALUE_SATS + PRICE_SATS, true]]);
  });
});
