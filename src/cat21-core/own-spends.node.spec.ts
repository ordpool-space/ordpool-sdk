/**
 * @jest-environment node
 * @test-kind unit
 * Real: the orchestrators, their coin choice and fee math, the transactions they build.
 * Faked: the wallet's signature, the server's coin list, the node's answers, the clock, `document`.
 * Proves: which coin a page pays with after it has sent a transaction, and when it asks the server again.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { map, Observable, of, switchMap } from 'rxjs';

/** A wallet that signs a bid hands it back instead of sending anything, so it gets no `broadcast`. */
type SignInput = { psbtBytes: Uint8Array; broadcast?(txHex: string): Observable<string> };
const mockSign = jest.fn();
jest.mock('../wallet/signers', () => ({
  findSignerOrThrow: () => ({ signSingleFundingInput: mockSign, signTransfer: mockSign, signBidCreatePsbt: mockSign }),
}));

import { sendUnlessOut } from '../cat21-broadcast/send-unless-out.js';
import { checkHistoryEntry } from '../history/check-history-entry.js';
import { HISTORY_PARENT_TXID, historyTx } from '../history/history-tx.fixtures.js';
import { adoptKeptSpends } from '../history/kept-spends.js';
import { resendFromWalletHistory } from '../history/resend-history-entry.js';
import type { CatMintHistoryEntry, InscribeHistoryEntry } from '../history/wallet-history.js';
import type { ActionInputExpectation } from '../inscribe/action-input-check.js';
import { readActionInputs } from '../inscribe/inscribe-asset-consent.js';
import { broadcastCommitAndReveal, type PackageSubmitOutcome } from '../inscribe/inscribe-package-broadcast.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { oneCatUtxoPort, unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';
import { forgetOwnSpendsForTests, isOwnSpend, OWN_SPEND_ASK_MS, OWN_SPEND_GONE_MS, ownChangeUnderway, PaymentCoins, rememberOwnSpend } from './own-spends.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';

const PAYMENT_PUB = '0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b';
const ORDINALS_XONLY = '5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37';
const PAYMENT = btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.NETWORK);
const ORDINALS_ADDR = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK).address!;
const wallet = { type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress: ORDINALS_ADDR, ordinalsPublicKey: ORDINALS_XONLY, paymentAddress: PAYMENT.address!, paymentPublicKey: PAYMENT_PUB };
const otherWallet = { ...wallet, paymentAddress: btc.p2pkh(hex.decode(PAYMENT_PUB), btc.NETWORK).address! };
const WAIT = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';

const coin = (byte: string, value: number, confirmed = true): TxnOutput => ({ txid: byte.repeat(64), vout: 0, value, status: { confirmed } });
const at = (c: { txid: string; vout: number }) => `${c.txid}:${c.vout}`;

/** The transaction a wallet hands back for this PSBT, with a witness of the usual size on every input. */
const signed = (psbt: Uint8Array): string => signedInputs(psbt).hex;
function signedInputs(psbt: Uint8Array): btc.Transaction {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  for (let i = 0; i < tx.inputsLength; i++) tx.updateInput(i, { finalScriptWitness: [new Uint8Array(71).fill(1), hex.decode(PAYMENT_PUB)] }, true);
  return tx;
}
const spentBy = (txHex: string): string[] => {
  const { inputs } = btc.RawTx.decode(hex.decode(txHex));
  return inputs.map((input) => `${hex.encode(input.txid)}:${input.index}`);
};

/** Every coin is read and carries nothing. */
const noAssetsPort: CatUtxoContentPort = { inspectCatUtxo: async () => ({ indexed: true, assets: [], runeNames: [], runeBalances: null, spent: false, valueSats: null }) };

/** A server and its node: what it lists, what it knows, what it was asked. */
class Server {
  asked: string[] = [];
  reads = 0;
  sent: string[] = [];
  status = new Map<string, TxChainStatus | Error>();
  listFails = false;
  refuses: string | null = null;
  readonly transport = recordingInscribeTransport();
  /** Runs while the contents of a coin are read. */
  whileReading: (outpoint: string) => void = () => {};
  private readonly reading = (port: CatUtxoContentPort): CatUtxoContentPort => ({ inspectCatUtxo: async (outpoint) => {
    const content = await port.inspectCatUtxo(outpoint);
    this.whileReading(outpoint);
    return content;
  } });
  readonly history = memoryWalletHistory();
  constructor(public coins: TxnOutput[]) {}

  readonly getUtxos = async () => {
    this.reads++;
    if (this.listFails) throw new Error('offline');
    return this.coins;
  };
  readonly txStatus = async (txid: string) => {
    this.asked.push(txid);
    const answer = this.status.get(txid) ?? 'missing';
    if (answer instanceof Error) throw answer;
    return answer;
  };
  /** What the node waits for before it answers a sent transaction. */
  answers: Promise<void> = Promise.resolve();
  readonly broadcast = async (txHex: string) => {
    await this.answers;
    if (this.refuses) throw new Error(this.refuses);
    this.sent.push(txHex);
    this.status.set(txidOf(txHex), 'mempool');
    return txidOf(txHex);
  };
  /** The change of the last transaction, as a server lists it. */
  change(confirmed: boolean): TxnOutput {
    const last = this.sent[this.sent.length - 1];
    const { outputs } = btc.RawTx.decode(hex.decode(last));
    const vout = outputs.length - 1;
    return { txid: txidOf(last), vout, value: Number(outputs[vout].amount), status: { confirmed } };
  }
  /** An index that reads no unconfirmed coin. */
  readonly scan = { classify: async (outpoint: string) => {
    this.whileReading(outpoint);
    const listed = this.coins.find((c) => at(c) === outpoint);
    if (listed?.status.confirmed === false) throw new Error('not indexed');
    return 'clean' as const;
  } };
  private get common() {
    return { getUtxos: this.getUtxos, txStatus: this.txStatus, scan: this.scan, network: Network.Mainnet, fundingTopology: 'derive' as const };
  }
  mint = () => new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), ...this.common, broadcast: this.broadcast, catUtxoContent: unreadCatUtxoPort, history: this.history });
  transfer = () => new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), ...this.common, broadcast: this.broadcast, catUtxoContent: this.reading(oneCatUtxoPort), history: this.history });
  bid = () => new Cat21CreateBidOrchestrator({ ...this.common, catUtxoContent: oneCatUtxoPort, history: this.history });
  inscribe = () => new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), ...this.common, catUtxoContent: this.reading(noAssetsPort), transport: { ...this.transport, txStatus: this.txStatus } });
}

/** Lets everything that waits for no clock finish. */
const settle = () => jest.advanceTimersByTimeAsync(0);

async function preview(o: Cat21MintOrchestrator, feeRate = 10, w = wallet): Promise<void> {
  await o.setWallet(w);
  o.setFeeRate(feeRate);
  await settle();
}
async function mintOnce(o: Cat21MintOrchestrator, feeRate = 10): Promise<string[]> {
  await preview(o, feeRate);
  await o.mint();
  return spentBy(mockLast());
}
let lastHex = '';
const mockLast = () => lastHex;

const newPage = () => Object.assign(new EventTarget(), { visibilityState: 'visible' });
let page = newPage();
const show = (state: 'visible' | 'hidden') => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); };

