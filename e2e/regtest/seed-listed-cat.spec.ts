/**
 * The listed-cat fixture, proven against cat21-ord.
 *
 * It exists so an offer page can be driven end to end with a seller whose
 * ORDINALS address is distinct from the payment address they type. That
 * distinction is the whole point: `make-offer` once took the seller's address
 * from an ord lookup, which returns the ordinals address, and used it as the
 * payment address, so every URL-driven accept broke silently. A fixture where
 * the two coincide cannot catch that, so this one takes the owner as an
 * argument.
 */

import { describe, expect, it, beforeAll } from '@jest/globals';

import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../../src/network';

import {
  catInscriptionId,
  getCat21OrdOutputCats,
  getOrdInscription,
  waitForCatAtAddress,
  mineBlocks,
  rpc,
  seedListedCat,
  waitForElectrsSync,
  waitForOrdReady,
  waitForOrdSync,
} from './regtest-helpers';

beforeAll(async () => {
  await waitForOrdReady();
});

/** A fresh address the seller "owns", standing in for their ordinals identity. */
const freshAddress = (type: 'bech32' | 'bech32m' = 'bech32m'): string =>
  rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', type).trim();

describe('seedListedCat', () => {

  it('mints a real cat that cat21-ord reports at the address the caller chose', async () => {
    const owner = freshAddress();
    const cat = await seedListedCat({ ordinalsAddress: owner });

    expect(cat.sellerOrdinalsAddress).toBe(owner);
    expect(cat.vout).toBe(0);
    expect(cat.txid).toMatch(/^[0-9a-f]{64}$/);
    // The cat NUMBER, so a number-lookup page can be driven without reading
    // /cats and assuming an ordering.
    expect(typeof cat.catNumber).toBe('number');
    expect(cat.catNumber).toBeGreaterThanOrEqual(0);

    // cat21-ord is the authority, not our own return value.
    const indexed = await waitForCatAtAddress(cat.inscriptionId, owner);
    expect(indexed.address).toBe(owner);
    expect(indexed.value).toBe(546);
  });

  it('honours a non-546 size, which is what a size-preserving offer must be tested against', async () => {
    // A 546-only fixture is how an offer builder that hardcoded 546 stayed
    // green: at that size a preserved value and a hardcoded one coincide.
    const owner = freshAddress();
    const cat = await seedListedCat({ ordinalsAddress: owner, valueSats: 9_000 });

    expect(cat.value).toBe(9_000);
    expect((await waitForCatAtAddress(cat.inscriptionId, owner)).value).toBe(9_000);
  });

  it('gives each call a distinct cat, so a spec can hold a seller and a decoy', async () => {
    const [a, b] = [freshAddress(), freshAddress()];
    const first = await seedListedCat({ ordinalsAddress: a });
    const second = await seedListedCat({ ordinalsAddress: b });

    expect(first.txid).not.toBe(second.txid);
    expect(first.inscriptionId).not.toBe(second.inscriptionId);
    expect(first.catNumber).not.toBe(second.catNumber);
    expect((await waitForCatAtAddress(first.inscriptionId, a)).address).toBe(a);
    expect((await waitForCatAtAddress(second.inscriptionId, b)).address).toBe(b);
  });

  it('the owner address is genuinely the caller\'s, not one the helper picked', async () => {
    // The load-bearing property for an offer spec: O is chosen by the caller,
    // so it can be made distinct from the payment address P the page is typed
    // with. If the helper ever derived O itself, a page paying O instead of P
    // would look correct.
    const owner = freshAddress();
    const cat = await seedListedCat({ ordinalsAddress: owner });
    const wallet = JSON.parse(rpc('-rpcwallet=ordpool-e2e', 'getaddressinfo', owner)) as { ismine: boolean };

    expect(wallet.ismine).toBe(true);
    expect(cat.sellerOrdinalsAddress).toBe(owner);
    mineBlocks(1);
  });

  // Transfer and offer specs send assets back to wallet addresses, so the
  // shared wallet's coins can carry them. The funding coin must not hand such
  // an asset to the new cat's sat. Made deterministic here: the wallet's
  // LARGEST coin, the one the funding spends, carries a cat on its first sat.
  it('a cat on the first sat of the wallet coin it funds from stays in the wallet; the seeded output carries only its own cat', async () => {
    const W = '-rpcwallet=ordpool-e2e';
    const unspent = (JSON.parse(rpc(W, 'listunspent', '100')) as Array<{ txid: string; vout: number; amount: number }>)
      .sort((a, b) => b.amount - a.amount);
    const [a, b] = unspent;
    expect(b).toBeDefined();
    const total = Number((a.amount + b.amount - 0.001).toFixed(8));
    const raw = rpc('createrawtransaction',
      JSON.stringify([{ txid: a.txid, vout: a.vout }, { txid: b.txid, vout: b.vout }]),
      JSON.stringify([{ [freshAddress()]: total }]), '21', 'false');
    const signed = JSON.parse(rpc(W, 'signrawtransactionwithwallet', raw)) as { hex: string };
    const pollutingMint = rpc(W, 'sendrawtransaction', signed.hex).trim();
    // The funding takes only coins with 100 confirmations (listunspent 100),
    // as a coin a spec sent back has after a long lane; give it those.
    const tip = mineBlocks(100);
    await waitForElectrsSync(tip);
    await waitForOrdSync(tip);
    const pollutingCat = catInscriptionId(pollutingMint);
    expect((await getCat21OrdOutputCats(`${pollutingMint}:0`))).toEqual([pollutingCat]);

    try {
      const owner = freshAddress();
      const cat = await seedListedCat({ ordinalsAddress: owner });
      const pollutingNow = await getOrdInscription(pollutingCat);
      const pollutingOwner = JSON.parse(rpc(W, 'getaddressinfo', pollutingNow.address)) as { ismine: boolean };
      expect({
        seededOutputCats: await getCat21OrdOutputCats(`${cat.txid}:0`),
        pollutingCatInWallet: pollutingOwner.ismine,
      }).toEqual({ seededOutputCats: [cat.inscriptionId], pollutingCatInWallet: true });
    } finally {
      // Move the polluting cat out of the shared wallet so no later spec funds
      // from it. Only a coin that pays the sweep's fee itself is swept; on a
      // failed run the cat can sit on the 546-sat output, and the assertion
      // above is then the error to report.
      const where = (await getOrdInscription(pollutingCat)).satpoint.split(':');
      const coin = (JSON.parse(rpc(W, 'listunspent', '0')) as Array<{ txid: string; vout: number; amount: number }>)
        .find((u) => u.txid === where[0] && u.vout === Number(where[1]));
      if (coin && coin.amount > 0.001) {
        const away = btc.p2wpkh(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true), toScureNetwork(Network.Regtest)).address!; // why: p2wpkh always yields an address
        const sweep = rpc('createrawtransaction', JSON.stringify([{ txid: coin.txid, vout: coin.vout }]),
          JSON.stringify([{ [away]: Number((coin.amount - 0.0001).toFixed(8)) }]));
        const sweepSigned = JSON.parse(rpc(W, 'signrawtransactionwithwallet', sweep)) as { hex: string };
        rpc(W, 'sendrawtransaction', sweepSigned.hex);
        mineBlocks(1);
      }
    }
  });
});
