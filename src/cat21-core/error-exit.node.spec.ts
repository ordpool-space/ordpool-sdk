/**
 * @test-kind unit
 * Real:   the mint, transfer, create-bid, accept-bid and inscribe orchestrators, the CAT-21 wallet's signer and the watch-only one, keys and signatures
 * Faked:  the coins, the scan, the node's answer, the wallet's window object, the person at the wallet
 * Proves: a refused fee, a preview that failed and coins that were not read each give the button back in the way
 *         `ErrorExit` says, and the second click sends one transaction; where only waiting or room in the browser helps,
 *         the same form can be sent again at once, unless something may be out; what comes in by itself leaves a refusal on
 *         screen; after an unclear answer nothing gives the button back
 */
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Cat21AcceptBidOrchestrator } from '../cat21-bid/cat21-accept-bid-orchestrator.js';
import { prepareBidBuyerInput } from '../cat21-bid/cat21-bid-input-adapter.js';
import { buildCat21BidPsbt } from '../cat21-bid/cat21-bid.helper.js';
import { Cat21CreateBidOrchestrator } from '../cat21-bid/cat21-create-bid-orchestrator.js';
import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import type { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { toPaymentAddress } from '../wallet/address-types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { awaitsClick } from './awaits-click.js';
import { ErrorExit } from './error-exit.js';
import { ONE_CAT_ID, oneCatUtxoPort, unreadCatUtxoPort } from './cat-utxo-content.fixtures.js';

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const ORDINALS_KEY = new Uint8Array(32).fill(0xcd);
const payment = secp256k1.getPublicKey(PAYMENT_KEY, true);
const ordinals = schnorr.getPublicKey(ORDINALS_KEY);
const other = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0x12)), undefined, btc.NETWORK).address!;
const walletOf = (type: KnownOrdinalWalletType) => ({
  type,
  paymentAddress: btc.p2wpkh(payment, btc.NETWORK).address!, paymentPublicKey: hex.encode(payment),
  ordinalsAddress: btc.p2tr(ordinals, undefined, btc.NETWORK).address!, ordinalsPublicKey: hex.encode(ordinals),
});
const coin: TxnOutput = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const CAT = { txid: 'a'.repeat(64), vout: 0, value: 546 };

const REFUSED = 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}';
/** The same refusal, as `testmempoolaccept` gives it for a pair. */
const PAIR_REFUSED = 'min relay fee not met';
/** Only waiting helps here. */
const TOO_LONG = 'sendrawtransaction RPC error: {"code":-26,"message":"too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]"}';
const PAIR_REASONS: Record<string, string> = { [REFUSED]: PAIR_REFUSED, [TOO_LONG]: 'too-long-mempool-chain' };
const LOST = 'Failed to fetch';

function signed(psbt: Uint8Array): btc.Transaction {
  const tx = btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true });
  for (let i = 0; i < tx.inputsLength; i++) {
    const { witnessUtxo } = tx.getInput(i);
    if (witnessUtxo && hex.encode(witnessUtxo.script) === hex.encode(btc.p2tr(ordinals, undefined, btc.NETWORK).script)) tx.updateInput(i, { tapInternalKey: ordinals }, true);
  }
  for (const key of [PAYMENT_KEY, ORDINALS_KEY]) { try { tx.sign(key, [btc.SigHash.DEFAULT, btc.SigHash.ALL]); } catch { /* no input of this key */ } }
  return tx;
}

/** What the world answers, changed by each test. */
class World {
  node: string | null = null;
  coinsFail = false;
  previewFails = false;
  /** The wallet outside the browser declines. */
  declines = false;
  sent: string[] = [];
  asked = 0;
  getUtxos = async () => { if (this.coinsFail) throw new Error('electrs is away'); return this.coins; };
  /** The coins as the page lists them now. */
  coins = [coin];
  /** The simulation asks for the scan first, so a scan that cannot be had fails the whole preview. */
  get scan() { if (this.previewFails) throw new Error('the scan is away'); return { classify: async () => 'clean' as const }; }
  send = async (txHex: string) => { if (this.node !== null) throw new Error(this.node); this.sent.push(txHex); return txidOf(txHex); };
}