beforeEach(() => {
  jest.useFakeTimers({ now: 1_800_000_000_000, doNotFake: ['queueMicrotask', 'nextTick'] });
  forgetOwnSpendsForTests();
  // A page of its own, so that no orchestrator of an earlier test still listens.
  page = newPage();
  (globalThis as { document?: unknown }).document = page;
  mockSign.mockReset().mockImplementation(({ psbtBytes, broadcast }: SignInput) => {
    if (!broadcast) return of(signedInputs(psbtBytes).toPSBT());
    lastHex = signed(psbtBytes);
    return broadcast(lastHex).pipe(map((txId) => ({ txId })));
  });
});
afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as { document?: unknown }).document;
});

describe('the coins of a page that has sent a transaction', () => {
  it.each([['higher', 20], ['equal', 10], ['lower', 5]])('a second mint at a %s fee rate uses another coin while the server still lists the first one', async (_, rate) => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.mint();
    const first = await mintOnce(o);
    o.reset();
    expect(o.getSnapshot().state).toBe('loading-utxos');
    const second = await mintOnce(o, rate);
    expect([first, second]).toEqual([[at(coin('a', 0))], [at(coin('b', 0))]]);
  });

  it('a transfer after a mint, in another orchestrator, does not use the coin of the mint', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    await mintOnce(server.mint());
    const o = server.transfer();
    await o.setWallet(wallet);
    o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'd'.repeat(64), vout: 0, value: 546 });
    o.setRecipientAddress(ORDINALS_ADDR);
    o.setFeeRate(10);
    await settle();
    await o.transfer();
    expect(spentBy(lastHex)).toEqual([`${'d'.repeat(64)}:0`, at(coin('b', 0))]);
    expect(server.sent).toHaveLength(2);
  });

  it('a cat that a transfer has moved cannot be moved again from this page', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.transfer();
    const enter = async () => {
      await o.setWallet(wallet);
      o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'd'.repeat(64), vout: 0, value: 546 });
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(10);
      await settle();
    };
    await enter();
    await o.transfer();
    o.reset();
    await settle();
    await enter();
    expect([o.getSnapshot().failureCode, o.getSnapshot().userMessage]).toEqual(['outpoint-spent', 'This coin has already been spent, so it cannot be moved.']);
    await expect(o.transfer()).rejects.toThrow();
    expect(server.sent).toHaveLength(1);
  });

  it('a bid is not funded with a coin the page has spent, and a bid itself keeps no coin', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    await mintOnce(server.mint());
    const o = server.bid();
    await o.setWallet(wallet);
    await settle();
    o.setExpectedNames({ catIds: ['a'.repeat(64)] as never, inscriptionIds: [] });
    o.setTargetCat({ catNumber: 42, txid: 'd'.repeat(64), vout: 0, value: 546, scriptPubKey: PAYMENT.script });
    o.setSellerPaymentAddress(PAYMENT.address!);
    o.setPriceSats(21_000);
    o.setFeeRate(10);
    await settle();
    expect(o.getSnapshot().fundingRecommendation.candidates.map(at)).toEqual([at(coin('b', 0))]);
    expect(isOwnSpend(at(coin('b', 0)))).toBe(false);
  });

  it('an inscription is not paid with a coin the page has spent', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    await mintOnce(server.mint());
    const o = server.inscribe();
    await o.setWallet(wallet);
    o.setContent({ source: { kind: 'file', body: new Uint8Array([1]), contentType: 'image/png' } });
    o.setFeeRate(2);
    await settle();
    expect(o.getSnapshot().simulations.map((row) => at(row.utxo))).toEqual([at(coin('b', 0))]);
  });

  it('a chosen coin that a transaction has spent since is dropped, not used', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const [one, two] = [server.mint(), server.mint()];
    await preview(two);
    two.setSelectedUtxo(coin('a', 50_000));
    await settle();
    await mintOnce(one);
    two.setFeeRate(11);
    await settle();
    expect(two.getSnapshot().droppedSelection).toEqual({ txid: 'a'.repeat(64), vout: 0, reason: 'gone' });
    await expect(two.mint()).rejects.toThrow('is no longer available');
    expect(server.sent).toHaveLength(1);
  });

  it.each(['mint', 'transfer', 'bid', 'inscribe'] as const)('%s: reset() reads the coins anew once one of them was spent in another form of the page', async (form) => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server[form]();
    await o.setWallet(wallet);
    await mintOnce(server.mint());
    const reads = server.reads;
    o.reset();
    expect([o.getSnapshot().state, server.reads - reads]).toEqual(['loading-utxos', 1]);
    await settle();
    expect(o.getSnapshot().state).toBe('ready');
  });

  it('the list outlives a change of the account and back', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.mint();
    await mintOnce(o);
    await o.setWallet(otherWallet);
    await preview(o);
    expect(o.getSnapshot().simulations.map((row) => at(row.utxo))).toEqual([at(coin('b', 0))]);
  });

  it('after an unclear answer nothing is remembered and reset() reads nothing: a second try takes the same coin', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.mint();
    server.refuses = 'Failed to fetch';
    await preview(o);
    await expect(o.mint()).rejects.toThrow('Failed to fetch');
    o.reset();
    expect([server.reads, isOwnSpend(at(coin('a', 0))), o.getSnapshot().state]).toEqual([1, false, 'ready']);
    server.refuses = null;
    expect(await mintOnce(o)).toEqual([at(coin('a', 0))]);
  });

  it('reset() after a success whose read fails: no coin, no button, and a later read brings them back', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.mint();
    await mintOnce(o);
    server.listFails = true;
    o.reset();
    await settle();
    expect([o.getSnapshot().state, o.getSnapshot().failureCode]).toEqual(['error', 'coins-unavailable']);
    o.setFeeRate(10);
    await settle();
    await expect(o.mint()).rejects.toThrow();
    expect([server.sent.length, o.getSnapshot().simulations]).toEqual([1, []]);
    server.listFails = false;
    await o.refreshUtxos();
    expect(o.getSnapshot().simulations.map((row) => at(row.utxo))).toEqual([at(coin('b', 0))]);
  });
});

