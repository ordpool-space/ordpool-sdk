/**
 * @test-kind unit
 * Real:   the mint, the transfer and the inscribe orchestrator (one file and a batch), PreviewReads
 * Faked:  both indexes: no answer about any coin that pays, except for the transfer; the wallet's coins
 * Proves: a ticked checkbox opens the button from the answers of the preview it confirms, without a request to an
 *         index; any other input asks again; the click reads the coin again and refuses when its contents changed;
 *         after a click the next checkbox asks again, shows what the coin carries now, and confirming that gets
 *         through to the wallet; the refusal itself shows that list already, without sending anybody to the wallet's
 *         activity, as long as the wallet was not asked; a silent index leaves the coin unanswered and never brings back the old list;
 *         a coin the shown preview has no answer about stays unanswered; why the checkbox is empty again stays on screen
 *         until the new list is confirmed or the form changes; a refusal for a form that has changed or lost its
 *         wallet meanwhile leaves the form on the page as it is
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { throwError } from 'rxjs';

import { Cat21MintOrchestrator } from '../cat21-mint/cat21-mint-orchestrator.js';
import { Cat21TransferOrchestrator } from '../cat21-transfer/cat21-transfer-orchestrator.js';
import { InscribeMintOrchestrator } from '../inscribe/inscribe-mint-orchestrator.js';
import { Network } from '../network.js';
import { memoryWalletHistory, recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { cat21walletSigner } from '../wallet/signers/index.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import type { AssetConsent, AssetConsentRequest } from './asset-consent.js';
import { oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import { type CatUtxoContent, normalizeInscriptionId, parseCatId } from './cat-utxo-content.js';
import { PreviewReads } from './preview-reads.js';
import { NoAnswerError } from './request-limit.js';

const PUB = hex.decode('0278875d226dd610b06c41d698c9fe0ea4915c797ddc31a3310299d9acd07ff37b');
const paymentAddress = btc.p2wpkh(PUB, btc.NETWORK).address!;
const ordinalsAddress = btc.p2tr(PUB.slice(1), undefined, btc.NETWORK).address!;
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, btc.NETWORK).address!;
const COINS = Array.from({ length: 12 }, (_, vout) => ({ txid: 'e'.repeat(64), vout, value: 60_000 + vout, status: { confirmed: true } }));
const PICKED = COINS[11];
const CAT = { catNumber: 42, catId: 'a'.repeat(64), txid: 'a'.repeat(64), vout: 0, value: 546 };
const CAT_COIN = `${CAT.txid}:${CAT.vout}`;
/** A coin the inscription goes onto, beside the coin that pays. */
const SOURCE = { txid: '5'.repeat(64), vout: 0, value: 10_000, offset: 0, address: ordinalsAddress, tapInternalKey: PUB.slice(1), scriptPubKey: btc.p2tr(PUB.slice(1), undefined, btc.NETWORK).script };
const LANDED = `${'c'.repeat(64)}i0`;
const OTHER_PUB = hex.decode('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
const wallet = { type: KnownOrdinalWalletType.cat21wallet, ordinalsAddress, ordinalsPublicKey: hex.encode(PUB.slice(1)), paymentAddress, paymentPublicKey: hex.encode(PUB) };

const otherAccount = { ...wallet, ordinalsAddress: FOREIGN, ordinalsPublicKey: hex.encode(OTHER_PUB.slice(1)), paymentAddress: btc.p2wpkh(OTHER_PUB, btc.NETWORK).address!, paymentPublicKey: hex.encode(OTHER_PUB) }; // why: btc-signer types the address as optional, and p2wpkh always has one
/** Above the list after a click that was refused because the contents had changed. */
const STALE = 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.';

/** The indexes: silent about the coins that pay; the sent coin holds a second cat. `landed` puts an inscription where it would leave the wallet: beside the cat, and on the last sat of a paying coin, which goes to the miner. */
class Indexes {
  requests = 0;
  landed: string | null = null;
  isSpent = false;
  isSilent = false;
  /** The scan calls the paying coins clean: a transfer asks about the cat's coin, and only once a coin pays. */
  isPayingClean = false;
  /** What single coins carry, instead of what holds for all: an inscription on the last sat, or nothing. */
  readonly carried = new Map<string, string | null>();
  /** Answers about contents wait for this; what is asked after it is taken away does not. */
  gate: Promise<void> | null = null;
  waiting = 0;
  readonly scan = { classify: async (outpoint: string): Promise<'clean'> => { this.requests++; if (this.isPayingClean) return 'clean'; throw new NoAnswerError(outpoint); } };
  readonly catUtxoContent = {
    inspectCatUtxo: async (outpoint: string): Promise<CatUtxoContent> => {
      this.requests++;
      if (this.gate) {
        this.waiting++;
        await this.gate;
      }
      const own = this.carried.get(outpoint);
      if (own !== undefined) {
        return { ...await oneCatUtxoPort.inspectCatUtxo(outpoint), assets: own === null ? [] : [{ kind: 'inscription', inscriptionId: normalizeInscriptionId(own), number: null, satpoint: `${outpoint}:${PICKED.value - 1}`, sat: null }] };
      }
      if (this.isSilent || (outpoint !== CAT_COIN && !this.landed && !this.isSpent)) throw new NoAnswerError(outpoint);
      return { ...await oneCatUtxoPort.inspectCatUtxo(outpoint), spent: this.isSpent, assets: [
        ...(outpoint === CAT_COIN ? [
          { kind: 'cat' as const, catId: parseCatId('b'.repeat(64)), number: null, satpoint: `${outpoint}:0`, sat: null },
          { kind: 'cat' as const, catId: parseCatId(CAT.catId), number: null, satpoint: `${outpoint}:100`, sat: null },
        ] : []),
        ...(this.landed ? [{ kind: 'inscription' as const, inscriptionId: normalizeInscriptionId(this.landed), number: null, satpoint: `${outpoint}:${outpoint === CAT_COIN ? 0 : PICKED.value - 1}`, sat: null }] : []),
      ] };
    },
  };
}

/** A page whose warning stands, with a coin picked by hand after it. */
interface Page {
  requests(): AssetConsentRequest[];
  isGiven(): boolean;
  isCurrent(): boolean;
  /** What stands above the checkbox, or else the failure of the form. */
  told(): string | null;
  aboveCheckbox(): string | null;
  state(): string;
  isReady(): boolean;
  tick(consents: AssetConsent[]): void;
  raiseFee(): void;
  connect(to: typeof wallet | null): void;
  click(): Promise<unknown>;
}
type Snap = { state: string; userMessage: string | null; actionInputRefusal?: { userMessage: string } | null; consentStale?: { userMessage: string } | null; previewUpToDate: boolean; assetConsentGiven: boolean; resolvedFundingUtxo: unknown };
const aboveCheckbox = (s: Snap) => s.consentStale?.userMessage ?? s.actionInputRefusal?.userMessage ?? null;
const common = (o: { getSnapshot(): Snap; setAssetConsents(c: AssetConsent[]): void; setFeeRate(r: number): void; setWallet(w: typeof wallet | null): Promise<void> }) => ({
  isGiven: () => o.getSnapshot().assetConsentGiven,
  isCurrent: () => o.getSnapshot().previewUpToDate,
  state: () => o.getSnapshot().state,
  told: () => aboveCheckbox(o.getSnapshot()) ?? o.getSnapshot().userMessage,
  aboveCheckbox: () => aboveCheckbox(o.getSnapshot()),
  isReady: () => o.getSnapshot().previewUpToDate && o.getSnapshot().resolvedFundingUtxo !== null,
  tick: (c: AssetConsent[]) => o.setAssetConsents(c),
  raiseFee: () => o.setFeeRate(4),
  connect: (to: typeof wallet | null) => void o.setWallet(to),
});
const shared = (indexes: Indexes) => ({ scan: indexes.scan, catUtxoContent: indexes.catUtxoContent, openSends: openSendsWithoutNode(), getUtxos: async () => COINS, network: Network.Mainnet });
const sends = { history: memoryWalletHistory(), broadcast: async () => 'e'.repeat(64), txStatus: async () => 'missing' as const };

async function inscribePage(indexes: Indexes, batch: boolean, onSource = false, destination: string = ordinalsAddress): Promise<Page> {
  const o = new InscribeMintOrchestrator({ ...shared(indexes), fundingTopology: 'derive', transport: recordingInscribeTransport() });
  await o.setWallet(wallet);
  const source = { kind: 'file' as const, body: new Uint8Array([1]), contentType: 'text/plain' };
  if (batch) o.setBatch(onSource ? { mode: 'satpoints', inscriptions: [{ source, satpoint: SOURCE, destination }] } : { mode: 'shared-output', inscriptions: [{ source }, { source }] });
  else o.setContent({ source, ...(onSource ? { satTarget: { kind: 'in-utxo', utxo: SOURCE, offset: 0 } } : {}) });
  o.setFeeRate(3);
  await until(() => o.getSnapshot().previewUpToDate);
  o.setSelectedUtxo(PICKED);
  return { ...common(o), requests: () => o.getSnapshot().assetConsentRequests, click: () => o.mint() };
}
const PAGES: Array<[string, (indexes: Indexes) => Promise<Page>]> = [
  ['mint', async (indexes) => {
    const o = new Cat21MintOrchestrator({ ...shared(indexes), ...sends, fundingTopology: 'derive' });
    await o.setWallet(wallet);
    o.setFeeRate(3);
    await until(() => o.getSnapshot().previewUpToDate);
    o.setSelectedUtxo(PICKED);
    return { ...common(o), requests: () => o.getSnapshot().assetConsentRequests, click: () => o.mint() };
  }],
  ['inscribe', (indexes) => inscribePage(indexes, false)],
  ['a batch', (indexes) => inscribePage(indexes, true)],
  ['inscribe onto a chosen coin', (indexes) => inscribePage(indexes, false, true)],
  ['a batch onto chosen coins', (indexes) => inscribePage(indexes, true, true)],
  ['transfer', async (indexes) => {
    indexes.isPayingClean = true;
    const o = new Cat21TransferOrchestrator({ ...shared(indexes), ...sends });
    await o.setWallet(wallet);
    o.setCatUtxo(CAT);
    o.setRecipientAddress(FOREIGN);
    o.setFeeRate(3);
    await until(() => o.getSnapshot().previewUpToDate);
    o.setSelectedFundingUtxo(PICKED);
    return { ...common(o), requests: () => [o.getSnapshot().assetConsentRequest].filter((r) => r !== null), click: () => o.transfer() };
  }],
];

async function until(isDone: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !isDone(); i++) await new Promise((resolve) => { setImmediate(resolve); });
  expect(isDone()).toBe(true);
}