interface Shown { state: string; failureCode: string | null; userMessage: string | null; previewUpToDate: boolean; canRetryAsIs: boolean; feeRate: number | null }
interface Form {
  setWallet(w: ReturnType<typeof walletOf>): Promise<void> | void;
  refreshUtxos(): Promise<void>;
  setFeeRate(rate: number): void;
  getSnapshot(): Shown;
  reset(): void;
  setAssetConsents?(consents: Array<{ token: string }>): void;
}
interface Flow { name: string; refusedAs: string; start(world: World): { o: Form; fill(): void; act(outside: boolean): Promise<unknown>; changes: Record<string, () => void> } }

const prompt = (world: World) => async (unsigned: { base64: string }) => { world.asked++; if (world.declines) throw new Error('User rejected the request.'); const tx = signed(base64.decode(unsigned.base64)); tx.finalize(); return base64.encode(tx.toPSBT()); };
const FLOWS: Flow[] = [
  { name: 'mint', refusedAs: 'fee-below-relay-minimum', start(world) {
    const o = new Cat21MintOrchestrator({ openSends: openSendsWithoutNode(), getUtxos: world.getUtxos, get scan() { return world.scan; }, network: Network.Mainnet, txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: unreadCatUtxoPort, broadcast: world.send });
    return { o: o as unknown as Form, fill: () => {}, act: (outside) => o.mint(outside ? prompt(world) : undefined),
      changes: { coin: () => o.setSelectedUtxo(coin), confirmation: () => o.setAssetConsents([{ token: 'ticked' }]) } };
  } },
  { name: 'transfer', refusedAs: 'fee-below-relay-minimum', start(world) {
    const o = new Cat21TransferOrchestrator({ openSends: openSendsWithoutNode(), getUtxos: world.getUtxos, get scan() { return world.scan; }, network: Network.Mainnet, txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: oneCatUtxoPort, broadcast: world.send });
    return { o: o as unknown as Form, fill: () => { o.setCatUtxo({ ...CAT, catNumber: 42, catId: ONE_CAT_ID }); o.setRecipientAddress(other); }, act: (outside) => o.transfer(outside ? prompt(world) : undefined),
      changes: {
        cat: () => o.setCatUtxo({ ...CAT, txid: 'e'.repeat(64), catNumber: 42, catId: ONE_CAT_ID }), recipient: () => o.setRecipientAddress(walletOf(KnownOrdinalWalletType.xpub).ordinalsAddress),
        coin: () => o.setSelectedFundingUtxo(coin), postage: () => o.setTargetPostageSats(1_000), confirmation: () => o.setAssetConsents([{ token: 'ticked' }]),
      } };
  } },
  ...(['single', 'batch'] as const).map((kind): Flow => ({ name: `inscribe ${kind}`, refusedAs: 'package-rejected', start(world) {
    const transport = recordingInscribeTransport();
    const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), getUtxos: world.getUtxos, get scan() { return world.scan; }, network: Network.Mainnet, catUtxoContent: unreadCatUtxoPort,
      transport: { ...transport,
        testPackage: async (hexes) => (await transport.testPackage(hexes)).map((check) => (world.node !== null && world.node in PAIR_REASONS ? { ...check, allowed: false, 'reject-reason': PAIR_REASONS[world.node] } : check)),
        submitPackage: async (hexes) => { if (world.node !== null) throw new Error(world.node); world.sent.push(...hexes); return transport.submitPackage(hexes); },
        sendTransaction: async (txHex) => { await world.send(txHex); return transport.sendTransaction(txHex); } } });
    const file = { source: { kind: 'file' as const, body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } };
    return { o: o as unknown as Form, fill: () => { if (kind === 'single') o.setContent(file); else o.setBatch({ mode: 'separate-outputs', inscriptions: [file, file] }); },
      // With the box ticked for an earlier try of the same content that may have been sent.
      act: (outside) => o.mint(outside ? prompt(world) : undefined, { repeats: o.getSnapshot().openInscribes }),
      changes: { content: () => o.setContent({ ...file, postageSats: 1_000 }), batch: () => o.setBatch({ mode: 'separate-outputs', inscriptions: [file] }), coin: () => o.setSelectedUtxo(coin), confirmation: () => o.setAssetConsents([{ token: 'ticked' }]) } };
  } })),
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const shown = (o: Form) => { const { state, failureCode, previewUpToDate, canRetryAsIs } = o.getSnapshot(); return { state, failureCode, button: awaitsClick({ state, failureCode, canRetryAsIs }), previewUpToDate }; };
const READY = { state: 'ready', failureCode: null, button: true, previewUpToDate: true };