describe('two forms of a page, both ready to pay with the same coin', () => {
  const GONE = { failureCode: 'outpoint-spent', userMessage: expect.stringMatching(/^The selected funding UTXO .* is no longer available\. Confirm a funding UTXO again\.$/) };
  let nextRate = 10;
  const forms = {
    mint: async (server: Server) => {
      const o = server.mint();
      // Two mints from one coin at one fee rate would be the same transaction.
      await preview(o, nextRate++);
      return { o, go: () => o.mint() };
    },
    transfer: async (server: Server) => {
      const o = server.transfer();
      await o.setWallet(wallet);
      o.setCatUtxo({ catNumber: 42, catId: 'a'.repeat(64), txid: 'd'.repeat(64), vout: 0, value: 546 });
      o.setRecipientAddress(ORDINALS_ADDR);
      o.setFeeRate(10);
      await settle();
      return { o, go: () => o.transfer() };
    },
    bid: async (server: Server) => {
      const o = server.bid();
      await o.setWallet(wallet);
      o.setExpectedNames({ catIds: ['a'.repeat(64)] as never, inscriptionIds: [] });
      o.setTargetCat({ catNumber: 42, txid: 'd'.repeat(64), vout: 0, value: 546, scriptPubKey: PAYMENT.script });
      o.setSellerPaymentAddress(PAYMENT.address!);
      o.setPriceSats(21_000);
      o.setFeeRate(10);
      await settle();
      return { o, go: () => o.createBid() };
    },
    inscribe: async (server: Server) => {
      const o = server.inscribe();
      await o.setWallet(wallet);
      o.setContent({ source: { kind: 'file', body: new Uint8Array([1]), contentType: 'image/png' } });
      o.setFeeRate(2);
      await settle();
      return { o, go: () => o.mint() };
    },
    batch: async (server: Server) => {
      const o = server.inscribe();
      await o.setWallet(wallet);
      o.setBatch({ mode: 'separate-outputs', inscriptions: [1, 2].map((n) => ({ source: { kind: 'file' as const, body: new Uint8Array([n]), contentType: 'image/png' } })) });
      o.setFeeRate(2);
      await settle();
      return { o, go: () => o.mint() };
    },
  };
  const names = Object.keys(forms) as Array<keyof typeof forms>;
  const both = async (name: keyof typeof forms) => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const first = await forms.mint(server);
    const second = await forms[name](server);
    expect([first, second].map(({ o }) => o.getSnapshot().resolvedFundingUtxo?.txid)).toEqual([coin('a', 0).txid, coin('a', 0).txid]);
    return { server, first, second };
  };

  it.each(names)('%s: once the other form has sent, the wallet is not asked, and the next coin is offered', async (name) => {
    const { server, first, second } = await both(name);
    await first.go();
    await expect(second.go()).rejects.toMatchObject({ code: 'funding-selection-changed', droppedSelection: { txid: coin('a', 0).txid, vout: 0, reason: 'gone' } });
    await settle();
    expect(mockSign).toHaveBeenCalledTimes(1);
    expect([server.sent.length, server.transport.submitted]).toEqual([1, []]);
    expect(second.o.getSnapshot()).toMatchObject({ ...GONE, previewUpToDate: true, resolvedFundingUtxo: { txid: coin('b', 0).txid } });
    await second.go();
    expect(mockSign).toHaveBeenCalledTimes(2);
  });

  it.each(names)('%s: when the other form sends while the wallet is signing, one transaction goes out', async (name) => {
    const { server, first, second } = await both(name);
    const answer = mockSign.getMockImplementation()!;
    let sign: () => void = () => {};
    mockSign.mockImplementationOnce((input: SignInput) => new Observable<void>((o) => { sign = () => { o.next(); o.complete(); }; }).pipe(
      switchMap((): Observable<unknown> => answer(input))));
    const waiting = second.go().then(() => null, (err: unknown) => err as Error);
    await settle();
    expect(mockSign).toHaveBeenCalledTimes(1);
    await first.go();
    sign();
    expect(await waiting).toBeInstanceOf(Error);
    await settle();
    expect([server.sent.length, server.transport.submitted]).toEqual([1, []]);
    expect(second.o.getSnapshot().failureCode).toBe(name === 'mint' || name === 'transfer' ? `${name}-coin-spent` : 'outpoint-spent');
    expect(second.o.getSnapshot().resolvedFundingUtxo?.txid).toBe(coin('b', 0).txid);
  });

  /** A promise and the function that resolves it. */
  const gate = () => {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => { open = resolve; });
    return { opened, open };
  };
  const sending = names.filter((name) => name !== 'bid');

  it.each(sending)('%s: while the other form waits for the answer of the node, one transaction goes out', async (name) => {
    const { server, first, second } = await both(name);
    const { opened, open } = gate();
    server.answers = opened;
    const waiting = first.go();
    await settle();
    await expect(second.go()).rejects.toThrow();
    expect(second.o.getSnapshot().failureCode).toBe(name === 'mint' || name === 'transfer' ? `${name}-coin-spent` : 'outpoint-spent');
    open();
    await waiting;
    expect([server.sent.length, server.transport.submitted]).toEqual([1, []]);
  });

  it.each(sending)('%s: once the node has refused the other one, it goes out at the next try', async (name) => {
    const { server, first, second } = await both(name);
    const { opened, open } = gate();
    server.answers = opened;
    server.refuses = 'min relay fee not met';
    const waiting = first.go().catch(() => undefined);
    await settle();
    await expect(second.go()).rejects.toThrow();
    open();
    await waiting;
    server.refuses = null;
    await second.go();
    expect(server.sent.length + server.transport.submitted.length).toBe(name === 'inscribe' || name === 'batch' ? 2 : 1);
    expect(spentBy(server.sent[0] ?? server.transport.submitted[0])).toContain(at(coin('a', 0)));
  });

  it('a form that pays with another coin sends although the first one gets no answer', async () => {
    const { server, first, second } = await both('mint');
    server.answers = new Promise(() => {});
    void first.go();
    await settle();
    server.answers = Promise.resolve();
    (second.o as Cat21MintOrchestrator).setSelectedUtxo(coin('b', 90_000));
    await settle();
    await second.go();
    expect(server.sent.map(spentBy)).toEqual([[at(coin('b', 0))]]);
  });

  /** A transaction of another form that spends the coin at `d…d:0`, where the cat or the chosen sat sits. */
  const moveIt = () => rememberOwnSpend(hex.encode(btc.RawTx.encode({
    version: 2, segwitFlag: true, lockTime: 21, witnesses: [[new Uint8Array(64).fill(1)]],
    inputs: [{ txid: hex.decode('d'.repeat(64)), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xfffffffd }],
    outputs: [{ amount: 546n, script: PAYMENT.script }],
  })));

  it('transfer: the cat moves in the other form while its coin is read', async () => {
    const server = new Server([coin('a', 50_000)]);
    const { o, go } = await forms.transfer(server);
    server.whileReading = moveIt;
    await expect(go()).rejects.toThrow();
    expect(mockSign).toHaveBeenCalledTimes(0);
    expect(o.getSnapshot()).toMatchObject({ failureCode: 'outpoint-spent', userMessage: 'This coin has already been spent, so it cannot be moved.' });
  });

  it.each(['before the click', 'while the coins are read'])('inscribe onto a chosen sat: its coin moves in the other form %s', async (when) => {
    const server = new Server([coin('a', 50_000)]);
    const o = server.inscribe();
    const at = btc.p2tr(hex.decode(ORDINALS_XONLY), undefined, btc.NETWORK, true);
    await o.setWallet(wallet);
    o.setContent({
      source: { kind: 'file', body: new Uint8Array([1]), contentType: 'image/png' }, recipient: ORDINALS_ADDR,
      satTarget: { kind: 'in-utxo', offset: 0, utxo: { txid: 'd'.repeat(64), vout: 0, value: 546, scriptPubKey: at.script, tapInternalKey: hex.decode(ORDINALS_XONLY), address: ORDINALS_ADDR, offset: 0 } },
    });
    o.setFeeRate(2);
    await settle();
    expect(o.getSnapshot().resolvedFundingUtxo?.txid).toBe(coin('a', 0).txid);
    if (when === 'before the click') moveIt();
    else server.whileReading = moveIt;
    await expect(o.mint()).rejects.toMatchObject({ code: 'outpoint-spent' });
    expect(mockSign).toHaveBeenCalledTimes(0);
    expect(o.getSnapshot()).toMatchObject({
      failureCode: 'outpoint-spent',
      userMessage: 'The coin with the sat you chose was already spent by a transaction you sent from this page, so it is not used. Choose another sat.',
    });
  });

  it('a mint that was not sent for that reason is kept as not sent', async () => {
    const { server, first, second } = await both('mint');
    const answer = mockSign.getMockImplementation()!;
    let sign: () => void = () => {};
    mockSign.mockImplementationOnce((input: SignInput) => new Observable<void>((o) => { sign = () => { o.next(); o.complete(); }; }).pipe(switchMap(() => answer(input) as Observable<unknown>)));
    const waiting = second.go().catch(() => undefined);
    await settle();
    await first.go();
    sign();
    await waiting;
    expect(server.history.entries.map((entry) => entry.status).sort()).toEqual(['not-sent', 'pending']);
  });
});

