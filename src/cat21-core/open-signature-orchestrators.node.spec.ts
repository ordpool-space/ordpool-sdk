/**
 * @test-kind unit
 * Real:   WalletService, the mint, transfer, create-bid, accept-bid and inscribe orchestrators, the watch-only signer, keys and signatures
 * Faked:  the coins, the scan, the broadcast answer, the person at the wallet
 * Proves: a wallet that is disconnected or switched while it signs leaves the page busy and told; its signature sends
 *         and stores nothing; switched back it counts; once sending began the result is reported; no answer locks no
 *         page; a wallet that does not know the site is told as such and forgotten, also in the storage, and what was
 *         kept to send stays; what may be out stays on the page's list whatever the wallet does; the same content is not
 *         inscribed again unasked, also after a reload
 */
import { historyTx } from '../history/history-tx.fixtures.js';
import { recordWalletHistory } from '../history/wallet-history-store.js';
import { awaitsClick } from '../cat21-core/awaits-click.js';
import { forgetOwnSpendsForTests } from '../cat21-core/own-spends.js';
import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { inscribeSentNothing } from '../inscribe/inscribe-errors.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { config, firstValueFrom, skip } from 'rxjs';

import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import type { CoinReader } from '../inscribe/amount-back.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { WalletRequestError } from '../wallet/wallet-error.js';
import { signRefusal, WalletNotConnectedError } from '../wallet/wallet-not-connected.js';
import { WalletService } from '../wallet/wallet.service.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { normalizeInscriptionId } from './inscription-id.js';
import { ONE_CAT_ID, oneCatUtxoPort, unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { OpenSignature, REQUEST_LEFT_OPEN, WalletLeftError } from './open-signature.js';
import { failureOutlivesWallet } from '../cat21-broadcast/tx-failure-message.js';
import { FEE_RAISED_KEEP_PAGE, KEEP_FIRST_FEE, OPEN_INSCRIBE_REMADE, OpenSends } from '../history/open-sends.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

// Every flow that asks for a signature, with real keys: the watch-only signer
// hands the unsigned PSBT to a prompt, and the test decides when the signed one
// comes back and what happened to the wallet meanwhile.

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const ORDINALS_KEY = new Uint8Array(32).fill(0xcd);
const BUYER_KEY = new Uint8Array(32).fill(0x01);

function keysToWallet(payment: Uint8Array, ordinals: Uint8Array) {
  const paymentPublicKey = secp256k1.getPublicKey(payment, true);
  const ordinalsPublicKey = schnorr.getPublicKey(ordinals);
  return {
    type: KnownOrdinalWalletType.xpub,
    paymentAddress: btc.p2wpkh(paymentPublicKey, btc.NETWORK).address!,
    paymentPublicKey: hex.encode(paymentPublicKey),
    ordinalsAddress: btc.p2tr(ordinalsPublicKey, undefined, btc.NETWORK).address!,
    ordinalsPublicKey: hex.encode(ordinalsPublicKey),
  };
}
type Wallet = ReturnType<typeof keysToWallet>;
const wallet = keysToWallet(PAYMENT_KEY, ORDINALS_KEY);
const otherAccount = keysToWallet(new Uint8Array(32).fill(0x11), new Uint8Array(32).fill(0x12));
/** Only the payment address differs, as when a wallet switches its payment address type. */
const otherPayment = keysToWallet(new Uint8Array(32).fill(0x11), ORDINALS_KEY);

/** The first account's keys and addresses in another wallet, as when one seed is in both. */
const otherWallet = { ...wallet, type: KnownOrdinalWalletType.xverse };

const coin: TxnOutput = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };
const CAT_SCRIPT = btc.p2tr(schnorr.getPublicKey(ORDINALS_KEY), undefined, btc.NETWORK).script;

type Prompt = (unsigned: { base64: string; hex: string }) => Promise<string>;

/** What the wallet does with the unsigned PSBT when the person confirms. */
const signWith = (keys: Uint8Array[], finalize: 'final' | 'half-signed') => (unsigned: string): string => {
  const tx = btc.Transaction.fromPSBT(base64.decode(unsigned), { allowUnknownInputs: true, allowUnknownOutputs: true });
  // A wallet knows the key behind its own taproot coin; a bid names only the script.
  for (let i = 0; i < tx.inputsLength; i++) {
    const { witnessUtxo, finalScriptWitness } = tx.getInput(i);
    if (!finalScriptWitness && witnessUtxo && hex.encode(witnessUtxo.script) === hex.encode(CAT_SCRIPT)) {
      tx.updateInput(i, { tapInternalKey: schnorr.getPublicKey(ORDINALS_KEY) }, true);
    }
  }
  for (const key of keys) tx.sign(key, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
  if (finalize === 'final') tx.finalize();
  return base64.encode(tx.toPSBT());
};

/** The least of an orchestrator these tests touch. */
interface Orchestrator {
  setWallet(w: Wallet | null): Promise<void> | void;
  abandonSignature(): boolean;
  subscribe(l: (s: Snapshot) => void): () => void;
  getSnapshot(): Snapshot;
}
interface Snapshot {
  canRetryAsIs: boolean;
  state: string;
  requestLeftOpen: string | null;
  isSigned: boolean;
  failureCode: string | null;
  userMessage: string | null;
}

/** What left the page, and a hold on the sending itself. */
interface Outside { sent: string[]; beforeAnswer: Promise<void> }

interface Flow {
  name: string;
  busy: string;
  sign(unsigned: string): string;
  published?: true;
  start(out: Outside, open?: OpenSends): { o: Orchestrator; fill(): Promise<void>; act(p: Prompt): Promise<unknown> };
}

const until = (o: Orchestrator, pred: (s: never) => boolean) => new Promise<void>((resolve) => {
  const seen = (s: Snapshot) => { if (pred(s as never)) resolve(); };
  o.subscribe(seen);
});
const common = { getUtxos: async () => [coin], scan: { classify: async () => 'clean' as const }, network: Network.Mainnet };
const send = (out: Outside) => async (txHex: string) => { out.sent.push(txHex); await out.beforeAnswer; return txidOf(txHex); };

function bidOnTheCat(priceSats = 21_000): string {
  const buyer = secp256k1.getPublicKey(BUYER_KEY, true);
  const buyerAddress = btc.p2wpkh(buyer, btc.NETWORK).address!;
  const built = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Mainnet,
    sellerInput: { ...CAT, scriptPubKey: CAT_SCRIPT },
    buyerInputs: [prepareBidBuyerInput({
      utxo: { ...coin, txid: 'b'.repeat(64) }, paymentPublicKey: buyer, paymentAddress: buyerAddress, isSimulation: false, network: Network.Mainnet,
    })],
    destinations: {
      buyerReceiveAddress: btc.p2tr(schnorr.getPublicKey(BUYER_KEY), undefined, btc.NETWORK).address!,
      sellerPaymentAddress: wallet.paymentAddress,
      buyerChangeAddress: buyerAddress,
    },
    priceSats,
    feeSats: 1_000,
  });
  const tx = btc.Transaction.fromPSBT(built.psbt);
  tx.signIdx(BUYER_KEY, 1);
  return base64.encode(tx.toPSBT());
}