async function filled(flow: Flow, world: World, outside = false) {
  const page = globalThis as { window?: unknown };
  page.window = { Cat21Provider: { isCat21: true, request: async (_method: string, params: { hex: string }) => { world.asked++; return { jsonrpc: '2.0', id: '1', result: { hex: hex.encode(signed(hex.decode(params.hex)).toPSBT()) } }; } } };
  const { o, fill, act, changes } = flow.start(world);
  await o.setWallet(walletOf(outside ? KnownOrdinalWalletType.xpub : KnownOrdinalWalletType.cat21wallet));
  fill();
  o.setFeeRate(1);
  await settle();
  expect(shown(o)).toEqual(READY);
  return { o, fill, changes, act: () => act(outside).then(() => 'done', (err: unknown) => err) };
}
afterEach(() => { delete (globalThis as { window?: unknown }).window; });

describe.each(FLOWS)('$name: a failure on screen', (flow) => {
  it('refused for its fee: the button is back with a higher fee, and the next click sends', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world);
    world.node = REFUSED;
    await act();
    await settle();
    const refused = { state: 'error', failureCode: flow.refusedAs, button: false, previewUpToDate: true };
    expect(shown(o)).toEqual(refused);
    // Nothing of what comes in by itself answers the refusal.
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(refused);
    world.coinsFail = true;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: flow.refusedAs });
    world.coinsFail = false;
    world.previewFails = true;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(refused);
    world.previewFails = false;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(refused);
    o.setFeeRate(20);
    await settle();
    expect(shown(o)).toEqual(READY);
    world.node = null;
    expect(await act()).toBe('done');
    expect([world.sent.length, world.asked]).toEqual([flow.name.startsWith('inscribe') ? 2 : 1, 2]);
  });

  it.each([['in the browser', false], ['outside it', true]])('unclear, with a wallet %s: neither a new fee nor new coins bring the button back', async (_where, outside) => {
    const world = new World();
    const { o, act } = await filled(flow, world, outside);
    world.node = LOST;
    await act();
    await settle();
    const before = shown(o);
    expect(before).toMatchObject({ state: 'error', button: false });
    o.setFeeRate(20);
    await settle();
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(before);
  });

  it('refused, but handed to a wallet outside the browser before: it may be out, so the button stays off', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world, true);
    world.node = REFUSED;
    await act();
    o.setFeeRate(20);
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', button: false });
  });

  it('refused because too many transactions wait: the button stays, what comes in by itself changes nothing, and the same form is sent', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world);
    world.node = TOO_LONG;
    await act();
    await settle();
    const waits = { state: 'error', failureCode: flow.name.startsWith('inscribe') ? 'package-rejected' : 'unconfirmed-chain-too-long', button: true, previewUpToDate: true };
    expect(shown(o)).toEqual(waits);
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(waits);
    world.node = null;
    expect(await act()).toBe('done');
    expect([world.sent.length, world.asked]).toEqual([flow.name.startsWith('inscribe') ? 2 : 1, 2]);
  });

  it('the same refusal after a wallet outside the browser was asked: it may be out, so the button is off', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world, true);
    world.node = TOO_LONG;
    await act();
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', button: false });
  });

  it('refused because too many wait, then for its fee: the button of the first refusal does not stay', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world);
    world.node = TOO_LONG;
    await act();
    world.node = REFUSED;
    await act();
    await settle();
    expect(shown(o)).toEqual({ state: 'error', failureCode: flow.refusedAs, button: false, previewUpToDate: true });
  });

  it('refused: every input of the form answers it, a withdrawn confirmation does not', async () => {
    for (const what of Object.keys(flow.start(new World()).changes)) {
      const world = new World();
      const { o, act, changes } = await filled(flow, world);
      world.node = REFUSED;
      await act();
      o.setAssetConsents!([]);
      await settle();
      expect([what, shown(o).failureCode]).toEqual([what, flow.refusedAs]);
      changes[what]();
      await settle();
      expect([what, shown(o)]).toEqual([what, READY]);
    }
  });

  it('refused, then another wallet: it starts without the refusal and with the button', async () => {
    const world = new World();
    const { o, act, fill } = await filled(flow, world);
    world.node = REFUSED;
    await act();
    await o.setWallet({ ...walletOf(KnownOrdinalWalletType.cat21wallet), ordinalsAddress: other });
    expect(shown(o)).toMatchObject({ state: 'ready', failureCode: null });
    fill();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('unclear, then an empty form: it starts anew', async () => {
    const world = new World();
    const { o, act, fill } = await filled(flow, world);
    world.node = LOST;
    await act();
    o.reset();
    fill();
    o.setFeeRate(5);
    await settle();
    expect(shown(o)).toEqual(READY);
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('declined, then sent: what is typed afterwards leaves the success on screen', async () => {
    const world = new World();
    const { o, act, changes } = await filled(flow, world);
    const provider = (globalThis as unknown as { window: { Cat21Provider: { request: unknown } } }).window.Cat21Provider;
    const signs = provider.request;
    provider.request = async () => { throw { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected the request.' } }; };
    await act();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'wallet-declined', button: true });
    provider.request = signs;
    expect(await act()).toBe('done');
    // The cat that was sent has no preview any more; the next one has.
    changes.cat?.();
    o.setFeeRate(20);
    await settle();
    expect(o.getSnapshot().state).toBe('success');
    world.coins = [{ ...coin, txid: 'd'.repeat(64) }];
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('declined, then sent: new coins read afterwards do not bring the failure back', async () => {
    const world = new World();
    const { o, act, changes } = await filled(flow, world);
    const provider = (globalThis as unknown as { window: { Cat21Provider: { request: unknown } } }).window.Cat21Provider;
    const signs = provider.request;
    provider.request = async () => { throw { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected the request.' } }; };
    await act();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'wallet-declined', button: true });
    provider.request = signs;
    expect(await act()).toBe('done');
    // The cat that was sent has no preview any more; the next one has.
    changes.cat?.();
    world.coins = [{ ...coin, txid: 'd'.repeat(64) }];
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('declined outside the browser: the next click sends, and nothing of the first stays', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world, true);
    world.declines = true;
    expect(String(await act())).toContain('User rejected the request');
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'wallet-declined', button: true });
    o.setFeeRate(20);
    await settle();
    expect(shown(o)).toMatchObject({ failureCode: 'wallet-declined', button: true, previewUpToDate: true });
    world.declines = false;
    expect(await act()).toBe('done');
    expect(shown(o)).toMatchObject({ state: 'success', failureCode: null, button: false });
    expect(o.getSnapshot().userMessage).toBeNull();
    expect(world.sent).toHaveLength(flow.name.startsWith('inscribe') ? 2 : 1);
  });

  it('coins that could not be read: reading them brings the button back without a sentence', async () => {
    const world = new World();
    const { o } = await filled(flow, world);
    world.coinsFail = true;
    await o.refreshUtxos();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'coins-unavailable', button: false });
    world.coinsFail = false;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('a preview that could not be made: the next one that works brings the button back, without anything typed', async () => {
    const world = new World();
    const { o } = await filled(flow, world);
    world.previewFails = true;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual({ state: 'error', failureCode: 'preview-failed', button: false, previewUpToDate: true });
    world.previewFails = false;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('refused, a higher fee whose preview fails: that is told instead, and the next preview brings the button back', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world);
    world.node = REFUSED;
    await act();
    world.previewFails = true;
    o.setFeeRate(20);
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'preview-failed' });
    world.previewFails = false;
    await o.refreshUtxos();
    await settle();
    expect(shown(o)).toEqual(READY);
  });

  it('an attempt that can be repeated as it is, then another fee whose preview fails: the button is off', async () => {
    const world = new World();
    const { o, act } = await filled(flow, world);
    world.node = TOO_LONG;
    await act();
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', button: true });
    world.previewFails = true;
    o.setFeeRate(20);
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode: 'preview-failed', button: false });
  });

  it('another form took the coin: said so, and once the coins are read again the next click takes another one', async () => {
    const world = new World();
    const [first, second] = [await filled(flow, world), await filled(flow, world)];
    expect(await first.act()).toBe('done');
    await second.act();
    await settle();
    expect(shown(second.o)).toMatchObject({ state: 'error', button: false });
    world.coins = [{ ...coin, txid: 'd'.repeat(64) }];
    await second.o.refreshUtxos();
    await settle();
    // The other form moved the cat itself, and no other coin brings it back.
    expect(shown(second.o)).toEqual(flow.name === 'transfer' ? { state: 'error', failureCode: 'outpoint-spent', button: false, previewUpToDate: true } : READY);
  });
});

