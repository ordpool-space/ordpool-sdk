/**
 * Inscribing onto a sat that sits less than a dust limit into its coin.
 *
 * Such a sat leaves the sats in front of it as an output too small to relay, so
 * ord pulls a further wallet input in to pad it. The orchestrator sources that
 * coin itself: this drives the whole thing on chain and then asks stock ord
 * whether the inscription really landed on the sat we asked for, which is the
 * only thing that proves the padded commit was built right.
 */

import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { describe, expect, it, beforeAll, afterAll } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import {
  InscribeMintOrchestrator,
  type InscribeOrchestratorDeps,
  type InscribeSnapshot,
} from '../../src/inscribe/inscribe-mint-orchestrator';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { Network } from '../../src/network';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl,
  ordStockUrl,
  ordUrl,
  fundUninscribed,
  getStockOrdOutput,
  getStockOrdOutputInscriptions,
  mineBlocks,
  rpc,
  waitForEsploraSync,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdStockInscription,
  waitForUtxoAt,
  mempoolApiUrl,
} from './regtest-helpers';
import { openSendsWithoutNode } from '../../src/testing/open-sends';

const FEE_RATE = 5;
/** The sat sits 100 into its coin; a taproot output's floor is 330. */
const SAT_OFFSET = 100;
const SHORTFALL = 230;
const SAT_COIN_SATS = 9_000;
const PADDING_COIN_SATS = 1_000;

function newWalletTaproot(): { address: string; script: Uint8Array; internalKey: Uint8Array } {
  const address = rpc('-rpcwallet=ordpool-e2e', 'getnewaddress', '', 'bech32m').trim();
  const info = JSON.parse(rpc('-rpcwallet=ordpool-e2e', 'getaddressinfo', address)) as {
    desc: string; scriptPubKey: string;
  };
  const m = /tr\((?:\[[^\]]+\])?([0-9a-f]{64})\)/i.exec(info.desc);
  if (!m) throw new Error(`cannot parse tr() internal key from descriptor: ${info.desc}`);
  return { address, script: hex.decode(info.scriptPubKey), internalKey: hex.decode(m[1]) };
}

/** Core signs and finalizes: every input of this commit is one of its own. */
function walletSign(unsigned: { base64: string; hex: string }): Promise<string> {
  const processed = JSON.parse(rpc(
    '-rpcwallet=ordpool-e2e', '-named', 'walletprocesspsbt',
    `psbt=${unsigned.base64}`, 'sign=true', 'finalize=true',
  )) as { psbt: string; complete: boolean };
  if (!processed.complete) throw new Error('walletprocesspsbt did not complete the commit');
  return Promise.resolve(processed.psbt);
}

function waitFor(o: InscribeMintOrchestrator, pred: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  return new Promise((resolve) => {
    let unsub: () => void = () => {};
    unsub = o.subscribe((s) => { if (pred(s)) { unsub(); resolve(s); } });
  });
}

let home: ReturnType<typeof newWalletTaproot>;
let satCoin: { txid: string; vout: number; value: number };
/** The sat 100 sats into the sat coin, per ord's own ranges. */
let chosenSat: number;
let payment: { fundingAddr: string; fundingPubkey: Uint8Array; utxo: { txid: string; vout: number; value: number } };
let paddingCoin: { txid: string; vout: number; value: number };

beforeAll(async () => {
  await waitForOrdStockReady();

  // The sat's coin: taproot, at an address Core holds the key for. The wallet
  // pool can hand back sats an earlier run already inscribed, which would make
  // this a reinscription, so keep asking until the coin is clean (the same
  // retry `fundUninscribed` uses for the payment side).
  let clean = false;
  for (let attempt = 0; attempt < 8 && !clean; attempt++) {
    home = newWalletTaproot();
    rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', home.address, (SAT_COIN_SATS / 1e8).toFixed(8));
    const satTip = mineBlocks(1);
    await waitForEsploraSync(satTip);
    await waitForOrdStockSync(satTip);
    const found = await waitForUtxoAt(home.address, SAT_COIN_SATS);
    satCoin = { txid: found.txid, vout: found.vout, value: found.value };
    clean = (await getStockOrdOutputInscriptions(`${satCoin.txid}:${satCoin.vout}`)).length === 0;
  }
  if (!clean) throw new Error('no un-inscribed taproot coin for the sat source after 8 attempts');

  let tip: number;
  const { sat_ranges } = await getStockOrdOutput(`${satCoin.txid}:${satCoin.vout}`);
  expect(sat_ranges[0][1] - sat_ranges[0][0]).toBeGreaterThan(SAT_OFFSET);
  chosenSat = sat_ranges[0][0] + SAT_OFFSET;

  // The payment side: one coin to fund the fee, one small one to pad with.
  // The sat coin sits at an address of the wallet that pays here (its address
  // comes from `getnewaddress`), so Core's coin selection could spend it, and
  // the commit would then fail with `missing-inputs` (run 48252912062). It
  // stays locked from here on.
  rpc('-rpcwallet=ordpool-e2e', 'lockunspent', 'false', JSON.stringify([{ txid: satCoin.txid, vout: satCoin.vout }]));
  payment = await fundUninscribed();

  // LOCK the payment coin before minting the padding one. fundUninscribed takes
  // its address from `getnewaddress` on the ordpool-e2e wallet, so the coin it
  // returns is wallet-owned, and the `sendtoaddress` below is funded by Core's
  // automatic coin selection over that same wallet. Core is free to pick this
  // very coin as the input, which spends it, and the commit later fails to
  // broadcast with `bad-txns-inputs-missingorspent`. It only happens when
  // selection lands on this coin, so it fails intermittently and for a reason
  // that points nowhere near the code under test.
  rpc('-rpcwallet=ordpool-e2e', 'lockunspent', 'false', JSON.stringify([{ txid: payment.utxo.txid, vout: payment.utxo.vout }]));

  rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', payment.fundingAddr, (PADDING_COIN_SATS / 1e8).toFixed(8));
  tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdStockSync(tip);
  const small = await waitForUtxoAt(payment.fundingAddr, PADDING_COIN_SATS);
  paddingCoin = { txid: small.txid, vout: small.vout, value: small.value };
});