const FLOWS: Flow[] = [
  {
    name: 'mint', busy: 'minting', sign: signWith([PAYMENT_KEY], 'final'),
    start(out, open = openSendsWithoutNode()) {
      const o = new Cat21MintOrchestrator({ openSends: open, txStatus: async () => 'missing', history: memoryWalletHistory(), ...common, catUtxoContent: unreadCatUtxoPort, broadcast: send(out) });
      return {
        o,
        fill: async () => { o.setFeeRate(10); await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto'); },
        act: (p) => o.mint(p),
      };
    },
  },
  {
    name: 'transfer', busy: 'transferring', sign: signWith([PAYMENT_KEY, ORDINALS_KEY], 'final'),
    start(out, open = openSendsWithoutNode()) {
      const o = new Cat21TransferOrchestrator({ openSends: open, history: null, txStatus: async () => 'missing', ...common, catUtxoContent: oneCatUtxoPort, broadcast: send(out) });
      return {
        o,
        fill: async () => {
          o.setCatUtxo({ ...CAT, catNumber: 42, catId: 'a'.repeat(64) });
          o.setRecipientAddress(otherAccount.ordinalsAddress);
          o.setFeeRate(10);
          await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.simulation !== null);
        },
        act: (p) => o.transfer(p),
      };
    },
  },
  {
    name: 'create bid', busy: 'creating', sign: signWith([PAYMENT_KEY], 'half-signed'), published: true,
    start(out) {
      const o = new Cat21CreateBidOrchestrator({ history: null, txStatus: async () => 'missing', ...common, catUtxoContent: oneCatUtxoPort });
      return {
        o,
        fill: async () => {
          o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
          o.setTargetCat({ ...CAT, catNumber: 42, scriptPubKey: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(otherAccount.ordinalsAddress)) });
          o.setSellerPaymentAddress(otherAccount.paymentAddress);
          o.setPriceSats(21_000);
          o.setFeeRate(10);
          await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.simulation !== null);
        },
        // The page publishes what createBid() hands out.
        act: async (p) => { const bid = await o.createBid(p); out.sent.push(bid.hex); },
      };
    },
  },
  {
    name: 'accept bid', busy: 'accepting', sign: signWith([ORDINALS_KEY], 'final'),
    start(out, open = openSendsWithoutNode()) {
      const o = new Cat21AcceptBidOrchestrator({ openSends: open, txStatus: async () => 'missing',
        catUtxoContent: oneCatUtxoPort, network: Network.Mainnet,
        broadcast: async (txHex) => ({ txid: await send(out)(txHex), channel: 'mempool' }),
      });
      return {
        o,
        fill: async () => {
          o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
          o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
          o.setExpectedSellerPaymentAddress(toPaymentAddress(wallet.paymentAddress));
          o.setFloorPriceSats(21_000);
          o.setPastedBid(bidOnTheCat());
        },
        act: (p) => o.acceptBid(p),
      };
    },
  },
  ...(['single', 'batch'] as const).map((kind): Flow => ({
    name: `inscribe ${kind}`, busy: 'minting', sign: signWith([PAYMENT_KEY], 'final'),
    start(out, open = openSendsWithoutNode()) {
      const transport = recordingInscribeTransport();
      const o = new InscribeMintOrchestrator({
        openSends: open,
        ...common, catUtxoContent: unreadCatUtxoPort,
        transport: {
          ...transport,
          history: {
            earlier: null,
            storage: {
              ...transport.history.storage,
              // A stored pair is sent again later, so storing it counts as sending. An export is not: its reveal goes out only after its commit.
              save: async (h) => {
                await transport.history.storage.save(h);
                if (transport.history.entries.some((e) => e.status !== 'exported')) out.sent.push('stored');
              },
            },
          },
          submitPackage: async (hexes) => { out.sent.push(...hexes); await out.beforeAnswer; return transport.submitPackage(hexes); },
          sendTransaction: async (txHex) => { out.sent.push(txHex); await out.beforeAnswer; return transport.sendTransaction(txHex); },
        },
      });
      const file = { source: { kind: 'file' as const, body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } };
      return {
        o: o as unknown as Orchestrator,
        fill: async () => {
          if (kind === 'single') o.setContent(file); else o.setBatch({ mode: 'separate-outputs', inscriptions: [file, file] });
          o.setFeeRate(10);
          await until(o as unknown as Orchestrator, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
        },
        // The page shows what is open for this content and the person confirms it.
        act: (p) => o.mint(p, { repeats: o.getSnapshot().openInscribes }),
      };
    },
  })),
];

/** The prompt was open, so the wallet outside the browser may have sent what it was asked to sign. */
const LEFT_AFTER_EXPORT = 'You disconnected the wallet or switched accounts before it signed. Check your wallet activity before you try again: if you sent this before, it may already be on its way. Connect it and try again.';
const PUBLISHED_NOTHING = 'You disconnected the wallet or switched accounts before it signed, so nothing was published. Connect it and try again.';

describe.each(FLOWS)('$name: the wallet changes while its signature is open', (flow) => {
  /** Connected, filled, clicked: the prompt is open and `signNow` answers it. */
  async function asked(beforeAnswer: Promise<void> = Promise.resolve()) {
    const out: Outside = { sent: [], beforeAnswer };
    const { o, fill, act } = flow.start(out);
    const click = async () => {
      await o.setWallet(wallet);
      await fill();
      let opened!: (signNow: () => void) => void;
      const prompt = new Promise<() => void>((resolve) => { opened = resolve; });
      const result = act((unsigned) => new Promise((resolve) => {
        opened(() => resolve(flow.sign(unsigned.base64)));
      })).then(() => 'done', (err: unknown) => err);
      return { result, signNow: await prompt };
    };
    return { o, out, click, ...await click() };
  }
  const shown = (o: Orchestrator) => { const s = o.getSnapshot(); return { state: s.state, requestLeftOpen: s.requestLeftOpen }; };
  const left = flow.published
    ? { state: 'error', failureCode: 'wallet-left-unpublished', userMessage: PUBLISHED_NOTHING, requestLeftOpen: null }
    : { state: 'error', failureCode: 'wallet-left', userMessage: LEFT_AFTER_EXPORT, requestLeftOpen: null };

  it('stays connected: signed and out', async () => {
    const { o, out, result, signNow } = await asked();
    expect(shown(o)).toEqual({ state: flow.busy, requestLeftOpen: null });
    signNow();
    expect(await result).toBe('done');
    expect(o.getSnapshot().state).toBe('success');
    expect(out.sent.length).toBeGreaterThan(0);
  });

  it('isSigned: from the signature to the result', async () => {
    const { o, result, signNow } = await asked();
    const seen: Array<[string, boolean]> = [];
    o.subscribe(({ state, isSigned }) => {
      const last = seen[seen.length - 1];
      if (last?.[0] !== state || last[1] !== isSigned) seen.push([state, isSigned]);
    });
    signNow();
    await result;
    expect(seen).toEqual([[flow.busy, false], [flow.busy, true], ['success', false]]);
  });

  it.each([
    ['disconnected', null, REQUEST_LEFT_OPEN.disconnected],
    ['switched to another account', otherAccount, REQUEST_LEFT_OPEN.switched],
    ['switched to another payment address', otherPayment, REQUEST_LEFT_OPEN.switched],
    ['connected another wallet', otherWallet, REQUEST_LEFT_OPEN.otherWallet],
  ])('%s: the page stays busy and says so, and the signature is thrown away', async (_what, next, sentence) => {
    const { o, out, result, signNow } = await asked();
    await o.setWallet(next);
    expect(shown(o)).toEqual({ state: flow.busy, requestLeftOpen: sentence });
    signNow();
    expect(await result).toBeInstanceOf(WalletLeftError);
    expect(o.getSnapshot()).toMatchObject(left);
    expect(out.sent).toEqual([]);
    await o.setWallet(next);
    expect(o.getSnapshot()).toMatchObject(left);
    await o.setWallet(null);
    await o.setWallet(wallet);
    expect(o.getSnapshot()).toMatchObject({ failureCode: null, userMessage: null });
  });

  it.each([['switched', otherAccount], ['disconnected', null]])('%s and back: the signature counts', async (_what, between) => {
    const { o, out, result, signNow } = await asked();
    await o.setWallet(between);
    await o.setWallet(wallet);
    expect(shown(o)).toEqual({ state: flow.busy, requestLeftOpen: null });
    signNow();
    expect(await result).toBe('done');
    expect(o.getSnapshot().state).toBe('success');
    expect(out.sent.length).toBeGreaterThan(0);
  });

  it('no answer any more: given up, a late signature goes nowhere, and the next try works', async () => {
    const { o, out, click, result, signNow } = await asked();
    expect(o.abandonSignature()).toBe(false); // still connected: the wallet can answer
    await o.setWallet(null);
    expect(o.abandonSignature()).toBe(true);
    expect(await result).toBeInstanceOf(WalletLeftError);
    expect(o.getSnapshot()).toMatchObject(left);

    const second = await click();
    signNow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(out.sent).toEqual([]);
    expect(shown(o)).toEqual({ state: flow.busy, requestLeftOpen: null });
    expect(o.getSnapshot().isSigned).toBe(false); // the late signature belongs to the first try
    second.signNow();
    expect(await second.result).toBe('done');
    expect(o.getSnapshot().state).toBe('success');
  });

  // A bid is handed to the page and not sent by the SDK.
  if (!flow.published) {
    it('disconnected once sending began: it runs to its end and the result is reported', async () => {
      let answer!: () => void;
      const { o, out, result, signNow } = await asked(new Promise((resolve) => { answer = resolve; }));
      signNow();
      while (!out.sent.some((x) => x !== 'stored')) await new Promise((resolve) => setTimeout(resolve, 1));
      await o.setWallet(null);
      expect(shown(o)).toEqual({ state: flow.busy, requestLeftOpen: null });
      expect(o.abandonSignature()).toBe(false);
      answer();
      expect(await result).toBe('done');
      expect(o.getSnapshot().state).toBe('success');
    });
  }
});