describe.each(PAGES)('%s: a checkbox', (_name, open) => {
  afterEach(() => { jest.restoreAllMocks(); });
  async function asked(landed: string | null = null) {
    const indexes = new Indexes();
    indexes.landed = landed;
    const page = await open(indexes);
    await until(() => page.isCurrent() && page.requests().length > 0);
    return { indexes, page, consents: page.requests().map(({ token }) => ({ token })), before: indexes.requests };
  }

  it('opens the button without a request, also when it is ticked, cleared and ticked again', async () => {
    const { indexes, page, consents, before } = await asked();
    expect(page.isGiven()).toBe(false);
    page.tick(consents);
    page.tick([]);
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    page.tick([]);
    await until(() => page.isCurrent() && page.requests().length > 0 && !page.isGiven());
    expect(indexes.requests).toBe(before);
  });

  it('another fee rate asks the indexes again', async () => {
    const { indexes, page, consents, before } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    page.raiseFee();
    await until(() => page.isReady());
    expect(indexes.requests).toBeGreaterThan(before);
  });

  it('the click reads the coin again and refuses what was not confirmed', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
  });

  it('after that refusal, clearing the checkbox shows what the coin carries now, and confirming that gets through to the wallet', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    page.tick([]);
    await until(() => page.isCurrent() && page.requests().length > 0);
    const now = page.requests().map(({ token }) => ({ token }));
    expect(page.requests().flatMap(({ items }) => items.map(({ id }) => id))).toContain(LANDED);
    expect(now).not.toEqual(consents);
    page.tick(now);
    await until(() => page.isReady() && page.isGiven());
    await expect(page.click()).rejects.toThrow('window is not defined');
  });

  it('the refusal itself shows what the coin carries now, and confirming that right away gets through to the wallet', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    expect(page.requests().flatMap(({ items }) => items.map(({ id }) => id))).toContain(LANDED);
    expect(page.isGiven()).toBe(false);
    expect(page.told()).toBe(STALE);
    page.tick(page.requests().map(({ token }) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    // The wallet is reached now, and what it did is not known: the person is told to look there.
    await expect(page.click()).rejects.toThrow('window is not defined');
    expect([page.state(), page.told()]).toEqual(['error', 'Something went wrong. Check your wallet activity before you try again.']);
  });

  it('after that refusal, a page that clears the checkbox still says why, until the new list is confirmed or the form changes', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    for (const _ of [1, 2]) {
      page.tick([]);
      await until(() => page.isCurrent() && page.requests().length > 0);
      expect([page.aboveCheckbox(), page.isGiven()]).toEqual([STALE, false]);
    }
    page.tick(page.requests().map(({ token }) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    expect(page.told()).not.toBe(STALE);
    // Cleared by the person now: nothing has changed since.
    page.tick([]);
    await until(() => page.isCurrent() && !page.isGiven());
    expect(page.told()).not.toBe(STALE);
  });

  it('after that refusal, another fee rate asks about the new list as such', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    page.tick([]);
    await until(() => page.isCurrent() && page.requests().length > 0);
    page.raiseFee();
    await until(() => page.isCurrent() && page.requests().length > 0);
    expect(page.told()).not.toBe(STALE);
    expect(page.isGiven()).toBe(false);
  });

  /** A click that is refused for new contents, with `change` made while the coin is read for it. */
  async function refusedAfter(change: (page: Page) => void) {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    let open = (): void => undefined;
    indexes.gate = new Promise((resolve) => { open = resolve; });
    // An inscribe looks at the confirmations after the read, and they end with their wallet: then nothing is confirmed, instead of something else.
    const click = expect(page.click()).rejects.toMatchObject({ code: expect.stringMatching(/^(asset-consent-stale|funding-assets-leave|action-input-unchecked)$/) });
    await until(() => indexes.waiting > 0);
    indexes.gate = null;
    change(page);
    // Without a wallet a transfer has nothing to preview.
    await until(() => page.isCurrent() || page.requests().length === 0);
    const shown = page.requests();
    open();
    await click;
    expect(page.requests()).toEqual(shown);
    return page;
  }

  it('the wallet is gone when that refusal comes: the form stays without one, and without its list', async () => {
    const page = await refusedAfter((p) => p.connect(null));
    expect([page.state(), page.requests(), page.told()]).toEqual(['idle', [], null]);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); });
    expect([page.state(), page.requests(), page.told()]).toEqual(['idle', [], null]);
  });

  it('another account is connected when that refusal comes: the form is that account\'s, with no word of the refusal', async () => {
    const page = await refusedAfter((p) => p.connect(otherAccount));
    expect([page.state(), page.told()]).toEqual(['loading-utxos', null]);
    await until(() => page.state() === 'ready' && page.isCurrent());
    expect(page.told()).not.toBe(STALE);
  });

  it('the fee rate has changed when that refusal comes: the form goes on with that rate and what the coin carries now', async () => {
    const page = await refusedAfter((p) => p.raiseFee());
    await until(() => page.state() !== 'loading-utxos' && page.isCurrent());
    expect(page.requests().flatMap(({ items }) => items.map(({ id }) => id))).toContain(LANDED);
    expect([page.isGiven(), page.told()]).toEqual([false, STALE]);
    page.tick(page.requests().map(({ token }) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    expect(page.state()).toBe('ready');
  });

  it('an error of the same kind after the wallet was asked is no refused coin: the failure stays on screen', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = LANDED;
    const refusal = await page.click().catch((err: unknown) => err);
    page.tick(page.requests().map(({ token }) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    const confirmed = page.requests();
    const fails = () => throwError(() => refusal);
    const asks = (['signSingleFundingInput', 'signTransfer', 'signChildRevealParentInputs'] as const).map((method) => jest.spyOn(cat21walletSigner, method).mockImplementation(fails));
    await expect(page.click()).rejects.toBe(refusal);
    expect(asks.reduce((calls, ask) => calls + ask.mock.calls.length, 0)).toBe(1);
    expect(page.state()).toBe('error');
    expect(page.requests()).toEqual(confirmed);
    expect(page.isGiven()).toBe(true);
  });

  it('after that refusal and with an index gone silent, the refused contents do not come back', async () => {
    const { indexes, page, consents } = await asked(LANDED);
    // Every coin that names something here is left unanswered afterwards.
    const unread = page.requests().map(({ outpoint }) => outpoint);
    const named = () => page.requests().flatMap(({ items }) => items.map(({ id }) => id));
    expect(named()).toContain(LANDED);
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.landed = `${'d'.repeat(64)}i0`;
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    indexes.isSilent = true;
    page.tick([]);
    await until(() => page.isCurrent());
    expect(named()).not.toContain(LANDED);
    expect(page.requests().map(({ outpoint, unchecked }) => [outpoint, unchecked?.unanswered])).toEqual(unread.map((outpoint) => [outpoint, true]));
    expect(page.isGiven()).toBe(false);
  });

  it('a coin found spent at the click: the next checkbox asks the indexes again', async () => {
    const { indexes, page, consents } = await asked();
    page.tick(consents);
    await until(() => page.isReady() && page.isGiven());
    indexes.isSpent = true;
    await expect(page.click()).rejects.toMatchObject({ code: 'outpoint-spent' });
    const before = indexes.requests;
    page.tick([]);
    await until(() => page.isCurrent());
    expect(indexes.requests).toBeGreaterThan(before);
  });
});

describe('PreviewReads', () => {
  const outpoint = (vout: number) => `${'e'.repeat(64)}:${vout}`;

  it('repeats nothing before the preview is on the page, and nothing of an older one', async () => {
    const reads = new PreviewReads();
    expect(reads.repeating()).toBeNull();
    reads.asking(new Indexes());
    reads.isShown();
    expect(reads.repeating()).not.toBeNull();
    reads.asking(new Indexes());
    expect(reads.repeating()).toBeNull();
  });

  it('a preview that ends after a click does not bring its answers back, the next one that asks does', () => {
    const reads = new PreviewReads();
    reads.asking(new Indexes());
    reads.clicked();
    reads.isShown();
    expect(reads.repeating()).toBeNull();
    reads.asking(new Indexes());
    reads.isShown();
    expect(reads.repeating()).not.toBeNull();
  });

  it('answers and failures come back as they were; a coin without an answer yet, or never asked about, is unanswered', async () => {
    const reads = new PreviewReads();
    const refused = new Error('refused');
    const asking = reads.asking({
      scan: { classify: async (o) => {
        if (o === outpoint(1)) throw refused;
        return o === outpoint(2) ? new Promise(() => undefined) : 'clean';
      } },
      catUtxoContent: oneCatUtxoPort,
    });
    void asking.scan.classify(outpoint(2));
    await Promise.allSettled([asking.scan.classify(outpoint(0)), asking.scan.classify(outpoint(1)), asking.catUtxoContent.inspectCatUtxo(outpoint(0))]);
    reads.isShown();
    const repeated = reads.repeating()!; // why: `isShown` was called on the line above
    await expect(repeated.scan.classify(outpoint(0))).resolves.toBe('clean');
    await expect(repeated.scan.classify(outpoint(1))).rejects.toBe(refused);
    await expect(repeated.scan.classify(outpoint(2))).rejects.toBeInstanceOf(NoAnswerError);
    await expect(repeated.scan.classify(outpoint(3))).rejects.toBeInstanceOf(NoAnswerError);
    await expect(repeated.catUtxoContent.inspectCatUtxo(outpoint(0))).resolves.toEqual(await oneCatUtxoPort.inspectCatUtxo(outpoint(0)));
    await expect(repeated.catUtxoContent.inspectCatUtxo(outpoint(1))).rejects.toBeInstanceOf(NoAnswerError);
  });
});

/** Forms that ask about two coins: the one that pays and the one the inscription goes onto. */
const TWO_COIN_PAGES: typeof PAGES = [
  ['inscribe onto a chosen coin', (indexes) => inscribePage(indexes, false, true)],
  ['a batch onto a chosen coin, for somebody else', (indexes) => inscribePage(indexes, true, true, FOREIGN)],
];

describe.each(TWO_COIN_PAGES)('%s: two coins to confirm', (_name, open) => {
  afterEach(() => { jest.restoreAllMocks(); });
  it('a page that clears its checkboxes after a refusal has confirmed nothing, also when only the coin that did not change is still asked about', async () => {
    const indexes = new Indexes();
    const page = await open(indexes);
    await until(() => page.isCurrent() && page.requests().length === 2);
    const both = page.requests().map(({ token }) => token);
    page.tick(both.map((token) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    indexes.carried.set(`${PICKED.txid}:${PICKED.vout}`, LANDED);
    await expect(page.click()).rejects.toMatchObject({ code: 'asset-consent-stale' });
    expect(page.requests().filter(({ token }) => both.includes(token))).toHaveLength(1);
    expect(page.requests()).toHaveLength(2);
    indexes.carried.set(`${PICKED.txid}:${PICKED.vout}`, null);
    page.tick([]);
    await until(() => page.isCurrent() && page.requests().length === 1);
    expect(both).toContain(page.requests()[0]!.token); // why: the wait above ends with exactly one request
    expect([page.isGiven(), page.isReady(), page.aboveCheckbox()]).toEqual([false, false, STALE]);
    await expect(page.click()).rejects.not.toThrow('window is not defined');
    page.tick(page.requests().map(({ token }) => ({ token })));
    await until(() => page.isReady() && page.isGiven());
    await expect(page.click()).rejects.toThrow('window is not defined');
  });
});