describe('an inscribe that stopped before anything was sent', () => {
  type Broken = { check: boolean; storage: boolean; submit: boolean };
  /** One orchestrator with a wallet in the browser or outside it, and what can fail on the way. */
  async function started(outside: boolean) {
    const world = new World();
    const broken: Broken = { check: false, storage: false, submit: false };
    const transport = recordingInscribeTransport();
    const { storage } = transport.history;
    const flow: Flow = { name: 'inscribe', refusedAs: '', start: () => {
      const o = new InscribeMintOrchestrator({ openSends: openSendsWithoutNode(), getUtxos: world.getUtxos, scan: world.scan, network: Network.Mainnet, catUtxoContent: unreadCatUtxoPort,
        transport: { ...transport,
          history: { ...transport.history, storage: { ...storage, save: async (value) => { if (broken.storage) throw new Error('QuotaExceededError'); return storage.save(value); } } },
          testPackage: async (hexes) => { if (broken.check) throw new Error(LOST); return transport.testPackage(hexes); },
          submitPackage: async (hexes) => {
            if (!broken.submit) { world.sent.push(...hexes); return transport.submitPackage(hexes); }
            return [{ endpoint: 'node', kind: 'result', result: { package_msg: 'transaction failed', 'tx-results': Object.fromEntries(hexes.map((h) => [txidOf(h), { txid: txidOf(h), error: 'min relay fee not met' }])) } }];
          } } });
      return { o: o as unknown as Form, fill: () => o.setContent({ source: { kind: 'file', body: new TextEncoder().encode('hello cat'), contentType: 'text/plain' } }),
        act: (isOutside) => o.mint(isOutside ? prompt(world) : undefined), changes: {} };
    } };
    return { world, broken, ...await filled(flow, world, outside) };
  }

  it.each<[string, keyof Broken]>([['pair-not-saved', 'storage'], ['package-check-unavailable', 'check'], ['package-not-accepted', 'submit']])('%s: the same form is sent with the next click', async (failureCode, what) => {
    const { world, broken, o, act } = await started(false);
    broken[what] = true;
    await act();
    await settle();
    expect([shown(o), world.sent]).toEqual([{ state: 'error', failureCode, button: true, previewUpToDate: true }, []]);
    broken[what] = false;
    expect(await act()).toBe('done');
    expect([o.getSnapshot().state, world.sent.length]).toEqual(['success', 2]);
  });

  it.each<[string, keyof Broken]>([['package-check-unavailable', 'check'], ['package-not-accepted', 'submit']])('%s, with a wallet outside the browser: the first one may be out, so the button is off', async (failureCode, what) => {
    const { broken, o, act } = await started(true);
    broken[what] = true;
    await act();
    await settle();
    expect(shown(o)).toMatchObject({ state: 'error', failureCode, button: false });
  });

  it('export-not-saved: the wallet outside the browser got nothing, so the same form is given out with the next click', async () => {
    const { world, broken, o, act } = await started(true);
    broken.storage = true;
    await act();
    await settle();
    expect([shown(o), world.asked]).toEqual([{ state: 'error', failureCode: 'export-not-saved', button: true, previewUpToDate: true }, 0]);
    broken.storage = false;
    expect(await act()).toBe('done');
    expect([world.asked, world.sent.length]).toEqual([1, 2]);
  });
});