describe('inscribe on a chosen sat: the wallet is asked twice', () => {
  const onAChosenSat = (): Parameters<InscribeMintOrchestrator['setBatch']>[0] => ({ mode: 'satpoints', inscriptions: [{
    source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' },
    satpoint: { txid: 'd'.repeat(64), vout: 0, value: 20_000, scriptPubKey: CAT_SCRIPT, tapInternalKey: schnorr.getPublicKey(ORDINALS_KEY) },
    destination: wallet.ordinalsAddress,
  }] });

  /** Clicked, with the first request open; `prompts` counts the requests that reached the person. */
  async function askedForTheFirst(transport = recordingInscribeTransport()) {
    const sent: string[] = [];
    const o = new InscribeMintOrchestrator({
      openSends: openSendsWithoutNode(),
      ...common, catUtxoContent: unreadCatUtxoPort,
      transport: { ...transport, submitPackage: async (hexes) => { sent.push(...hexes); return transport.submitPackage(hexes); } },
    });
    const prompts: Array<() => void> = [];
    const closed: Array<() => void> = [];
    const click = async () => {
      await o.setWallet(wallet);
      o.setBatch(onAChosenSat());
      o.setFeeRate(10);
      await until(o as unknown as Orchestrator, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
      const before = prompts.length;
      // A wallet outside the browser signs the reveal first, which spends the chosen coin, then the commit, which spends the payment coin.
      const result = o.mint((unsigned) => new Promise((resolve, reject) => {
        closed.push(() => reject(new Error('User rejected request')));
        const key = prompts.length === before ? ORDINALS_KEY : PAYMENT_KEY;
        prompts.push(() => resolve(signWith([key], 'half-signed')(unsigned.base64)));
      }), { repeats: o.getSnapshot().openInscribes })
        .then(() => 'done', (err: unknown) => err);
      while (prompts.length === before) await tick();
      return { result };
    };
    return { o, sent, prompts, closed, click, history: transport.history, ...await click() };
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
  /** Long enough for a second request to open if one were coming. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('stays connected: the reveal is signed and stored before the commit is handed out, then the pair is out', async () => {
    const { o, sent, prompts, result, history } = await askedForTheFirst();
    expect([o.getSnapshot().signing, history.entries]).toEqual([{ step: 1, of: 2, what: 'satpoint-inputs' }, []]);
    prompts[0]();
    while (prompts.length < 2) await tick();
    expect(o.getSnapshot().signing).toEqual({ step: 2, of: 2, what: 'commit' });
    const [stored] = history.entries;
    expect([history.entries.length, stored.status]).toEqual([1, 'exported']);
    prompts[1]();
    expect([await result, sent.length]).toEqual(['done', 2]);
    expect(stored).toMatchObject({ commit: { hex: null }, reveal: { hex: sent[1] } });
  });

  it('isSigned: only after the second signature, and already while the node checks the pair', async () => {
    const transport = recordingInscribeTransport();
    let check!: () => void;
    const checked = new Promise<void>((resolve) => { check = resolve; });
    let isAsked = false;
    const { o, sent, prompts, result } = await askedForTheFirst({
      ...transport, testPackage: async (hexes) => { isAsked = true; await checked; return transport.testPackage(hexes); },
    });
    const at = () => [o.getSnapshot().state, o.getSnapshot().isSigned];
    expect(at()).toEqual(['minting', false]);
    prompts[0]();
    while (prompts.length < 2) await tick();
    expect(at()).toEqual(['minting', false]);
    prompts[1]();
    while (!isAsked) await tick();
    expect([at(), sent]).toEqual([['minting', true], []]);
    // The wallet goes before anything was sent: the page says that instead.
    await o.setWallet(null);
    expect([at(), o.getSnapshot().requestLeftOpen]).toEqual([['minting', false], REQUEST_LEFT_OPEN.disconnected]);
    await o.setWallet(wallet);
    expect(at()).toEqual(['minting', true]);
    check();
    expect([await result, at()]).toEqual(['done', ['success', false]]);
  });

  it.each([
    ['nothing is out yet', false],
    ['the wallet sent the first transaction itself, and the person gave up', true],
  ])('a listener of the page that throws once everything is signed stops nothing, and its error is reported: %s', async (_, isCommitOut) => {
    const reported: unknown[] = [];
    config.onUnhandledError = (err) => { reported.push(err); };
    try {
      const transport = recordingInscribeTransport();
      const out: string[] = [];
      const { o, sent, prompts, result, history } = await askedForTheFirst({
        ...transport,
        ...(isCommitOut ? {
          testPackage: async (hexes: readonly string[]) => (await transport.testPackage(hexes)).map((r, i) => (hexes.length === 2 && i === 0 ? { ...r, allowed: false, 'reject-reason': 'txn-already-in-mempool' } : r)),
        } : {}),
        sendTransaction: async (txHex) => { out.push(txHex); return transport.sendTransaction(txHex); },
      });
      const broken = new Error('the page could not show it');
      let isLate = false;
      o.subscribe((s) => { if (s.isSigned || isLate) { isLate = false; throw broken; } });
      prompts[0]();
      while (prompts.length < 2) await tick();
      if (isCommitOut) {
        await o.setWallet(null);
        expect(o.abandonSignature()).toBe(true);
        await result;
        isLate = true;
      }
      prompts[1]();
      if (!isCommitOut) expect([await result, o.getSnapshot().state]).toEqual(['done', 'success']);
      // RxJS reports the error from a timer of its own, and nothing is awaited once the person gave up.
      while (reported.length === 0 || (isCommitOut && out.length === 0)) await tick();
      await settle();
      expect([sent.length, out.length]).toEqual(isCommitOut ? [0, 1] : [2, 0]);
      expect(history.entries.map((e) => e.status)).toEqual(['pending']);
      expect(reported).toEqual([broken]);
    } finally {
      config.onUnhandledError = null;
    }
  });

  it('both signed and the node refuses the pair: the wallet may have sent the commit, so nothing is called unsent', async () => {
    const { o, sent, prompts, result, history } = await askedForTheFirst(recordingInscribeTransport({ refuseLast: 'dust' }));
    prompts[0]();
    while (prompts.length < 2) await tick();
    prompts[1]();
    await result;
    expect([o.getSnapshot().failureCode, sent, history.entries.map((e) => e.status)]).toEqual(['package-rejected', [], ['exported']]);
    expect(o.getSnapshot().userMessage).toContain('If you sent the first transaction from your wallet, ');
  });

  it.each([
    ['the first request, which only signs the reveal', 0, false, false],
    ['the first request, after a reset', 0, false, true],
    ['the second one, which hands out the commit', 1, true, false],
    ['the second one, after a reset', 1, true, true],
  ])('closed at %s', async (_, at, handedOut, reset) => {
    const { o, sent, prompts, closed, result } = await askedForTheFirst();
    for (let i = 0; i < at; i++) prompts[i]();
    while (prompts.length <= at) await tick();
    if (reset) {
      o.reset();
      expect(o.getSnapshot()).toMatchObject({ state: 'minting', signing: { step: at + 1, of: 2 }, commitHandedOut: handedOut });
    }
    closed[at]();
    const err = await result;
    const s = o.getSnapshot();
    expect([s.failureCode, s.commitHandedOut, inscribeSentNothing(err, s.commitHandedOut), sent]).toEqual(['wallet-declined', handedOut, !handedOut, []]);
    expect(s.userMessage).toBe(handedOut
      ? 'The signature was declined in the wallet. Check your wallet activity before you try again: if you sent this before, it may already be on its way.'
      : 'The signature was declined in the wallet. Nothing was sent.');
  });

  it('a reset after the try leaves what was handed out, and the next try starts without it', async () => {
    const { o, prompts, closed, click, result } = await askedForTheFirst();
    prompts[0]();
    while (prompts.length < 2) await tick();
    closed[1]();
    await result;
    o.reset();
    expect(o.getSnapshot()).toMatchObject({ state: 'ready', signing: null, commitHandedOut: true });
    await click();
    expect(o.getSnapshot()).toMatchObject({ state: 'minting', commitHandedOut: false });
  });

  it('a kept second transaction and the list of own mints outlive a wallet that does not know the site any more', async () => {
    const { o, prompts, closed, result, history } = await askedForTheFirst();
    prompts[0]();
    while (prompts.length < 2) await tick();
    closed[1]();
    await result;
    await recordWalletHistory(history.storage, { v: 2, kind: 'cat-mint', createdAt: 5, recipients: [], payer: null, tx: historyTx(3), status: 'pending' });
    const kept = JSON.stringify(history.entries);
    expect(history.entries.map((e) => `${e.kind} ${e.status}`).sort()).toEqual(['cat-mint pending', 'inscribe exported']);

    (globalThis as unknown as { window?: unknown }).window = { Cat21Provider: { isCat21: true, request: async () => { throw { error: { code: 16, message: 'x' } }; } } };
    const service = new WalletService({ storage: { getValue: () => null, setValue: () => undefined, removeItem: () => undefined }, network: Network.Mainnet });
    service.connectedWallet$.subscribe((w) => { void o.setWallet(w); });
    const connected = { ...wallet, type: KnownOrdinalWalletType.cat21wallet, signingSupported: true };
    service.connectFakeWallet(connected);
    await o.setWallet(connected);
    o.setBatch(onAChosenSat());
    o.setFeeRate(10);
    await until(o as unknown as Orchestrator, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    const err = await o.mint(undefined, { repeats: o.getSnapshot().openInscribes }).catch((e: unknown) => e);
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(err).toBeInstanceOf(WalletNotConnectedError);
    await o.setWallet(null);
    expect([service.connectedWallet$.getValue(), JSON.stringify(history.entries)]).toEqual([null, kept]);
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'wallet-not-connected' });
  });

  it('disconnected during the first request: no second one opens', async () => {
    const { o, sent, prompts, result } = await askedForTheFirst();
    await o.setWallet(null);
    prompts[0]();
    expect(await result).toBeInstanceOf(WalletLeftError);
    await settle();
    expect([prompts.length, sent, o.getSnapshot().failureCode]).toEqual([1, [], 'wallet-left']);
  });

  it('given up: a late signature opens no second request and does not touch the next try', async () => {
    const { o, sent, prompts, click, result } = await askedForTheFirst();
    await o.setWallet(null);
    expect(o.abandonSignature()).toBe(true);
    expect(await result).toBeInstanceOf(WalletLeftError);
    await click();
    prompts[0]();
    await settle();
    expect([prompts.length, sent, o.getSnapshot().signing]).toEqual([2, [], { step: 1, of: 2, what: 'satpoint-inputs' }]);
  });
});

describe('a wallet that does not know the site as connected', () => {
  const NOT_CONNECTED = 'Your wallet is not connected to this site any more. Connect it and try again.';
  const FOR_DEVELOPERS = 'words for developers';
  const page = globalThis as unknown as { window?: unknown };
  afterEach(() => { delete page.window; });

  /** A page as the apps build it: the service holds the wallet, its storage survives a reload, the flows follow it. */
  function connectedPage(code = 16) {
    const asked: string[] = [];
    page.window = { Cat21Provider: { isCat21: true, request: async (method: string) => {
      asked.push(method);
      throw { jsonrpc: '2.0', id: '1', error: { code, message: FOR_DEVELOPERS } };
    } } };
    const stored = new Map<string, string>([['own mints', 'a list']]);
    const storage = { getValue: (k: string) => stored.get(k) ?? null, setValue: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } };
    const service = new WalletService({ storage, network: Network.Mainnet });
    const connected = { ...wallet, type: KnownOrdinalWalletType.cat21wallet, signingSupported: true };
    service.connectFakeWallet(connected);
    const afterReload = () => new WalletService({ storage, network: Network.Mainnet }).connectedWallet$.getValue();
    expect(afterReload()).toEqual(connected);
    return { asked, service, connected, afterReload, stored };
  }
  const forgotten = { now: null, afterReload: null };
  const known = ({ service, afterReload }: ReturnType<typeof connectedPage>) => ({ now: service.connectedWallet$.getValue(), afterReload: afterReload() });

  /** When the page tells its flow that the wallet is gone: at once, or in its next update, after the flow's error; often more than once. */
  const LATER = {
    'at once': (tell: () => void) => tell(),
    'at once, twice': (tell: () => void) => { tell(); tell(); },
    'after the error': (tell: () => void) => void setTimeout(tell, 5),
    'after the error, twice': (tell: () => void) => { setTimeout(tell, 5); setTimeout(tell, 8); },
    'at once and after the error': (tell: () => void) => { tell(); setTimeout(tell, 5); },
  };
  it.each(FLOWS.flatMap((flow) => (Object.keys(LATER) as Array<keyof typeof LATER>).map((when) => ({ ...flow, when }))))(
    '$name, the page passes the wallet on $when: says so, sends nothing, forgets the wallet and asks nothing by itself', async ({ when, ...flow }) => {
    const p = connectedPage();
    const out: Outside = { sent: [], beforeAnswer: Promise.resolve() };
    const { o, fill, act } = flow.start(out);
    p.service.connectedWallet$.pipe(skip(1)).subscribe((w) => LATER[when](() => { void o.setWallet(w as Wallet | null); }));
    await o.setWallet(p.connected);
    await fill();
    const err = await act(async () => { throw new Error('no prompt for a wallet in the browser'); }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletNotConnectedError);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'wallet-not-connected', userMessage: NOT_CONNECTED, requestLeftOpen: null });
    expect([out.sent, p.asked, known(p)]).toEqual([[], ['signPsbt'], forgotten]);
    expect(inscribeSentNothing(err, false)).toBe(true);
    p.service.connectFakeWallet(p.connected);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const connectedAgain = o.getSnapshot();
    expect(connectedAgain).toMatchObject({ failureCode: null, userMessage: null });
    await o.setWallet(null);
    expect(o.getSnapshot()).toMatchObject({ state: 'idle', failureCode: null, userMessage: null });
  });

  it('a message, as for a sign-in: the same error, and the wallet is forgotten', async () => {
    const p = connectedPage();
    const err = await firstValueFrom(p.service.signMessage({ address: wallet.ordinalsAddress, message: 'hello', network: Network.Mainnet })).catch((e: unknown) => e) as WalletNotConnectedError;
    expect([err instanceof WalletNotConnectedError, err instanceof WalletRequestError, err.message]).toEqual([true, false, NOT_CONNECTED]);
    expect(err.cause).toMatchObject({ error: { message: FOR_DEVELOPERS } });
    expect([p.asked, known(p), [...p.stored]]).toEqual([['signMessage'], forgotten, [['own mints', 'a list']]]);
  });

  it('any other code leaves the wallet connected', async () => {
    const p = connectedPage(4001);
    const err = await firstValueFrom(p.service.signMessage({ address: wallet.ordinalsAddress, message: 'hello', network: Network.Mainnet })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRequestError);
    expect(known(p)).toEqual({ now: p.connected, afterReload: p.connected });
  });

  it('another wallet connected meanwhile stays, and the person is told about the switch', async () => {
    const p = connectedPage();
    const unisat = { ...p.connected, type: KnownOrdinalWalletType.unisat };
    const signature = new OpenSignature(() => p.service.connectedWallet$.getValue());
    const err = await signature.run(p.connected, async () => {
      p.service.connectFakeWallet(unisat);
      throw signRefusal(KnownOrdinalWalletType.cat21wallet, { error: { code: 16, message: FOR_DEVELOPERS } });
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletLeftError);
    expect(p.service.connectedWallet$.getValue()).toEqual(unisat);
  });

  it.each([KnownOrdinalWalletType.leather, KnownOrdinalWalletType.unisat])('the number is read in no other wallet\'s answer: %s', (type) => {
    expect(signRefusal(type, { error: { code: 16, message: 'x' } })).toBeInstanceOf(WalletRequestError);
  });
});