describe('a spent coin is free again', () => {
  const start = async () => {
    const server = new Server([coin('a', 50_000)]);
    await mintOnce(server.mint());
    const coins = new PaymentCoins<TxnOutput>({ ...server, adoptKept: async () => {} });
    return { server, txid: txidOf(server.sent[0]), coins, load: async () => { await coins.load(wallet.paymentAddress); return coins.list.length; } };
  };

  it('after two answers that the node does not know the transaction, a minute apart, and a list read after the second', async () => {
    const { server, txid, load } = await start();
    server.status.set(txid, 'missing');
    expect(await load()).toBe(0);
    jest.setSystemTime(Date.now() + OWN_SPEND_GONE_MS - 1);
    expect(await load()).toBe(0);
    jest.setSystemTime(Date.now() + OWN_SPEND_ASK_MS);
    const before = server.reads;
    expect([await load(), server.reads - before]).toEqual([1, 2]);
  });

  it.each<[string, TxChainStatus | Error]>([['an answer that cannot be read', new Error('timeout')], ['the node has it', 'mempool'], ['it is in a block', 'confirmed']])('never because of: %s', async (_, answer) => {
    const { server, txid, load } = await start();
    server.status.set(txid, answer);
    for (let i = 0; i < 5; i++) {
      expect(await load()).toBe(0);
      jest.setSystemTime(Date.now() + OWN_SPEND_GONE_MS);
    }
  });

  it('the node is asked about it once in 30 seconds, however often the list is read', async () => {
    const { server, load } = await start();
    for (let i = 0; i < 3; i++) await load();
    expect(server.asked).toHaveLength(1);
  });

  it('with it goes a second transaction that spent its change', async () => {
    const server = new Server([coin('a', 50_000)]);
    const o = server.mint();
    await mintOnce(o);
    const change = server.change(true);
    server.coins = [change];
    o.reset();
    expect(await mintOnce(o)).toEqual([at(change)]);
    server.coins = [coin('a', 50_000)];
    server.status.set(txidOf(server.sent[0]), 'missing');
    const coins = new PaymentCoins<TxnOutput>({ ...server, adoptKept: async () => {} });
    await coins.load(wallet.paymentAddress);
    jest.setSystemTime(Date.now() + OWN_SPEND_GONE_MS);
    await coins.load(wallet.paymentAddress);
    expect([coins.list.map(at), isOwnSpend(at(change))]).toEqual([[at(coin('a', 0))], false]);
  });

  it('not when the node had it in between', async () => {
    const { server, txid, load } = await start();
    for (const answer of ['missing', 'mempool', 'missing'] as const) {
      server.status.set(txid, answer);
      expect(await load()).toBe(0);
      jest.setSystemTime(Date.now() + OWN_SPEND_GONE_MS);
    }
  });

  it('not when the list read after the second answer no longer has it', async () => {
    const { server, txid, coins, load } = await start();
    server.status.set(txid, 'missing');
    await load();
    jest.setSystemTime(Date.now() + OWN_SPEND_GONE_MS);
    let reads = 0;
    const late = new PaymentCoins<TxnOutput>({ adoptKept: async () => {}, txStatus: server.txStatus, getUtxos: async () => (reads++ === 0 ? server.coins : []) });
    await late.load(wallet.paymentAddress);
    expect([reads, late.list, coins.list, isOwnSpend(at(coin('a', 0)))]).toEqual([2, [], [], true]);
  });

  it('a read that a newer one has overtaken changes nothing', async () => {
    let release: (coins: TxnOutput[]) => void = () => {};
    let reads = 0;
    const coins = new PaymentCoins<TxnOutput>({ adoptKept: async () => {}, txStatus: async () => 'missing', getUtxos: () => (reads++ === 0 ? new Promise((resolve) => { release = resolve; }) : Promise.resolve([coin('b', 2)])) });
    const slow = coins.load('x');
    expect(await coins.load('x')).toBe(true);
    release([coin('a', 1)]);
    expect([await slow, coins.list.map(at)]).toEqual([false, [at(coin('b', 0))]]);
  });

  it('a hex that is no transaction keeps nothing and does not throw', () => {
    expect(() => rememberOwnSpend('deadbeef')).not.toThrow();
  });
});

