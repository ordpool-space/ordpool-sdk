/**
 * @test-kind e2e
 * Real:   Chromium as an Android phone and as an iPhone, the SDK's wallet picker, link, connector and signer, sats-connect,
 *         the signatures
 * Faked:  Xverse's in-app browser (the replica `createXverseAppWallet`), the site, the coins (no node: nothing is sent)
 * Proves: from "Open in Xverse" on a phone to a signed transaction on exactly the address the person was on, query and all;
 *         a declined connect, transaction or message reaches the page as declined; the replica answers what XVERSE_ANSWERS
 *         holds; a link whose target is not encoded is noticed. Not proven: that the real app accepts the link.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

import { Network, toScureNetwork } from '../../src/network';
import { DECLINED_WITHOUT_WORDS } from '../../src/wallet/wallet-error';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import { launchOfflineBrowser } from '../playwright/launch-wallet-context';
import { XVERSE_ANSWERS, readXverseAnswers } from '../playwright/xverse-answers';
import { openInXverseApp, phoneContextOptions, xverseAppLinkTarget, type Phone } from '../playwright/xverse-app-link';
import { createXverseAppWallet, type XverseAppWallet } from '../playwright/xverse-app-wallet';

const COIN = { txid: 'ab'.repeat(32), vout: 0, value: 50_000 };
const CAT = { txid: 'cd'.repeat(32), vout: 1, value: 3_000 };
/** The shape of a link to a cat on cat21.space: two parameters, both needed. */
const QUERY = `?catTxid=${CAT.txid}&catVout=${CAT.vout}`;