/** What a person can still change in a form without a wallet; each flow has some of these setters. */
const FORM_CHANGES = {
  setFeeRate: 12, setSelectedUtxo: null, setSelectedFundingUtxo: null, setAssetConsents: [],
  setCatUtxo: { ...CAT, vout: 1, catNumber: 43, catId: 'a'.repeat(64) }, setRecipientAddress: wallet.ordinalsAddress, setTargetPostageSats: 1_000,
  setFloorPriceSats: 5_000, setExpectedCatUtxo: { txid: CAT.txid, vout: 1 }, setExpectedNames: { catIds: [ONE_CAT_ID], inscriptionIds: [] },
  setExpectedSellerPaymentAddress: toPaymentAddress(otherAccount.paymentAddress),
};

describe.each(FLOWS)('$name: what the page still says once the person disconnected', (flow) => {
  /** Clicked, answered by `prompt`, ended; then the wallet is gone, told twice. */
  async function endedThenDisconnected(prompt: (unsigned: string) => Promise<string>, beforeAnswer: Promise<void> = Promise.resolve()) {
    beforeAnswer.catch(() => undefined);
    const { o, fill, act } = flow.start({ sent: [], beforeAnswer });
    await o.setWallet(wallet);
    await fill();
    await act((unsigned) => prompt(unsigned.base64)).catch(() => undefined);
    const before = o.getSnapshot();
    await o.setWallet(null);
    await o.setWallet(null);
    return { o, before, after: o.getSnapshot() };
  }
  const told = ({ state, failureCode, userMessage }: Snapshot) => ({ state, failureCode, userMessage });
  const NOTHING = { state: 'idle', failureCode: null, userMessage: null };

  it('nothing went wrong: no sentence', async () => {
    const { o, fill } = flow.start({ sent: [], beforeAnswer: Promise.resolve() });
    await o.setWallet(wallet);
    await fill();
    await o.setWallet(null);
    expect(told(o.getSnapshot())).toEqual(NOTHING);
  });

  if (flow.published) {
    it('declined, and nothing was published: the sentence goes with the wallet', async () => {
      const { before, after } = await endedThenDisconnected(async () => { throw new Error('User rejected request'); });
      expect([before.failureCode, told(after)]).toEqual(['wallet-declined', NOTHING]);
    });
    return;
  }

  it('declined after a wallet outside the browser was given the transaction: the advice to look there first stays', async () => {
    const { before, after } = await endedThenDisconnected(async () => { throw new Error('User rejected request'); });
    expect(before.userMessage).toContain('Check your wallet activity before you try again');
    expect(told(after)).toEqual({ state: 'error', failureCode: 'wallet-declined', userMessage: before.userMessage });
  });

  it('no answer from the network: a change to the form without a wallet leaves the sentence', async () => {
    const { o, before } = await endedThenDisconnected(async (unsigned) => flow.sign(unsigned), Promise.reject(new Error('Failed to fetch')));
    const setters = o as unknown as Record<string, ((value: unknown) => void) | undefined>;
    const changed = Object.entries(FORM_CHANGES).filter(([setter]) => setters[setter]);
    expect(changed.length).toBeGreaterThan(0);
    for (const [setter, value] of changed) {
      setters[setter]!(value);
      expect({ setter, ...told(o.getSnapshot()) }).toEqual({ setter, ...told(before) });
    }
  });

  it('no answer from the network: that it may be out stays, and the next wallet starts without it', async () => {
    const { o, before, after } = await endedThenDisconnected(async (unsigned) => flow.sign(unsigned), Promise.reject(new Error('Failed to fetch')));
    expect(before).toMatchObject({ state: 'error', failureCode: flow.name.startsWith('inscribe') ? 'reveal-pending' : 'network-unreachable' });
    expect(told(after)).toEqual(told(before));
    const connecting = o.setWallet(otherAccount);
    expect(o.getSnapshot()).toMatchObject({ failureCode: null, userMessage: null });
    await connecting;
    expect(o.getSnapshot()).toMatchObject({ failureCode: null, userMessage: null });
  });
});