describe('a wallet whose only coin was spent waits for its change', () => {
  /** One mint from the only coin, `reset()`, the fee rate again. `lists` says how the server shows the change. */
  const waiting = async (lists: 'nothing' | 'unconfirmed change') => {
    const server = new Server([coin('a', 50_000)]);
    const o = server.mint();
    const leave = o.subscribe(() => {});
    await mintOnce(o);
    server.coins = lists === 'nothing' ? [] : [server.change(false)];
    server.asked = [];
    o.reset();
    await preview(o);
    return { server, o, leave, txid: txidOf(server.sent[0]) };
  };
  const confirm = ({ server, txid }: { server: Server; txid: string }) => {
    server.coins = [server.change(true)];
    server.status.set(txid, 'confirmed');
  };

  it.each(['nothing', 'unconfirmed change'] as const)('the server lists %s: the sentence is there, minting refuses, and a block frees the button without a click', async (lists) => {
    const w = await waiting(lists);
    expect(w.o.getSnapshot().insufficientFunds).toMatchObject({ kind: 'waiting-for-block', userMessage: WAIT, userMessageParts: [WAIT], paymentAddress: wallet.paymentAddress });
    await expect(w.o.mint()).rejects.toThrow();
    expect(w.server.sent).toHaveLength(1);
    confirm(w);
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect([w.o.getSnapshot().insufficientFunds, w.o.getSnapshot().resolvedFundingUtxo?.txid]).toEqual([null, w.txid]);
  });

  it('a change that would not cover it: the sentence with the amount', async () => {
    const { o } = await waiting('nothing');
    o.setFeeRate(1_000);
    await settle();
    expect(o.getSnapshot().insufficientFunds?.kind).toBe('no-coins');
  });

  it('the coin that would cover it is an unread one from somebody else: the wait for the change is not its cause', async () => {
    const { o, server } = await waiting('nothing');
    server.coins = [coin('c', 90_000, false)];
    await o.refreshUtxos();
    expect([o.getSnapshot().resolvedFundingStatus, o.getSnapshot().insufficientFunds]).toEqual(['expert-required', null]);
  });

  it('an address of another network has no change underway', () => {
    rememberOwnSpend(historyTx(1).hex);
    expect(ownChangeUnderway(wallet.paymentAddress, Network.Regtest, null)).toEqual([]);
  });

  it('the first output of a transaction, where the cat sits, is no change', () => {
    const paying = (...values: number[]) => {
      const tx = new btc.Transaction();
      tx.addInput({ txid: 'a'.repeat(64), index: 0, witnessUtxo: { script: PAYMENT.script, amount: 100_000n } });
      for (const value of values) tx.addOutput({ script: PAYMENT.script, amount: BigInt(value) });
      return signed(tx.toPSBT());
    };
    const underwayAfter = (txHex: string) => {
      forgetOwnSpendsForTests();
      rememberOwnSpend(txHex);
      return ownChangeUnderway(wallet.paymentAddress, Network.Mainnet, 1_000);
    };
    const withChange = paying(546, 40_000);
    expect([underwayAfter(paying(40_000)), underwayAfter(withChange)]).toEqual([[], [txidOf(withChange)]]);
  });

  it('a change the person chooses is not talked over', async () => {
    const { o, server } = await waiting('unconfirmed change');
    o.setSelectedUtxo({ ...server.change(false), bucket: 'failed' } as TxnOutput);
    await settle();
    const { insufficientFunds, assetConsentRequests } = o.getSnapshot();
    expect([insufficientFunds, assetConsentRequests.map((request) => request.outpoint)]).toEqual([null, [at(server.change(false))]]);
  });

  it('one question in 30 seconds; an answer that cannot be read counts as not confirmed', async () => {
    const { server, txid } = await waiting('nothing');
    server.status.set(txid, new Error('timeout'));
    const reads = server.reads;
    await jest.advanceTimersByTimeAsync(4 * OWN_SPEND_ASK_MS);
    expect([server.asked, server.reads - reads]).toEqual([[txid, txid, txid, txid], 0]);
  });

  it('after a declined signature too: another form takes the only coin, and its block frees the button without a click', async () => {
    const server = new Server([coin('a', 50_000)]);
    const [o, other] = [server.mint(), server.mint()];
    o.subscribe(() => {});
    await preview(o);
    mockSign.mockImplementationOnce(() => { throw new Error('User rejected the request.'); });
    await expect(o.mint()).rejects.toThrow('User rejected');
    await mintOnce(other);
    server.coins = [];
    await o.refreshUtxos();
    await settle();
    expect([o.getSnapshot().failureCode, o.getSnapshot().insufficientFunds?.kind]).toEqual(['wallet-declined', 'waiting-for-block']);
    const txid = txidOf(server.sent[0]);
    confirm({ server, txid });
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    const { insufficientFunds, resolvedFundingUtxo, failureCode } = o.getSnapshot();
    expect([insufficientFunds, resolvedFundingUtxo?.txid, failureCode]).toEqual([null, txid, 'wallet-declined']);
  });

  it('confirmed, but the change is not listed yet: the list is read again at the next question', async () => {
    const w = await waiting('nothing');
    w.server.status.set(w.txid, 'confirmed');
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect(w.o.getSnapshot().insufficientFunds?.kind).toBe('waiting-for-block');
    confirm(w);
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect(w.o.getSnapshot().insufficientFunds).toBeNull();
  });

  it('the server still answers from before the transaction: the list is read again every 30 seconds, and the spent coin stays out of it', async () => {
    const { server, o, txid } = await waiting('nothing');
    const old = coin('a', 50_000);
    server.coins = [old];
    await o.refreshUtxos();
    const seen: unknown[] = [];
    const look = () => {
      const s = o.getSnapshot();
      seen.push([server.reads, s.insufficientFunds?.kind, s.resolvedFundingUtxo, s.fundingRecommendation.candidates.map(at)]);
    };
    server.reads = 0;
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    look();
    // The server has read the transaction, which is still in no block.
    server.coins = [server.change(false)];
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    look();
    await jest.advanceTimersByTimeAsync(4 * OWN_SPEND_ASK_MS);
    look();
    const change = `${txid}:${server.change(false).vout}`;
    expect(seen).toEqual([
      [1, 'waiting-for-block', null, []],
      [2, 'waiting-for-block', null, [change]],
      [2, 'waiting-for-block', null, [change]],
    ]);
    await expect(o.mint()).rejects.toThrow();
    expect([isOwnSpend(at(old)), server.sent]).toEqual([true, [server.sent[0]]]);
  });

  it('a list that cannot be read keeps the person waiting', async () => {
    const w = await waiting('nothing');
    confirm(w);
    w.server.listFails = true;
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect([w.o.getSnapshot().state, w.o.getSnapshot().insufficientFunds?.kind]).toEqual(['ready', 'waiting-for-block']);
    w.server.listFails = false;
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect(w.o.getSnapshot().insufficientFunds).toBeNull();
  });

  it('a hidden page asks nothing; back on it, the question comes at once, but never within 30 seconds of the last', async () => {
    const { server } = await waiting('nothing');
    show('hidden');
    await jest.advanceTimersByTimeAsync(5 * OWN_SPEND_ASK_MS);
    expect(server.asked).toHaveLength(0);
    show('visible');
    await jest.advanceTimersByTimeAsync(1);
    expect(server.asked).toHaveLength(1);
    show('hidden');
    show('visible');
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS - 2);
    expect(server.asked).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2);
    expect(server.asked).toHaveLength(2);
  });

  it.each<[string, (o: Cat21MintOrchestrator) => unknown]>([
    ['reset()', (o) => o.reset()],
    ['another account', (o) => o.setWallet(otherWallet)],
    ['a disconnect', (o) => o.setWallet(null)],
  ])('%s ends the questions', async (_, end) => {
    const { server, o } = await waiting('nothing');
    end(o);
    await settle();
    server.asked = [];
    await jest.advanceTimersByTimeAsync(5 * OWN_SPEND_ASK_MS);
    expect(server.asked).toEqual([]);
  });

  it('the last listener that leaves ends the questions, a new one starts them again', async () => {
    const { server, o, leave } = await waiting('nothing');
    const leaveToo = o.subscribe(() => {});
    leave();
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect(server.asked).toHaveLength(1);
    leaveToo();
    await jest.advanceTimersByTimeAsync(5 * OWN_SPEND_ASK_MS);
    expect(server.asked).toHaveLength(1);
    o.subscribe(() => {});
    await settle();
    expect(server.asked).toHaveLength(2);
  });

  it('a page that does not wait asks nothing', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 90_000)]);
    const o = server.mint();
    o.subscribe(() => {});
    await mintOnce(o);
    server.coins = [coin('b', 90_000)];
    o.reset();
    await preview(o);
    server.asked = [];
    await jest.advanceTimersByTimeAsync(5 * OWN_SPEND_ASK_MS);
    expect(server.asked).toEqual([]);
  });

  it('two transactions are asked about in turn, one per question', async () => {
    const server = new Server([coin('a', 50_000), coin('b', 50_000)]);
    const o = server.mint();
    o.subscribe(() => {});
    await mintOnce(o);
    o.reset();
    await mintOnce(o);
    server.coins = [];
    o.reset();
    await preview(o);
    server.asked = [];
    await jest.advanceTimersByTimeAsync(4 * OWN_SPEND_ASK_MS);
    const [one, two] = server.sent.map(txidOf);
    expect(server.asked).toEqual([one, two, one, two]);
  });
});

