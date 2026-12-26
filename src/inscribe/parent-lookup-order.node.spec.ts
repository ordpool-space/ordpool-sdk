/**
 * @test-kind unit
 * Real:   InscribeMintOrchestrator, the parent lookup and its ownership check
 * Faked:  `fetch`, answering in ord's `/inscription` and `/output` shapes when the test lets it; the coin list, scan and coin read
 * Proves: the parents on the snapshot are those of the batch and the account that are set now, in whatever order the
 *         lookups answer, and an answer for another account is never used again
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { nothingOnCoinPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { scanWithParents } from '../testing/parent-scan.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { InscribeMintOrchestrator, type InscribeSnapshot } from './inscribe-mint-orchestrator.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const walletOf = (pub: string) => ({
  type: KnownOrdinalWalletType.xpub, paymentPublicKey: pub, ordinalsPublicKey: pub,
  paymentAddress: btc.p2wpkh(hex.decode(pub), btc.NETWORK).address!, ordinalsAddress: btc.p2tr(hex.decode(pub.slice(2)), undefined, btc.NETWORK).address!,
});
const MINE = walletOf('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const OTHER = walletOf('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
const [A, B] = ['a', 'b'].map((c) => ({ id: `${c.repeat(64)}i0`, utxo: { txid: c.repeat(64), vout: 0 } }));

/** Every request ord got, answered when the test says so; each parent belongs to MINE. */
let open: Array<{ url: string; answer: () => void }>;
const realFetch = globalThis.fetch;
beforeEach(() => {
  open = [];
  globalThis.fetch = jest.fn((url: unknown) => new Promise<Response>((resolve) => {
    const [, kind, id] = String(url).match(/\/(inscription|output)\/([0-9a-f]{64})/)!;
    const body = kind === 'output'
      ? { value: 10_000, address: MINE.ordinalsAddress, script_pubkey: hex.encode(btc.p2tr(hex.decode(MINE.ordinalsPublicKey.slice(2)), undefined, btc.NETWORK).script) }
      : { satpoint: `${id}:0:0`, address: MINE.ordinalsAddress, value: 10_000 };
    open.push({ url: String(url), answer: () => resolve(new Response(JSON.stringify(body))) });
  })) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const turns = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Answers what is open, and what that leads to, for the lookups `which` names. */
const answer = async (which: (url: string) => boolean = () => true) => {
  for (let i = 0; i < 4; i++) {
    const now = open.filter((q) => which(q.url));
    open = open.filter((q) => !now.includes(q));
    now.forEach((q) => q.answer());
    await turns();
  }
};
const of = (parent: { utxo: { txid: string } }) => (url: string) => url.includes(parent.utxo.txid);

const batch = (parentIds?: string[]) => ({
  mode: 'separate-outputs' as const, inscriptions: [{ source: { kind: 'file' as const, body: new TextEncoder().encode('child'), contentType: 'text/plain' } }], ...(parentIds ? { parentIds } : {}),
});
const start = async () => {
  const o = new InscribeMintOrchestrator({
    openSends: openSendsWithoutNode(),
    catUtxoContent: nothingOnCoinPort, getUtxos: async () => [{ txid: 'c'.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } }],
    scan: scanWithParents([A, B]), transport: recordingInscribeTransport(), network: Network.Mainnet, ordBaseUrl: 'https://ord.test', fundingTopology: 'derive',
  });
  await o.setWallet(MINE);
  o.setFeeRate(10);
  return o;
};
const parentIds = (s: InscribeSnapshot) => s.parents?.map((p) => p.id) ?? null;

describe('InscribeMintOrchestrator: a parent lookup belongs to the batch and the account it was started for', () => {
  it('the answer for the batch before comes last: the parents stay those of the batch set now', async () => {
    const o = await start();
    o.setBatch(batch([A.id]));
    await turns();
    o.setBatch(batch([B.id]));
    await turns();
    await answer(of(B));
    expect(parentIds(o.getSnapshot())).toEqual([B.id]);
    await answer(of(A));
    expect(parentIds(o.getSnapshot())).toEqual([B.id]);
  });

  it.each([['a batch without parents', batch()], ['no batch', null]])('the answer comes after %s was set: no parents', async (_what, next) => {
    const o = await start();
    o.setBatch(batch([A.id]));
    await turns();
    o.setBatch(next);
    await answer();
    expect(parentIds(o.getSnapshot())).toBeNull();
  });

  it('another account with the same parent: asked again for it, and refused as not its own at every fee rate', async () => {
    const o = await start();
    o.setBatch(batch([A.id]));
    await turns();
    const before = open;
    open = [];
    await o.setWallet(OTHER);
    o.setFeeRate(11);
    o.setBatch(batch([A.id]));
    await turns();
    const now = open;
    open = before;
    await answer();
    open = now;
    await answer();
    const refused = o.getSnapshot();
    o.setFeeRate(12);
    await turns();
    await answer();
    const again = o.getSnapshot();
    expect([refused, again].map((s) => ({ code: s.failureCode, parents: parentIds(s) }))).toEqual([
      { code: 'parent-not-owned', parents: null }, { code: 'parent-not-owned', parents: null },
    ]);
  });

  it('a batch without parents set right after the click: the snapshot shows its parents, not those being signed', async () => {
    const o = await start();
    o.setBatch(batch([A.id]));
    await turns();
    await answer();
    expect(parentIds(o.getSnapshot())).toEqual([A.id]);
    const minting = o.mint(async () => { throw new Error('not signed'); }).catch(() => undefined);
    o.setBatch(batch());
    await minting;
    await answer();
    expect(parentIds(o.getSnapshot())).toBeNull();
  });
});