describe.each(FLOWS.filter((flow) => !flow.published))('$name: what is open on the page', (flow) => {
  const isInscribe = flow.name.startsWith('inscribe');
  const action = isInscribe ? 'inscribe' : flow.name === 'accept bid' ? 'accept' : flow.name;

  /** Clicked with the answer of the network held back; `answer` or `fail` gives it. */
  async function sending() {
    let answer!: () => void;
    let fail!: () => void;
    const out: Outside = { sent: [], beforeAnswer: new Promise((resolve, reject) => { answer = resolve; fail = () => reject(new Error('Failed to fetch')); }) };
    const open = openSendsWithoutNode();
    const { o, fill, act } = flow.start(out, open);
    await o.setWallet(wallet);
    await fill();
    const result = act(async (unsigned) => flow.sign(unsigned.base64)).then(() => 'done', (err: unknown) => err);
    while (!out.sent.some((x) => x !== 'stored')) await new Promise((resolve) => setTimeout(resolve, 1));
    return { o, open, out, result, answer, fail, fill, act };
  }
  const goAway: Array<[string, Wallet | null]> = [['disconnected', null], ['with another account', otherAccount], ['with another wallet', otherWallet], ['still connected', wallet]];

  it.each(goAway)('no answer from the network, told %s: one entry with what may be out, which only the person closes', async (_, next) => {
    const { o, open, out, result, fail } = await sending();
    await o.setWallet(next);
    fail();
    await result;
    const txid = txidOf(out.sent.find((x) => x !== 'stored')!);
    const [entry] = open.list;
    expect(open.list).toEqual([expect.objectContaining({
      action, state: 'unclear', network: Network.Mainnet, sendingAddress: wallet.paymentAddress, txid, sentence: expect.stringMatching(/./),
    })]);
    expect(entry.coins).toContain(flow.name === 'accept bid' ? `${CAT.txid}:0` : `${coin.txid}:0`);
    for (const w of [null, otherAccount, wallet]) await o.setWallet(w);
    (o as unknown as { reset(): void }).reset();
    expect(open.list).toEqual([entry]);
    expect([open.close(entry.id), open.list]).toEqual([true, []]);
  });

  it.each(goAway)('sent, told %s: nothing is open while the flow shows it or the history has it', async (_, next) => {
    const { o, open, result, answer } = await sending();
    await o.setWallet(next);
    answer();
    expect(await result).toBe('done');
    const keepsNoHistory = action === 'transfer' || action === 'accept';
    const isShownByTheFlow = next === wallet;
    expect(open.list.map((e) => e.state)).toEqual(keepsNoHistory && !isShownByTheFlow ? ['sent'] : []);
    await o.setWallet(null);
    expect(open.list.map((e) => e.state)).toEqual(keepsNoHistory ? ['sent'] : []);
  });

  if (!isInscribe) {
    it('sent, then a new form and another one: the first is on the list from the new form on, unless the history has it', async () => {
      const { o, open, out, result, answer, fill, act } = await sending();
      answer();
      await result;
      const listed = action === 'mint' ? [] : [txidOf(out.sent[0])];
      (o as unknown as { reset(): void }).reset();
      expect(open.list.map((e) => e.txid)).toEqual(listed);
      // The same coin again, as if the page did not know that it is spent, in another transaction.
      forgetOwnSpendsForTests();
      await fill();
      if (o instanceof Cat21AcceptBidOrchestrator) o.setPastedBid(bidOnTheCat(22_000));
      else (o as unknown as { setFeeRate(rate: number): void }).setFeeRate(20);
      await until(o, (n: Snapshot & { previewUpToDate?: boolean }) => awaitsClick(n) && n.previewUpToDate !== false);
      await act(async (unsigned) => flow.sign(unsigned.base64));
      expect([o.getSnapshot().state, out.sent.length, new Set(out.sent.map(txidOf)).size]).toEqual(['success', 2, 2]);
      expect(open.list.map((e) => e.txid)).toEqual(listed);
    });
  }

  it('declined after a wallet outside the browser was given it: one entry with the id it would have', async () => {
    const open = openSendsWithoutNode();
    const { o, fill, act } = flow.start({ sent: [], beforeAnswer: Promise.resolve() }, open);
    await o.setWallet(wallet);
    await fill();
    let asked = '';
    await act(async (unsigned) => { asked = unsigned.base64; throw new Error('User rejected request'); }).catch(() => undefined);
    expect(open.list).toEqual([expect.objectContaining({ action, state: 'unclear', failureCode: 'wallet-declined' })]);
    // For an inscribe the commit is what the wallet was given, and it pays the same coin.
    expect(open.list[0].txid).toBe(txidOf(hex.encode(finalOf(flow.sign(asked)))));
  });
});