describe('a bid is handed out, never sent', () => {
  it('a wallet that failed: another price brings the button back, the same one does not', async () => {
    const world = new World();
    const o = new Cat21CreateBidOrchestrator({ getUtxos: world.getUtxos, get scan() { return world.scan; }, network: Network.Mainnet, txStatus: async () => 'missing', history: memoryWalletHistory(), catUtxoContent: { inspectCatUtxo: async (outpoint) => { if (world.coinsFail) throw new Error('ord is away'); return oneCatUtxoPort.inspectCatUtxo(outpoint); } } });
    const form = o as unknown as Form;
    await o.setWallet(walletOf(KnownOrdinalWalletType.xpub));
    o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
    o.setTargetCat({ ...CAT, catNumber: 42, scriptPubKey: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(other)) });
    o.setSellerPaymentAddress(walletOf(KnownOrdinalWalletType.xpub).paymentAddress);
    o.setPriceSats(21_000);
    o.setFeeRate(1);
    await settle();
    expect(shown(form)).toEqual(READY);
    await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
    const broke = shown(form);
    expect(broke).toMatchObject({ state: 'error', button: false });
    await o.refreshUtxos();
    o.setPriceSats(21_000);
    await settle();
    expect(shown(form)).toEqual(broke);
    o.setPriceSats(22_000);
    await settle();
    expect(shown(form)).toEqual(READY);

    const names = { catIds: [ONE_CAT_ID], inscriptionIds: [] };
    const target = { ...CAT, catNumber: 42, scriptPubKey: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(other)) };
    const changes: Array<[string, () => void]> = [
      ['the cat', () => o.setTargetCat({ ...target, txid: 'e'.repeat(64) })],
      ['the names', () => o.setExpectedNames({ ...names, catIds: ['f'.repeat(64) as typeof ONE_CAT_ID] })],
      ['the names again', () => o.setExpectedNames(names)],
      ['the address paid', () => o.setSellerPaymentAddress(btc.p2wpkh(secp256k1.getPublicKey(ORDINALS_KEY, true), btc.NETWORK).address!)],
      ['the address that receives', () => o.setBuyerReceiveAddress(other)],
      ['the fee', () => o.setFeeRate(2)],
      ['the coin', () => o.setSelectedFundingUtxo(coin)],
    ];
    for (const [what, change] of changes) {
      if (shown(form).button) await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
      const { failureCode } = o.getSnapshot();
      change();
      await settle();
      expect([what, failureCode !== null, o.getSnapshot().failureCode === failureCode]).toEqual([what, true, false]);
    }

    // An empty form starts anew, and so does another wallet.
    await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
    const fill = () => { o.setExpectedNames(names); o.setTargetCat(target); o.setSellerPaymentAddress(walletOf(KnownOrdinalWalletType.xpub).paymentAddress); o.setPriceSats(21_000); };
    o.reset();
    await o.refreshUtxos();
    expect(shown(form)).toMatchObject({ state: 'ready', failureCode: null });
    fill();
    o.setFeeRate(3);
    await settle();
    expect(shown(form)).toEqual(READY);
    await o.refreshUtxos();
    await settle();
    expect(shown(form)).toEqual(READY);
    await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
    await o.setWallet({ ...walletOf(KnownOrdinalWalletType.xpub), ordinalsAddress: other });
    expect(shown(form)).toMatchObject({ state: 'ready', failureCode: null });
    fill();
    await settle();
    expect(shown(form)).toEqual(READY);

    // Another click tells its own failure, and a bid that is made ends the one before.
    await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
    world.coinsFail = true;
    await expect(o.createBid(async () => 'not asked')).rejects.toThrow('This coin could not be read');
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'preview-failed' });
    world.coinsFail = false;
    await o.refreshUtxos();
    await settle();
    await expect(o.createBid(async () => { throw new Error('the wallet broke'); })).rejects.toThrow('the wallet broke');
    await o.createBid(async (unsigned) => base64.encode(signed(base64.decode(unsigned.base64)).toPSBT()));
    await o.refreshUtxos();
    await settle();
    expect(shown(form)).toEqual(READY);
  });
});