let server: Server;
let site = '';
let browser: Browser;
test.beforeAll(async () => {
  const bundled = await build({
    entryPoints: [path.join(__dirname, 'xverse-app.page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    resolveExtensions: ['.ts', '.mjs', '.js'],
  });
  const script = bundled.outputFiles[0].text;
  server = createServer((req, res) => {
    if (req.url === '/page.js') return void res.setHeader('Content-Type', 'text/javascript; charset=utf-8').end(script);
    res.setHeader('Content-Type', 'text/html').end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><p id="status"></p><pre id="output"></pre><script src="/page.js"></script>');
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  site = `http://localhost:${(server.address() as AddressInfo).port}/sell${QUERY}`;
  browser = await launchOfflineBrowser();
});
test.afterAll(async () => {
  await browser?.close();
  server.close();
});

/** The person's own phone browser, without any wallet. */
async function onThePhone(device: Phone, url = site): Promise<Page> {
  const page = await (await browser.newContext(phoneContextOptions(device))).newPage();
  await page.goto(url);
  return page;
}

async function inTheApp(wallet: XverseAppWallet, device: Phone = 'android'): Promise<Page> {
  const phone = await onThePhone(device);
  const { page } = await openInXverseApp(phone.getByTestId('xverse'), { browser, wallet, expectedUrl: site, device });
  return page;
}

const connect = (page: Page) => page.evaluate(() => window.ordpoolSdkHarness.connectXverse('regtest'));
const mint = (page: Page, wallet: XverseAppWallet) => page.evaluate((args) => window.ordpoolSdkHarness.runOperation(args), {
  kind: 'mint' as const, walletType: 'xverse' as const, utxo: COIN, feeSats: 1_000,
  paymentAddress: wallet.paymentAddress, paymentPublicKey: wallet.paymentPublicKey, recipientAddress: wallet.ordinalsAddress,
});
const script = (address: string) => hex.encode(btc.OutScript.encode(btc.Address(toScureNetwork(Network.Regtest)).decode(address)));

for (const device of ['android', 'iphone'] as const) {
  test(`${device}: the link opens the same address in the app, and the wallet signs there`, async () => {
    const phone = await onThePhone(device);
    await expect(phone.getByTestId('xverse')).toHaveText('Open in Xverse');
    const wallet = createXverseAppWallet();
    const { page, errors } = await openInXverseApp(phone.getByTestId('xverse'), { browser, wallet, expectedUrl: site, device });
    expect(page.url()).toBe(site);
    await expect(page.getByTestId('xverse')).toHaveText('Connect');

    expect(await connect(page)).toMatchObject({
      type: 'xverse', paymentAddress: wallet.paymentAddress, paymentPublicKey: wallet.paymentPublicKey,
      ordinalsAddress: wallet.ordinalsAddress, ordinalsPublicKey: wallet.ordinalsPublicKey,
    });
    const minted = await mint(page, wallet);
    const tx = btc.Transaction.fromRaw(hex.decode(minted.txHex), { allowUnknownOutputs: true });
    expect([tx.id, tx.lockTime, tx.getInput(0).finalScriptWitness?.length]).toEqual([minted.expectedTxid, 21, 2]);
    expect(wallet.requests.map((r) => r.method)).toEqual(['connect', 'signTransaction']);
    errors.assertClean();
  });
}

test('an error while the page opens in the app is seen', async () => {
  const phone = await onThePhone('android');
  const wallet = createXverseAppWallet();
  const install: XverseAppWallet['install'] = async (context) => {
    await wallet.install(context);
    await context.addInitScript(() => { console.error('while the page opens'); });
  };
  const { errors } = await openInXverseApp(phone.getByTestId('xverse'), { browser, wallet: { ...wallet, install }, expectedUrl: site });
  expect(() => errors.assertClean()).toThrow('[console.error] while the page opens');
});

test('several coins: the cat by the ordinals key, both payments by the payment key', async () => {
  const wallet = createXverseAppWallet();
  const page = await inTheApp(wallet);
  await connect(page);
  const coin = (vout: number) => ({ ...COIN, vout, scriptPubKeyHex: script(wallet.paymentAddress) });
  const sent = await page.evaluate((args) => window.ordpoolSdkHarness.runOperation(args), {
    kind: 'transfer' as const, walletType: 'xverse' as const, feeSats: 1_000,
    catInput: { ...CAT, scriptPubKeyHex: script(wallet.ordinalsAddress), tapInternalKeyHex: wallet.ordinalsPublicKey },
    fundingInputs: [coin(0), coin(1)],
    ordinalsAddress: wallet.ordinalsAddress, paymentAddress: wallet.paymentAddress,
    recipientAddress: wallet.paymentAddress, senderChangeAddress: wallet.paymentAddress,
  });
  const tx = btc.Transaction.fromRaw(hex.decode(sent.txHex), { allowUnknownOutputs: true });
  expect(tx.id).toBe(sent.expectedTxid);
  expect([0, 1, 2].map((i) => tx.getInput(i).finalScriptWitness?.length)).toEqual([1, 2, 2]);
  expect(wallet.requests.at(-1)).toMatchObject({ method: 'signPsbt', params: { signInputs: { [wallet.ordinalsAddress]: [0], [wallet.paymentAddress]: [1, 2] } } });
});

test('declined: connect, transaction and message each reach the page as declined, and the next try goes through', async () => {
  const wallet = createXverseAppWallet();
  const page = await inTheApp(wallet);
  const signMessage = () => page.evaluate((args) => window.ordpoolSdkHarness.signMessage(args), {
    walletType: KnownOrdinalWalletType.xverse, address: wallet.ordinalsAddress, message: 'hello', network: 'regtest' as const,
  });
  wallet.decline('connect');
  await expect(connect(page)).rejects.toThrow(DECLINED_WITHOUT_WORDS);
  await connect(page);
  wallet.decline('transaction');
  await expect(mint(page, wallet)).rejects.toThrow(DECLINED_WITHOUT_WORDS);
  await mint(page, wallet);
  wallet.decline('message');
  await expect(signMessage()).rejects.toThrow('User rejected the request. (code -32000)');
  expect(await signMessage()).toMatchObject({ verified: true });
});

test('another account in the app: the page is told, and connects to the new addresses', async () => {
  const wallet = createXverseAppWallet();
  const page = await inTheApp(wallet);
  const before = await connect(page);
  await wallet.changeAccount();
  await expect(page.getByTestId('account-changes')).toHaveText('1');
  const after = await connect(page);
  expect(after.ordinalsAddress).toBe(wallet.ordinalsAddress);
  expect(after.ordinalsAddress).not.toBe(before.ordinalsAddress);
});

test('the replica answers what XVERSE_ANSWERS holds', async () => {
  const wallet = createXverseAppWallet();
  const page = await inTheApp(wallet);
  const answers = await readXverseAnswers(page, async (ask, prompt, decision) => {
    if (decision === 'decline') wallet.decline(prompt);
    return ask();
  }, async () => ({ payment: COIN, ordinals: CAT }));
  expect(answers).toEqual(XVERSE_ANSWERS);
});

test('a request no mapping row covers is told to the test, not answered', async () => {
  const unsupported: string[] = [];
  const wallet = createXverseAppWallet({ onUnsupported: (error) => { unsupported.push(error.message); } });
  const stranger = createXverseAppWallet();
  const page = await inTheApp(wallet);
  await expect(page.evaluate(() => window.ordpoolSdkHarness.connectXverse('mainnet'))).rejects.toThrow('regtest only');
  await expect(mint(page, stranger)).rejects.toThrow('is not an address of this wallet');
  const token = (payload: object) => `.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.`;
  const network = { type: 'Regtest' };
  wallet.answer('connect', [token({ network, purposes: ['stacks'] })]);
  wallet.answer('signTransaction', [token({ network, broadcast: true })]);
  wallet.answer('request', ['sendTransfer', {}]);
  wallet.answer('request', ['signPsbt', { broadcast: true }]);
  wallet.answer('request', ['signMessage', { address: wallet.ordinalsAddress, message: 'x', protocol: 'ECDSA' }]);
  wallet.answer('request', ['signMessage', { address: stranger.ordinalsAddress, message: 'x', protocol: 'BIP322' }]);
  expect(unsupported).toEqual([
    expect.stringContaining('the network is Mainnet'),
    expect.stringContaining('is not an address of this wallet on regtest'),
    expect.stringContaining('no address for the purpose stacks'),
    expect.stringContaining('asks the wallet to send'),
    expect.stringContaining('no mapping row covers this method'),
    expect.stringContaining('asks the wallet to send'),
    expect.stringContaining('the protocol ECDSA'),
    expect.stringContaining('is not the ordinals address'),
  ]);
});

test('a link that would open another page is noticed', () => {
  const url = `https://cat21.example/sell${QUERY}`;
  const link = 'https://connect.xverse.app/browser?url=';
  expect(xverseAppLinkTarget(link + encodeURIComponent(url), url)).toBe(url);
  // Not encoded, `&catVout=1` belongs to the link, no longer to the address behind it.
  expect(() => xverseAppLinkTarget(link + url, url)).toThrow(`opened:   https://cat21.example/sell?catTxid=${CAT.txid}\n`);
  expect(() => xverseAppLinkTarget(link + encodeURIComponent(`${url}#x`), url)).toThrow('opens another page');
  expect(() => xverseAppLinkTarget(`${link + encodeURIComponent(url)}&more=1`, url)).toThrow('opens another page');
  for (const other of ['http://connect.xverse.app/browser?url=', 'https://connect.xverse.example/browser?url=', 'https://connect.xverse.app/other?url=', 'https://connect.xverse.app/browser?u=']) {
    expect(() => xverseAppLinkTarget(other + encodeURIComponent(url), url)).toThrow("not a link to Xverse's in-app browser");
  }
});