it.each<[string, Wallet | null, (o: Cat21MintOrchestrator) => unknown]>([
  ['told still connected, then another account', wallet, (o) => o.setWallet(otherAccount)],
  ['told disconnected, then another account', null, (o) => o.setWallet(otherAccount)],
  ['told still connected, then a new form', wallet, (o) => o.reset()],
])('mint: out, but the browser could not keep it, %s: listed once the flow forgets it', async (_, next, goOn) => {
  const open = openSendsWithoutNode();
  const history = memoryWalletHistory();
  let answer!: () => void;
  const out: Outside = { sent: [], beforeAnswer: new Promise((resolve) => { answer = resolve; }) };
  const o = new Cat21MintOrchestrator({ openSends: open, txStatus: async () => 'missing', ...common, catUtxoContent: unreadCatUtxoPort, broadcast: send(out),
    history: { ...history, storage: { ...history.storage, save: async () => { throw new Error('QuotaExceededError'); } } } });
  await o.setWallet(wallet);
  o.setFeeRate(10);
  await until(o, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
  const result = o.mint(async (unsigned) => signWith([PAYMENT_KEY], 'final')(unsigned.base64)).then(() => 'done', (err: unknown) => err);
  while (out.sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  await o.setWallet(next);
  answer();
  expect(await result).toBe('done');
  await goOn(o);
  expect(open.list).toEqual([expect.objectContaining({ action: 'mint', state: 'sent', txid: txidOf(out.sent[0]) })]);
});

/** The complete transaction inside a signed PSBT. */
function finalOf(psbt: string): Uint8Array {
  const tx = btc.Transaction.fromPSBT(base64.decode(psbt), { allowUnknownInputs: true, allowUnknownOutputs: true });
  if (!tx.isFinal) tx.finalize();
  return tx.extract();
}

describe('inscribe: the same content again while the last one may have been sent', () => {
  const fileOf = (text: string) => ({ source: { kind: 'file' as const, body: new TextEncoder().encode(text), contentType: 'text/plain' } });
  const WARNING = 'Your last inscription of this file may have been sent. If you inscribe it again now, you could pay twice.';
  const SECOND_COIN: TxnOutput = { ...coin, txid: 'e'.repeat(64) };

  /** A form on a page: `open` is the page's list, `transport` holds the stored history. */
  function form(open: OpenSends, transport: ReturnType<typeof recordingInscribeTransport>, how: { down?: boolean; reader?: () => Partial<CoinReader> } = {}) {
    const asked: string[] = [];
    const o = new InscribeMintOrchestrator({
      openSends: open, ...common, getUtxos: async () => [coin, SECOND_COIN], catUtxoContent: unreadCatUtxoPort, ...how.reader?.(),
      transport: how.down ? { ...transport, submitPackage: async () => { throw new Error('Failed to fetch'); }, sendTransaction: async () => { throw new Error('Failed to fetch'); } } : transport,
    });
    const ready = async (text: string, files = 1, payer = wallet) => {
      await o.setWallet(payer);
      if (files === 1) o.setContent(fileOf(text)); else o.setBatch({ mode: 'separate-outputs', inscriptions: Array.from({ length: files }, () => fileOf(text)) });
      o.setFeeRate(10);
      await until(o as unknown as Orchestrator, (s: ReturnType<typeof o.getSnapshot>) => s.previewUpToDate && s.fundingRecommendation.status === 'auto');
    };
    const mint = (repeats?: readonly string[], whileAsked = () => {}) => o.mint(async (unsigned) => { asked.push(unsigned.base64); whileAsked(); return signWith([PAYMENT_KEY], 'final')(unsigned.base64); }, { repeats })
      .then(() => 'done', (err: unknown) => err as { code?: string; userMessage?: string; details?: unknown });
    return { o, asked, ready, mint };
  }
  const REFUSED = { code: 'repeat-not-confirmed', userMessage: WARNING };

  it('another form on the page says so, and refuses before the wallet is asked until that very one is confirmed', async () => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    const first = form(open, transport, { down: true });
    await first.ready('hello');
    await first.mint();
    const second = form(open, transport);
    await second.ready('hello');
    const { openInscribes } = second.o.getSnapshot();
    expect(openInscribes).toEqual([open.list[0].id]);
    expect(await second.mint()).toMatchObject(REFUSED);
    expect(await second.mint(['open-99'])).toMatchObject({ ...REFUSED, details: { openInscribes } });
    expect(second.asked).toEqual([]);
    expect(second.o.getSnapshot()).toMatchObject({ state: 'ready', failureCode: null });
    expect(await second.mint(openInscribes)).toBe('done');
    expect(second.asked).toHaveLength(1);
  });

  it('closing the entry leaves the warning', async () => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    const f = form(open, transport, { down: true });
    await f.ready('hello');
    await f.mint();
    open.close(open.list[0].id);
    expect(open.list).toEqual([]);
    expect(f.o.getSnapshot().openInscribes).toHaveLength(1);
    expect(await f.mint()).toMatchObject(REFUSED);
  });

  it('other content has no warning, and it follows the form', async () => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    const f = form(open, transport, { down: true });
    await f.ready('hello');
    await f.mint();
    expect(f.o.getSnapshot().openInscribes).toHaveLength(1);
    f.o.setContent(fileOf('hello!'));
    expect(f.o.getSnapshot().openInscribes).toEqual([]);
    f.o.setContent(fileOf('hello'));
    expect(f.o.getSnapshot().openInscribes).toHaveLength(1);
  });

  it.each([[1, WARNING], [2, 'Your last inscription of these files may have been sent. If you inscribe them again now, you could pay twice.']])('one that comes while the click is worked on is not covered by the confirmation of another: %i file(s)', async (files, userMessage) => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    const first = form(open, transport, { down: true });
    await first.ready('hello', files);
    await first.mint();
    const seen = first.o.getSnapshot().openInscribes;
    const second = form(open, transport);
    await second.ready('hello', files);
    const clicked = second.mint(seen);
    const contentId = (transport.history.entries[0] as InscribeHistoryEntry).contentId;
    open.add({ action: 'inscribe', state: 'unclear', network: Network.Mainnet, sendingAddress: null, coins: [], txid: null, isTxidFixed: false, contentId });
    expect(await clicked).toMatchObject({ ...REFUSED, userMessage });
    expect(second.asked).toEqual([]);
    // Ticked for both now, which changes nothing in the form: the button is there for it.
    const shown = second.o.getSnapshot();
    expect([shown.state, shown.userMessage, awaitsClick(shown), shown.openInscribes.length]).toEqual(['error', userMessage, true, 2]);
    expect(await second.mint(shown.openInscribes)).toBe('done');
  });

  it('after a reload, with a second coin there: warned once the coins are, and refused', async () => {
    const transport = recordingInscribeTransport();
    const before = form(openSendsWithoutNode(), transport, { down: true });
    await before.ready('hello');
    await before.mint();
    expect(transport.history.entries).toHaveLength(1);

    forgetOwnSpendsForTests();
    const reloaded = form(openSendsWithoutNode(), transport);
    const warnedWhenPayable: boolean[] = [];
    reloaded.o.subscribe((s) => { if (s.content && s.fundingRecommendation.status === 'auto') warnedWhenPayable.push(s.openInscribes.length === 1); });
    await reloaded.ready('hello');
    expect(warnedWhenPayable.length).toBeGreaterThan(0);
    expect(new Set(warnedWhenPayable)).toEqual(new Set([true]));
    expect(await reloaded.mint()).toMatchObject(REFUSED);
    expect(reloaded.asked).toEqual([]);
  });

  /**
   * The commit is exported, then the browser loses what it kept or takes nothing more, and the click ends in `failureCode`.
   * The page then holds the only copy of the second transaction.
   */
  it.each<[string, { isEmptied: boolean; isFull: boolean; isRefused: boolean }, string, boolean]>([
    ['the browser takes nothing more and the node says nothing about the first one', { isEmptied: false, isFull: true, isRefused: true }, 'commit-outcome-unknown', true],
    ['the browser lost it, takes nothing more, and the node says nothing about the first one', { isEmptied: true, isFull: true, isRefused: true }, 'commit-outcome-unknown', true],
    ['the browser takes nothing more', { isEmptied: false, isFull: true, isRefused: false }, 'pair-not-saved', true],
    ['the browser keeps it', { isEmptied: false, isFull: false, isRefused: true }, 'commit-outcome-unknown', false],
  ])('an exported commit, and %s: the list offers the copy exactly when the browser has none', async (_, how, failureCode, isOnlyCopy) => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    let hasSigned = false;
    const { history } = transport;
    const f = form(open, {
      ...transport,
      testPackage: async (hexes) => (how.isRefused ? hexes.map((h) => ({ txid: txidOf(h), allowed: false, 'reject-reason': 'bad-txns-inputs-missingorspent' })) : transport.testPackage(hexes)),
      txStatus: async () => { throw new Error('no answer'); },
      history: { ...history, storage: { ...history.storage, save: async (h) => { if (hasSigned && how.isFull) throw new Error('QuotaExceededError'); await history.storage.save(h); } } },
    });
    await f.ready('hello', 1, { ...wallet, type: KnownOrdinalWalletType.xpub });
    expect(await f.mint(undefined, () => { hasSigned = true; if (how.isEmptied) history.entries.length = 0; })).toMatchObject({ code: failureCode });
    const [entry] = open.list;
    expect([entry.failureCode, entry.second?.onlyCopy ?? null]).toEqual([failureCode, isOnlyCopy ? expect.stringMatching(/^[0-9a-f]+$/) : null]);
    if (isOnlyCopy) expect(txidOf(entry.second?.onlyCopy ?? '')).toBe(entry.second?.txid);
    expect(JSON.stringify(open.list)).not.toContain('oneTimeKey');
    expect(open.close(entry.id)).toBe(!isOnlyCopy);
  });

  it.each<[string, (o: InscribeMintOrchestrator) => unknown]>([
    ['a new form', (o) => o.reset()], ['another account', (o) => o.setWallet(otherAccount)], ['no wallet', (o) => o.setWallet(null)],
  ])('out, but the browser could not keep the pair: listed with the result gone, for %s', async (_, goOn) => {
    const [open, transport] = [openSendsWithoutNode(), recordingInscribeTransport()];
    const f = form(open, {
      ...transport,
      // The wallet sent the first transaction by itself, and the browser has no room.
      testPackage: async (hexes) => (hexes.length === 1 ? transport.testPackage(hexes) : hexes.map((h, i) => ({ txid: txidOf(h), allowed: false, 'reject-reason': i === 0 ? 'txn-already-in-mempool' : 'bad-txns-inputs-missingorspent' }))),
      sendTransaction: async (h) => { sent.push(h); return txidOf(h); },
      history: { earlier: null, entries: [], storage: { ...transport.history.storage, save: async (h) => { if (isFull) throw new Error('QuotaExceededError'); await transport.history.storage.save(h); } } },
    });
    let isFull = false;
    const sent: string[] = [];
    await f.ready('hello');
    expect(await f.mint(undefined, () => { isFull = true; })).toBe('done');
    expect([open.list, f.o.getSnapshot().successResult?.unsavedRevealHex]).toEqual([[], sent[0]]);
    await goOn(f.o);
    expect(open.list).toEqual([expect.objectContaining({ action: 'inscribe', state: 'sent', second: { txid: txidOf(sent[0]), onlyCopy: null } })]);
  });

  it.each<[string, boolean]>([['a success', false], ['one nobody could tell, exported and lost by the browser', true]])('%s, and the browser could not keep the pair: stored with its key once there is room', async (_, isExported) => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      let isFull = false;
      const { history, ...transport } = recordingInscribeTransport();
      const open = new OpenSends(() => ({
        txStatus: async () => 'mempool', spenderOf: async () => ({ by: null }), txHex: async () => { throw new Error('not reached'); }, sendTransaction: async () => { throw new Error('not reached'); }, blockHeightOf: async () => null, tipHeight: async () => 0,
      }));
      const f = form(open, {
        ...transport,
        testPackage: async (hexes) => (hexes.length === 1 ? transport.testPackage(hexes) : hexes.map((h, i) => ({ txid: txidOf(h), allowed: false, 'reject-reason': i === 0 && !isExported ? 'txn-already-in-mempool' : 'bad-txns-inputs-missingorspent' }))),
        ...(isExported ? { txStatus: async () => { throw new Error('no answer'); } } : {}),
        sendTransaction: async (h) => txidOf(h),
        history: { ...history, storage: { ...history.storage, save: async (h) => { if (isFull) throw new Error('QuotaExceededError'); await history.storage.save(h); } } },
      });
      await f.ready('hello', 1, isExported ? { ...wallet, type: KnownOrdinalWalletType.xpub } : undefined);
      const answer = await f.mint(undefined, () => { isFull = true; history.entries.length = 0; });
      expect(answer === 'done').toBe(!isExported);
      expect(history.entries).toEqual([]);
      isFull = false;
      await jest.advanceTimersByTimeAsync(20_000);
      expect(history.entries).toEqual([expect.objectContaining({ kind: 'inscribe', status: 'pending', oneTimeKey: expect.stringMatching(/^[0-9a-f]{64}$/), payer: wallet.paymentAddress })]);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([['one file', 1], ['a batch', 2]])('%s, and the inscription became impossible: the page and the stored entry know both addresses of the wallet that paid', async (_, files) => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      const transport = recordingInscribeTransport();
      const says = { hasInscription: false };
      const inscriptionId = normalizeInscriptionId(`${'a'.repeat(64)}i0`);
      const reader = (): CoinReader => ({
        scan: { classify: async () => (says.hasInscription ? { verdict: 'has-assets', assets: { inscriptionIds: [inscriptionId], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } } : 'clean') },
        catUtxoContent: { inspectCatUtxo: async (o) => ({ indexed: true, spent: false, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, assets: says.hasInscription ? [{ kind: 'inscription', inscriptionId, number: null, sat: null, satpoint: `${o}:0` }] : [] }) },
      });
      let replacement: { txid: string; hex: string; coin: string } | null = null;
      const open = new OpenSends(() => ({
        txStatus: async (txid) => (replacement === null ? 'mempool' : txid === replacement.txid ? 'confirmed' : 'missing'),
        spenderOf: async (c) => (replacement?.coin === c ? { by: replacement.txid, height: 9 } : { by: null }),
        txHex: async () => { if (replacement === null) throw new Error('not reached'); return replacement.hex; },
        sendTransaction: async () => { throw new Error('not reached'); }, blockHeightOf: async () => 9, tipHeight: async () => 9,
      }));
      const f = form(open, transport, { reader });
      await f.ready('hello', files);
      expect(await f.mint()).toBe('done');
      const [entry] = transport.history.entries;
      if (entry.kind !== 'inscribe' || entry.commit.hex === null) throw new Error('an inscribe with its first transaction');
      expect([entry.payer, entry.ordinalsAddress]).toEqual([wallet.paymentAddress, wallet.ordinalsAddress]);
      await f.o.setWallet(null);

      // The wallet puts one in its place that sets less aside, and a block takes it.
      const first = btc.Transaction.fromRaw(hex.decode(entry.commit.hex), { allowUnknownOutputs: true });
      const { txid, index } = first.getInput(0);
      const { script, amount } = first.getOutput(0);
      if (!txid || index === undefined || !script || amount === undefined) throw new Error('a first transaction with a coin and an amount');
      const other = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
      other.addInput({ txid, index });
      other.addOutput({ script, amount: amount - 1n });
      other.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
      replacement = { txid: other.id, hex: other.hex, coin: `${hex.encode(txid)}:${index}` };
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(open.list).toMatchObject([{ amountBack: 'offered' }]);
      const goesTo = async () => (await open.previewAmountBack(open.list[0].id, 0.1))?.address;
      expect(await goesTo()).toBe(wallet.paymentAddress);
      says.hasInscription = true;
      expect(await goesTo()).toBe(wallet.ordinalsAddress);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a success warns about the fee of the first transaction until that is in a block', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      let status: 'mempool' | 'confirmed' = 'mempool';
      const open = new OpenSends(() => ({ txStatus: async () => status, spenderOf: async () => ({ by: null }), txHex: async () => { throw new Error('not reached'); }, sendTransaction: async () => { throw new Error('not reached'); }, blockHeightOf: async () => null, tipHeight: async () => 0 }));
      const f = form(open, recordingInscribeTransport());
      f.o.subscribe(() => {});
      await f.ready('hello');
      expect(f.o.getSnapshot().feeWarning).toBeNull();
      expect(await f.mint()).toBe('done');
      expect(f.o.getSnapshot()).toMatchObject({ state: 'success', feeWarning: KEEP_FIRST_FEE, openInscribes: [] });
      status = 'confirmed';
      await jest.advanceTimersByTimeAsync(60_000);
      expect(f.o.getSnapshot()).toMatchObject({ state: 'success', feeWarning: null });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each<[string, number, 'sent' | 'unsaved' | 'unclear' | 'closed']>([
    ['a success', 1, 'sent'], ['a batch', 2, 'sent'], ['a success, and the browser has no room for the new pair', 1, 'unsaved'], ['an unclear one', 1, 'unclear'], ['an unclear batch', 2, 'unclear'], ['one whose dialog was closed', 1, 'closed'],
  ])('%s (%i file(s)), replaced in the wallet by one with a higher fee: the second transaction is made again and sent', async (_, files, how) => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      let replacement = '';
      const sent: string[] = [];
      const open = new OpenSends(() => ({
        txStatus: async (txid) => ([replacement, ...sent].some((h) => h !== '' && txidOf(h) === txid) ? 'mempool' : 'missing'),
        spenderOf: async () => ({ by: txidOf(replacement), height: null }), txHex: async () => replacement,
        sendTransaction: async (h) => { sent.push(h); return txidOf(h); },
        blockHeightOf: async () => null,
        tipHeight: async () => 0,
      }));
      const history = memoryWalletHistory();
      const f = form(open, { ...recordingInscribeTransport(), history }, { down: how === 'unclear' });
      const seen: (string | undefined)[] = [];
      f.o.subscribe((s) => { seen.push(s.successResult?.commitTxId); });
      await f.ready('hello', files);
      const answer = await f.mint(undefined, () => { if (how === 'closed') throw new Error('the dialog was closed'); });
      const isSuccess = how === 'sent' || how === 'unsaved';
      expect(answer === 'done').toBe(isSuccess);
      const before = f.o.getSnapshot().successResult;
      if (how === 'unsaved') history.storage.save = async () => { throw new Error('QuotaExceededError'); };
      expect(before !== null).toBe(isSuccess);
      const raised = btc.Transaction.fromPSBT(base64.decode(f.asked[0]), { allowUnknownInputs: true, allowUnknownOutputs: true });
      raised.updateOutput(1, { amount: (raised.getOutput(1).amount ?? 0n) - 5_000n });
      raised.signIdx(PAYMENT_KEY, 0, [btc.SigHash.ALL]);
      raised.finalize();
      replacement = raised.hex;
      await jest.advanceTimersByTimeAsync(20_000);
      expect(sent).toHaveLength(1);
      expect(open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE, txid: raised.id, second: { txid: txidOf(sent[0]) } }]);
      // The success follows the pair that counts now, and the page hears it.
      const now = { commitTxId: raised.id, revealTxId: txidOf(sent[0]), unsavedRevealHex: how === 'unsaved' ? sent[0] : null };
      expect(f.o.getSnapshot()).toMatchObject({ successResult: isSuccess ? { ...before, ...now } : null, feeWarning: isSuccess ? FEE_RAISED_KEEP_PAGE : null });
      expect(seen.at(-1)).toBe(isSuccess ? raised.id : undefined);
      expect(open.list[0].replacedTxids).toEqual([expect.not.stringMatching(raised.id)]);
    } finally {
      jest.useRealTimers();
    }
  });
});