describe('ErrorExit', () => {
  it('coins that were not read: a preview that works without them does not end it', () => {
    const exit = new ErrorExit();
    exit.coinsUnread({});
    expect([exit.previewWorked(), exit.coinsRead()]).toEqual([{}, { state: 'ready', errorMessage: null, userMessage: null, userMessageCounts: [], failureCode: null }]);
  });
});

describe('accepting a bid whose answer got lost', () => {
  const buyerKey = new Uint8Array(32).fill(0x01);
  const seller = walletOf(KnownOrdinalWalletType.cat21wallet);
  function bidOnTheCat(): string {
    const buyer = secp256k1.getPublicKey(buyerKey, true);
    const buyerAddress = btc.p2wpkh(buyer, btc.NETWORK).address!;
    const { psbt } = buildCat21BidPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet, network: Network.Mainnet,
      sellerInput: { ...CAT, scriptPubKey: btc.p2tr(ordinals, undefined, btc.NETWORK).script },
      buyerInputs: [prepareBidBuyerInput({ utxo: { ...coin, txid: 'b'.repeat(64) }, paymentPublicKey: buyer, paymentAddress: buyerAddress, isSimulation: false, network: Network.Mainnet })],
      destinations: { buyerReceiveAddress: other, sellerPaymentAddress: seller.paymentAddress, buyerChangeAddress: buyerAddress },
      priceSats: 21_000, feeSats: 1_000,
    });
    const tx = btc.Transaction.fromPSBT(psbt);
    tx.signIdx(buyerKey, 1);
    return base64.encode(tx.toPSBT());
  }

  function page(world: World) {
    const o = new Cat21AcceptBidOrchestrator({ openSends: openSendsWithoutNode(), txStatus: async () => 'missing', catUtxoContent: oneCatUtxoPort, network: Network.Mainnet, broadcast: async (txHex) => ({ txid: await world.send(txHex), channel: 'mempool' }) });
    const fill = () => {
      o.setExpectedNames({ catIds: [ONE_CAT_ID], inscriptionIds: [] });
      o.setExpectedCatUtxo({ txid: CAT.txid, vout: CAT.vout });
      o.setExpectedSellerPaymentAddress(toPaymentAddress(seller.paymentAddress));
      o.setFloorPriceSats(21_000);
      o.setPastedBid(bidOnTheCat());
    };
    return { o, fill };
  }

  it('the wallet outside the browser is gone before it signed: a bid pasted meanwhile can be accepted once it is back', async () => {
    const world = new World();
    const { o, fill } = page(world);
    const outside = walletOf(KnownOrdinalWalletType.xpub);
    o.setWallet(outside);
    fill();
    await settle();
    await expect(o.acceptBid(async (unsigned) => { o.setWallet(null); return prompt(world)(unsigned); })).rejects.toThrow();
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'wallet-left' });
    fill();
    await settle();
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'wallet-left' });
    o.setWallet(outside);
    await settle();
    expect(o.getSnapshot()).toMatchObject({ state: 'parsed', failureCode: null, userMessage: null });
  });

  it.each([
    ['is sent: the page says so and nothing of the first click stays', null],
    ['ends unclear: that stays until an empty form', LOST],
  ])('declined outside the browser, then a click that %s', async (_title, node) => {
    const world = new World();
    const { o, fill } = page(world);
    o.setWallet(walletOf(KnownOrdinalWalletType.xpub));
    fill();
    await settle();
    world.declines = true;
    await expect(o.acceptBid(prompt(world))).rejects.toThrow('User rejected the request');
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'wallet-declined' });
    expect(awaitsClick(o.getSnapshot())).toBe(true);
    world.declines = false;
    world.node = node;
    const second = await o.acceptBid(prompt(world)).then(() => 'sent', () => 'failed');
    if (node === null) {
      expect(second).toBe('sent');
      expect(world.sent).toHaveLength(1);
      expect(o.getSnapshot()).toMatchObject({ state: 'success', failureCode: null, userMessage: null, successTxId: txidOf(world.sent[0]) });
      expect(awaitsClick(o.getSnapshot())).toBe(false);
      return;
    }
    o.setFloorPriceSats(20_000);
    await settle();
    expect(second).toBe('failed');
    expect(o.getSnapshot()).toMatchObject({ state: 'error', failureCode: 'network-unreachable' });
    expect(awaitsClick(o.getSnapshot())).toBe(false);
    o.reset();
    expect(o.getSnapshot()).toMatchObject({ state: 'idle', failureCode: null, userMessage: null });
  });

  it('declined outside the browser, then another floor: the coin is read again before the next click', async () => {
    const world = new World();
    const { o, fill } = page(world);
    o.setWallet(walletOf(KnownOrdinalWalletType.xpub));
    fill();
    await settle();
    world.declines = true;
    await expect(o.acceptBid(prompt(world))).rejects.toThrow('User rejected the request');
    o.setFloorPriceSats(20_000);
    await settle();
    expect(o.getSnapshot()).toMatchObject({ state: 'parsed', failureCode: null, catUtxoContent: { assets: [{ kind: 'cat', catId: ONE_CAT_ID }], spent: false } });
  });

  it('neither another floor nor the same bid pasted anew brings the button back; an empty form does', async () => {
    const world = new World();
    (globalThis as { window?: unknown }).window = { Cat21Provider: { isCat21: true, request: async (_method: string, params: { hex: string }) => { world.asked++; return { jsonrpc: '2.0', id: '1', result: { hex: hex.encode(signed(hex.decode(params.hex)).toPSBT()) } }; } } };
    const { o, fill } = page(world);
    o.setWallet(seller);
    fill();
    await settle();
    expect(awaitsClick(o.getSnapshot())).toBe(true);
    world.node = LOST;
    await expect(o.acceptBid()).rejects.toThrow();
    const told = () => { const { state, failureCode, userMessage } = o.getSnapshot(); return { state, failureCode, userMessage }; };
    const lost = told();
    expect(lost).toMatchObject({ state: 'error', failureCode: 'network-unreachable' });
    o.setFloorPriceSats(20_000);
    await settle();
    expect(told()).toEqual(lost);
    o.setPastedBid(null);
    expect(told()).toEqual(lost);
    o.setPastedBid(bidOnTheCat());
    await settle();
    expect(told()).toEqual(lost);
    await expect(o.acceptBid()).rejects.toThrow('No validated bid to accept');
    expect(world.asked).toBe(1);
    o.reset();
    expect(told()).toEqual({ state: 'idle', failureCode: null, userMessage: null });
  });
});