afterAll(() => {
  // Release each lock still held, so a locked coin cannot starve a later
  // spec's selection. A coin the test spent is no longer listed as locked and
  // is skipped.
  for (const coin of [payment?.utxo, satCoin]) {
    if (coin === undefined) continue;
    const outpoint = JSON.stringify([{ txid: coin.txid, vout: coin.vout }]);
    const locked = (JSON.parse(rpc('-rpcwallet=ordpool-e2e', 'listlockunspent')) as Array<{ txid: string; vout: number }>)
      .some((l) => l.txid === coin.txid && l.vout === coin.vout);
    if (locked) rpc('-rpcwallet=ordpool-e2e', 'lockunspent', 'true', outpoint);
  }
});

describe('a sat below the dust floor of its coin, padded by a coin the SDK sources', () => {
  it('sources the padding coin, builds the padded commit, and ord finds the inscription on that exact sat', async () => {
    const deps: InscribeOrchestratorDeps = {
      openSends: openSendsWithoutNode(),
      getUtxos: async () => [
        { ...payment.utxo, status: { confirmed: true } },
        { ...paddingCoin, status: { confirmed: true } },
      ],
      scan: { classify: async () => 'clean' },
      // Where assets sit on a coin the inscription spends for its own sake;
      // read only for a coin the scan does not call clean.
      catUtxoContent: new UtxoContentScanner({
        mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
      }),
      transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
      network: Network.Regtest,
    };
    const o = new InscribeMintOrchestrator(deps);
    await o.setWallet({
      type: KnownOrdinalWalletType.xpub,
      ordinalsAddress: home.address,
      paymentAddress: payment.fundingAddr,
      paymentPublicKey: hex.encode(payment.fundingPubkey),
    });
    o.setFeeRate(FEE_RATE);
    o.setContent({
      source: { kind: 'file', body: new TextEncoder().encode('on a padded sat'), contentType: 'text/plain' },
      satTarget: {
        kind: 'in-utxo',
        utxo: {
          txid: satCoin.txid, vout: satCoin.vout, value: satCoin.value,
          scriptPubKey: home.script, tapInternalKey: home.internalKey,
          address: home.address, offset: SAT_OFFSET,
        },
        offset: SAT_OFFSET,
      },
    });

    // The orchestrator picks the small coin, not the 1 BTC one.
    const withPadding = await waitFor(o, (s) => s.padding !== null || s.errorMessage !== null);
    expect(withPadding.errorMessage).toBeNull();
    expect(withPadding.padding).toEqual({
      utxo: { ...paddingCoin, status: { confirmed: true } },
      shortfallSats: SHORTFALL,
      automatic: true,
    });

    await waitFor(o, (s) => s.simulations.length > 0 && s.simulations[0].preview !== null);
    const result = await o.mint(walletSign);
    expect(o.getSnapshot().state).toBe('success');

    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdStockSync(tip);

    // The padding output: the padding coin's whole value plus the sats in
    // front of the chosen one, returned to the sat coin's own address.
    const commit = btc.Transaction.fromRaw(hex.decode(rpc('getrawtransaction', result.commitTxId)));
    const padded = Array.from({ length: commit.outputsLength }, (_, i) => commit.getOutput(i))
      .find((out) => Number(out.amount) === PADDING_COIN_SATS + SAT_OFFSET);
    expect(padded).toBeDefined();
    expect(hex.encode(padded!.script!)).toBe(hex.encode(home.script));

    // ord's own index: the inscription is on the sat we asked for, not on the
    // coin's first sat, which is what an unpadded or misaligned commit gives.
    const insc = await waitForOrdStockInscription(`${result.revealTxId}i0`);
    expect(insc.sat).toBe(chosenSat);
  });
});