it('accept bid: what is wrong with a bid pasted before connecting is still said after connecting', async () => {
  const o = new Cat21AcceptBidOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, network: Network.Mainnet, broadcast: async () => { throw new Error('not reached'); } });
  o.setPastedBid('not a bid');
  const pasted = o.getSnapshot();
  expect(pasted).toMatchObject({ state: 'invalid', failureCode: 'bid-unreadable' });
  o.setWallet(wallet);
  expect(o.getSnapshot()).toEqual(pasted);
});

describe('failureOutlivesWallet', () => {
  const shown = (failureCode: string | null, userMessage: string | null = 'x') => failureOutlivesWallet({ failureCode, userMessage });
  it.each(['wallet-not-connected', 'inputs-missing-or-spent', 'already-sent', 'mint-coin-spent', 'transfer-coin-spent', 'accept-coin-spent',
    'network-unreachable', 'broadcast-outcome-unknown', 'unknown', 'commit-outcome-unknown', 'reveal-pending'])('%s stays', (code) => {
    expect(shown(code)).toBe(true);
  });
  it.each([null, 'wallet-declined', 'wallet-left', 'wallet-changed-transaction', 'fee-below-relay-minimum', 'broadcast-busy', 'coins-unavailable',
    'preview-failed', 'preview-stale', 'bid-unreadable', 'cat-utxo-refused', 'outpoint-spent', 'insufficient-funds'])('%s goes', (code) => {
    expect(shown(code)).toBe(false);
  });
});