describe('a page that is loaded again', () => {
  const [first, second] = [coin('a', 50_000), coin('b', 90_000)];
  /** The page forgets what it did; the browser keeps the history. */
  const reload = () => forgetOwnSpendsForTests();
  /** A wallet that minted from its only coin before the reload; `status` is what the history says by now. */
  const afterReload = async (status: CatMintHistoryEntry['status'] = 'pending', payer: string | null = wallet.paymentAddress) => {
    const server = new Server([first]);
    await mintOnce(server.mint());
    const [entry] = server.history.entries as CatMintHistoryEntry[];
    await server.history.storage.save([{ ...entry, status, payer }]);
    server.asked = [];
    reload();
    const o = server.mint();
    o.subscribe(() => {});
    return { server, o, txid: txidOf(server.sent[0]) };
  };

  it.each(['mint', 'transfer', 'bid', 'inscribe'] as const)('%s: a coin spent before counts as spent as soon as the wallet is there', async (form) => {
    const server = new Server([first, second]);
    await mintOnce(server.mint());
    reload();
    Object.assign(server.transport, { history: server.history });
    const o = server[form]();
    expect(isOwnSpend(at(first))).toBe(false);
    await o.setWallet(wallet);
    expect(isOwnSpend(at(first))).toBe(true);
  });

  it('the wallet waits for the change, and a block frees the button', async () => {
    const { server, o, txid } = await afterReload();
    await preview(o);
    expect(o.getSnapshot().insufficientFunds).toMatchObject({ kind: 'waiting-for-block', userMessage: WAIT });
    server.coins = [server.change(true)];
    server.status.set(txid, 'confirmed');
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect([o.getSnapshot().insufficientFunds, o.getSnapshot().resolvedFundingUtxo?.txid]).toEqual([null, txid]);
  });

  it('replaced by another transaction: the spent coin stays out and the wait ends', async () => {
    const { server, o, txid } = await afterReload();
    server.coins = [];
    server.status.set(txid, 'missing');
    await preview(o);
    expect(o.getSnapshot().insufficientFunds?.kind).toBe('waiting-for-block');
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS + OWN_SPEND_GONE_MS);
    expect([o.getSnapshot().insufficientFunds?.kind, isOwnSpend(at(first)), o.getSnapshot().fundingRecommendation.candidates]).toEqual(['no-coins', true, []]);
  });

  it.each<[CatMintHistoryEntry['status'], boolean]>([['pending', true], ['missing', true], ['confirmed', true], ['not-sent', false]])('a mint that is %s in the history: its coin is out of the list: %s', async (status, isOut) => {
    const { o } = await afterReload(status);
    await o.setWallet(wallet);
    expect(isOwnSpend(at(first))).toBe(isOut);
  });

  it.each([['with change to wait for', wallet.paymentAddress], ['without', null]])('a mint the node lost gives its coin back after two answers, without a click and for good: %s', async (_, payer) => {
    const { server, o, txid } = await afterReload('missing', payer);
    server.status.set(txid, 'missing');
    await preview(o);
    expect(o.getSnapshot().resolvedFundingUtxo).toBeNull();
    await jest.advanceTimersByTimeAsync(OWN_SPEND_ASK_MS);
    expect(o.getSnapshot().resolvedFundingUtxo).toBeNull();
    await jest.advanceTimersByTimeAsync(OWN_SPEND_GONE_MS);
    expect(o.getSnapshot().resolvedFundingUtxo?.txid).toBe(first.txid);
    await o.refreshUtxos();
    await settle();
    expect(o.getSnapshot().resolvedFundingUtxo?.txid).toBe(first.txid);
  });

  it.each<[string, CatMintHistoryEntry['status'], string | null]>([
    ['paid from another network', 'pending', btc.p2wpkh(hex.decode(PAYMENT_PUB), btc.TEST_NETWORK).address!],
    ['of an unknown payer', 'pending', null],
    ['in a block', 'confirmed', wallet.paymentAddress],
  ])('a mint %s is no reason to wait', async (_, status, payer) => {
    const { server, o } = await afterReload(status, payer);
    server.coins = [];
    await preview(o);
    expect([isOwnSpend(at(first)), o.getSnapshot().insufficientFunds?.kind]).toEqual([true, 'no-coins']);
  });

  const [commit, reveal] = [historyTx(1), historyTx(2)];
  const inscribed = (status: InscribeHistoryEntry['status']): InscribeHistoryEntry => ({
    v: 2, kind: 'inscribe', createdAt: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', inscriptionIds: [`${reveal.txid}i0`],
    commitInputs: spentBy(commit.hex), status, commit: status === 'exported' ? { ...commit, hex: null } : commit, reveal,
  });
  it.each<[InscribeHistoryEntry['status'], boolean[]]>([
    ['pending', [true, true]], ['confirmed', [true, true]], ['commit-only', [true, false]], ['commit-missing', [true, false]], ['exported', [false, false]], ['not-sent', [false, false]],
  ])('an inscribe that is %s: the coins of its commit and of its reveal are out of the list: %s', async (status, expected) => {
    const history = memoryWalletHistory();
    await history.storage.save([inscribed(status)]);
    await adoptKeptSpends(history, Network.Mainnet);
    expect([commit, reveal].map((tx) => isOwnSpend(spentBy(tx.hex)[0]))).toEqual(expected);
  });

  it.each(['commit-only', 'pending'] as const)('the reveal of a %s inscribe still goes out', async (status) => {
    const history = memoryWalletHistory();
    await history.storage.save([inscribed(status)]);
    await adoptKeptSpends(history, Network.Mainnet);
    const sendTransaction = jest.fn(async () => reveal.txid);
    const { finding } = await checkHistoryEntry(inscribed(status), {
      txStatus: async (id) => (id === commit.txid ? 'mempool' : 'missing'), spenderOf: async () => ({ by: null }), txHex: async () => commit.hex,
      tipHeight: async () => 1, blockHeightOf: async () => 1, refusalOf: async () => null, sendTransaction,
    });
    expect([finding, sendTransaction.mock.calls]).toEqual(['waiting', [[reveal.hex]]]);
  });

  it('two entries with one coin: it belongs to the one the node knew', async () => {
    const rival = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    rival.addInput({ txid: HISTORY_PARENT_TXID, index: 1 });
    rival.addOutput({ script: new Uint8Array([0x51]), amount: 2_000n });
    rival.updateInput(0, { finalScriptSig: new Uint8Array([0x51]) }, true);
    const entry = (tx: { txid: string; hex: string }, status: CatMintHistoryEntry['status'], createdAt: number): CatMintHistoryEntry => ({ v: 2, kind: 'cat-mint', createdAt, recipients: ['bc1pto'], payer: 'bc1qpayer', status, tx });
    const history = memoryWalletHistory();
    await history.storage.save([entry({ txid: rival.id, hex: rival.hex }, 'missing', 2), entry(commit, 'pending', 1)]);
    const coins = new PaymentCoins<TxnOutput>({ adoptKept: () => adoptKeptSpends(history, Network.Mainnet), txStatus: async () => 'mempool', getUtxos: async () => [{ txid: HISTORY_PARENT_TXID, vout: 1, value: 1, status: { confirmed: true } }] });
    await coins.load('x');
    expect(coins.doubted).toEqual([commit.txid]);
  });

  it.each([['an unclear answer', 'Failed to fetch', 'pending'], ['a refusal', 'min relay fee not met', 'not-sent']])('after %s the coin is still there when the list is read again: a second try takes the same one', async (_, refusal, status) => {
    const server = new Server([first, second]);
    const o = server.mint();
    server.refuses = refusal;
    await preview(o);
    await expect(o.mint()).rejects.toThrow(refusal);
    expect(server.history.entries.map((entry) => entry.status)).toEqual([status]);
    o.reset();
    await o.refreshUtxos();
    server.refuses = null;
    expect(await mintOnce(o)).toEqual([at(first)]);
  });

  it.each<[string, () => unknown]>([
    ['a transaction that is not the one its id names', () => [{ ...inscribed('pending'), commit: { txid: commit.txid, hex: reveal.hex } }]],
    ['no entry at all', () => 'something else'],
    ['a storage that cannot be read', () => { throw new Error('denied'); }],
  ])('%s changes nothing in the coin list', async (_, load) => {
    const history = memoryWalletHistory();
    const coins = new PaymentCoins<TxnOutput>({
      adoptKept: () => adoptKeptSpends({ ...history, storage: { ...history.storage, load: load as () => unknown[] } }, Network.Mainnet), txStatus: async () => 'missing', getUtxos: async () => [first],
    });
    await coins.load('x');
    expect([coins.list.map(at), [commit, reveal].map((tx) => isOwnSpend(spentBy(tx.hex)[0]))]).toEqual([[at(first)], [false, false]]);
  });
});

describe('a coin the action itself spends, already spent by this page', () => {
  const spent = historyTx(1);
  const [txid, vout] = spentBy(spent.hex)[0].split(':');
  const expected = (role: ActionInputExpectation['role'], inscriptionNumber?: number): ActionInputExpectation =>
    ({ role, txid, vout: Number(vout), offset: 0, parentInscriptionId: 'x', ...(inscriptionNumber ? { inscriptionNumber } : {}) });
  const read = (e: ActionInputExpectation) => readActionInputs({ classify: async () => 'clean' }, unreadCatUtxoPort, [e]);

  it.each<[ActionInputExpectation, string]>([
    [expected('parent'), 'The parent inscription is being moved in a transaction that is not confirmed yet. Try again once it is confirmed.'],
    [expected('sat-source'), 'The coin with the sat you chose was already spent by a transaction you sent from this page, so it is not used. Choose another sat.'],
    [expected('satpoint', 3), 'A coin with a sat you chose was already spent by a transaction you sent from this page, so nothing was sent. Choose another sat for inscription\u00a03.'],
    [expected('padding'), 'This coin has already been spent, so it is not used.'],
  ])('%#: refused with its own sentence', async (e, userMessage) => {
    rememberOwnSpend(spent.hex);
    await expect(read(e)).rejects.toMatchObject({ code: 'outpoint-spent', userMessage, details: { role: e.role, outpoint: `${txid}:${vout}` } });
  });

  it('a clean coin no transaction of this page spends is read as usual', async () => {
    expect(await read(expected('sat-source'))).toEqual({ leavings: [], chosenRareSat: null });
  });
});