describe('OpenSignature', () => {
  it('does not start for a wallet that is no longer connected', async () => {
    const work = jest.fn(async () => 'asked');
    await expect(new OpenSignature(() => null).run(wallet, work)).rejects.toBeInstanceOf(WalletLeftError);
    expect(work.mock.calls).toEqual([]);
  });

  it('a retry whose first transaction is out goes on without the wallet', async () => {
    let connected: Wallet | null = wallet;
    const signature = new OpenSignature(() => connected);
    await expect(signature.run(wallet, async (beforeSending) => { connected = null; beforeSending(true); return 'sent'; })).resolves.toBe('sent');
  });

  describe.each([['ordinalsPublicKey', '02'], ['paymentPublicKey', '']] as const)('%s after a reconnect', (field, prefix) => {
    const key = `${prefix}${wallet[field]}`;
    const wrong = keysToWallet(new Uint8Array(32).fill(0x11), new Uint8Array(32).fill(0x12))[field];
    it.each([
      ['in upper case', key.toUpperCase(), 'sent'],
      ['without its prefix byte', key.slice(2), 'sent'],
      ['not reported', '', 'sent'],
      ['of another account', wrong, 'WalletLeftError'],
    ])('%s: %s', async (_how, reported, outcome) => {
      let connected: Wallet = { ...wallet, [field]: key };
      const signature = new OpenSignature(() => connected);
      const run = signature.run(connected, async (beforeSending) => {
        connected = { ...wallet, [field]: reported };
        beforeSending();
        return 'sent';
      });
      expect(await run.catch((err: Error) => err.name)).toBe(outcome);
    });
  });

  it('disconnected and then another account: still told as disconnected', async () => {
    let connected: Wallet | null = wallet;
    const signature = new OpenSignature(() => connected);
    const run = signature.run(wallet, () => new Promise(() => {}));
    connected = null;
    signature.hold({});
    connected = otherAccount;
    expect(signature.hold({ state: 'ready', x: 1 })).toEqual({ x: 1, requestLeftOpen: REQUEST_LEFT_OPEN.disconnected, isSigned: false });
    expect(signature.abandon()).toBe(true);
    await expect(run).rejects.toBeInstanceOf(WalletLeftError);
  });
});