describe('what a sent transaction leaves in the list', () => {
  const [commit, reveal] = [historyTx(1), historyTx(2)];
  const kept = () => [commit, reveal].map((tx) => isOwnSpend(spentBy(tx.hex)[0]));

  it.each<[string, () => Promise<string>, boolean]>([
    ['accepted', async () => commit.txid, true],
    ['known to the node already', async () => { throw new Error('txn-already-in-mempool'); }, true],
    ['refused', async () => { throw new Error('min relay fee not met'); }, false],
    ['no clear answer', async () => { throw new Error('Failed to fetch'); }, false],
  ])('one transaction, %s', async (_, send, isKept) => {
    await sendUnlessOut(commit.hex, 'mint', { send, txStatus: async () => 'missing' }).catch(() => undefined);
    expect(kept()).toEqual([isKept, false]);
  });

  const pair = {
    commitHex: commit.hex, revealHex: reveal.hex, commitTxId: commit.txid, revealTxId: reveal.txid, commitAddress: 'bc1pcommit',
    ephemeral: { privKey: new Uint8Array(32).fill(7), pubkeyXonly: new Uint8Array(32).fill(8) },
    inscriptionCount: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', walletType: KnownOrdinalWalletType.xverse,
  };
  const answer = (commitError: string | null, revealError: string | null): PackageSubmitOutcome[] => [{ endpoint: 'x', kind: 'result', result: {
    package_msg: commitError || revealError ? 'transaction failed' : 'success',
    'tx-results': { w1: { txid: commit.txid, error: commitError }, w2: { txid: reveal.txid, error: revealError } },
  } }];
  const failed: PackageSubmitOutcome[] = [{ endpoint: 'x', kind: 'failed', status: -1, body: 'ECONNRESET' }];
  const refuse = async () => { throw new Error('min relay fee not met'); };

  it.each<[string, PackageSubmitOutcome[], () => Promise<string>, boolean[]]>([
    ['both are accepted', answer(null, null), refuse, [true, true]],
    ['only the commit is accepted', answer(null, 'min relay fee not met'), refuse, [true, false]],
    ['the reveal is accepted when it is sent again', answer(null, 'min relay fee not met'), async () => reveal.txid, [true, true]],
    ['neither is accepted', answer('min relay fee not met', 'bad-txns-inputs-missingorspent'), refuse, [false, false]],
    ['nothing is known', failed, refuse, [false, false]],
  ])('a commit and a reveal, %s', async (_, outcomes, sendTransaction, expected) => {
    const transport = { ...recordingInscribeTransport(), submitPackage: async () => outcomes, sendTransaction };
    const done = broadcastCommitAndReveal(transport, pair).catch(() => undefined);
    await jest.runAllTimersAsync();
    await done;
    expect(kept()).toEqual(expected);
  });

  /** Another transaction that spends the first coin of `tx`. */
  const rival = (tx: { hex: string }): string => {
    const [txid, vout] = spentBy(tx.hex)[0].split(':');
    const other = new btc.Transaction();
    other.addInput({ txid, index: Number(vout), witnessUtxo: { script: PAYMENT.script, amount: 100_000n } });
    other.addOutput({ script: PAYMENT.script, amount: 1_234n });
    return signed(other.toPSBT());
  };

  it.each<[string, boolean, string[]]>([['the same transaction', false, [commit.hex]], ['another one with the same coin', true, []]])('sending after %s went out', async (_, isRival, expected) => {
    rememberOwnSpend(isRival ? rival(commit) : commit.hex);
    const sent: string[] = [];
    const send = async (txHex: string) => { sent.push(txHex); return commit.txid; };
    await sendUnlessOut(commit.hex, 'mint', { send, txStatus: async () => 'missing' }).catch(() => undefined);
    expect(sent).toEqual(expected);
  });

  it.each([['commit', commit], ['reveal', reveal]] as const)('a pair whose %s spends a coin of another transaction is not sent', async (_, tx) => {
    rememberOwnSpend(rival(tx));
    const transport = recordingInscribeTransport();
    await expect(broadcastCommitAndReveal(transport, pair)).rejects.toMatchObject({ code: 'outpoint-spent', userMessage: 'This coin has already been spent, so it is not used.' });
    expect([transport.calls, transport.history.entries]).toEqual([['testPackage'], []]);
  });

  it('a commit that is out keeps its reveal when that spends a coin of another transaction', async () => {
    rememberOwnSpend(rival(reveal));
    const transport = recordingInscribeTransport();
    const testPackage = async (hexes: readonly string[]) => hexes.map((h) => ({ txid: txidOf(h), allowed: h !== commit.hex, 'reject-reason': h === commit.hex ? 'txn-already-in-mempool' : null }));
    await expect(broadcastCommitAndReveal({ ...transport, testPackage }, pair)).rejects.toMatchObject({ name: 'InscribeRevealPendingError' });
    expect([transport.calls, transport.history.entries.length]).toEqual([[], 1]);
  });

  it('a reveal from the history that spends a coin of another transaction stays there', async () => {
    rememberOwnSpend(rival(reveal));
    const entry = { v: 2, kind: 'inscribe', createdAt: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', count: 1, status: 'commit-only', commit, reveal } as unknown as InscribeHistoryEntry;
    const sendTransaction = jest.fn(async () => reveal.txid);
    const { finding } = await checkHistoryEntry(entry, {
      txStatus: async (id) => (id === commit.txid ? 'mempool' : 'missing'), spenderOf: async () => ({ by: null }), txHex: async () => commit.hex,
      tipHeight: async () => 1, blockHeightOf: async () => 1, refusalOf: async () => null, sendTransaction,
    });
    expect([finding, sendTransaction.mock.calls]).toEqual(['commit-only', []]);
  });

  /** Every way of sending, held up at one point; `tx` is one of the transactions it sends. */
  const node = (sendTransaction: () => Promise<string>) => ({
    txStatus: async (id: string): Promise<TxChainStatus> => (id === commit.txid ? 'mempool' : 'missing'), spenderOf: async () => ({ by: null }), txHex: async () => commit.hex,
    tipHeight: async () => 1, blockHeightOf: async () => 1, refusalOf: async () => null, sendTransaction,
  });
  const inscribed = { v: 2, kind: 'inscribe', createdAt: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', inscriptionIds: [`${reveal.txid}i0`], commitInputs: null, status: 'commit-only', commit, reveal } as InscribeHistoryEntry;
  const minted = { v: 2, kind: 'cat-mint', createdAt: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', status: 'missing', tx: commit } as CatMintHistoryEntry;
  const ways: Array<[string, { hex: string }, (hold: () => Promise<never>) => Promise<unknown>]> = [
    ['one transaction', commit, (hold) => sendUnlessOut(commit.hex, 'mint', { send: hold, txStatus: async () => 'missing' })],
    ...([['commit', commit], ['reveal', reveal]] as const).flatMap(([name, tx]): typeof ways => [
      [`a pair, held by its ${name}, while it is stored`, tx, (hold) => {
        const transport = recordingInscribeTransport();
        return broadcastCommitAndReveal({ ...transport, history: { ...transport.history, storage: { ...transport.history.storage, save: hold } } }, pair);
      }],
      [`a pair, held by its ${name}, while it is sent`, tx, (hold) => broadcastCommitAndReveal({ ...recordingInscribeTransport(), submitPackage: async () => { await hold().catch(() => undefined); return answer('min relay fee not met', 'min relay fee not met'); } }, pair)],
      [`a pair from the history, held by its ${name}`, tx, async (hold) => {
        const stores = memoryWalletHistory();
        await stores.storage.save([{ ...inscribed, status: 'commit-missing' }]);
        return resendFromWalletHistory(stores, commit.txid, { ...node(refuse), txStatus: async () => 'missing' }, { testPackage: hold, submitPackage: hold });
      }],
    ]),
    ['a reveal after its commit', reveal, (hold) => broadcastCommitAndReveal({ ...recordingInscribeTransport(), submitPackage: async () => answer(null, 'min relay fee not met'), sendTransaction: hold }, pair)],
    ['a reveal from the history', reveal, (hold) => checkHistoryEntry(inscribed, node(hold))],
    ['a mint from the history', commit, async (hold) => {
      const stores = memoryWalletHistory();
      await stores.storage.save([minted]);
      return resendFromWalletHistory(stores, commit.txid, { ...node(hold), txStatus: async () => 'missing' }, recordingInscribeTransport());
    }],
  ];

  it.each(ways)('%s: another transaction with its coin waits for the answer, and goes out after a refusal', async (_, tx, start) => {
    const other = rival(tx);
    const sent: string[] = [];
    const sendOther = () => sendUnlessOut(other, 'mint', { send: async (txHex) => { sent.push(txHex); return txidOf(txHex); }, txStatus: async () => 'missing' });
    let answerNow: () => void = () => {};
    const held = new Promise<never>((__, reject) => { answerNow = () => reject(new Error('min relay fee not met')); });
    let isHeld = false;
    const done = start(() => { isHeld = true; return held; }).catch(() => undefined);
    await jest.runAllTimersAsync();
    expect(isHeld).toBe(true);
    await expect(sendOther()).rejects.toThrow();
    expect(sent).toEqual([]);
    answerNow();
    await jest.runAllTimersAsync();
    await done;
    await sendOther();
    expect(sent).toEqual([other]);
  });

  it('two attempts with the same transaction: the end of one does not free the coins of the other', async () => {
    const attempt = (send: () => Promise<string>) => sendUnlessOut(commit.hex, 'mint', { send, txStatus: async () => 'missing' }).catch(() => undefined);
    void attempt(() => new Promise(() => {}));
    await attempt(refuse);
    const send = jest.fn(async () => 'x');
    await expect(sendUnlessOut(rival(commit), 'mint', { send, txStatus: async () => 'missing' })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(0);
  });

  it.each([['accepted', async () => reveal.txid, true], ['refused', refuse, false]] as const)('a reveal sent later from the history, %s', async (_, sendTransaction, isKept) => {
    const entry = { v: 2, kind: 'inscribe', createdAt: 1, recipients: ['bc1pto'], payer: 'bc1qpayer', count: 1, status: 'commit-only', commit, reveal } as unknown as InscribeHistoryEntry;
    await checkHistoryEntry(entry, {
      txStatus: async (id) => (id === commit.txid ? 'mempool' : 'missing'), spenderOf: async () => ({ by: null }), txHex: async () => commit.hex,
      tipHeight: async () => 1, blockHeightOf: async () => 1, refusalOf: async () => null, sendTransaction,
    });
    expect(kept()[1]).toBe(isKept);
  });

  it('a reveal of the history that is in the mempool already: its coins are kept, nothing is sent', async () => {
    const send = jest.fn(async () => reveal.txid);
    await checkHistoryEntry(inscribed, { ...node(send), txStatus: async () => 'mempool' });
    expect([kept()[1], send.mock.calls]).toEqual([true, []]);
  });
});
