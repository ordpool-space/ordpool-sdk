import { test, expect, BrowserContext, Page } from '@playwright/test';
import { secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { createTransaction } from '../../../src/cat21-mint/cat21.service.helper';
import { Network, toScureNetwork } from '../../../src/network';
import { KnownOrdinalWalletType } from '../../../src/wallet/wallet.service.types';
import { HARNESS_URL } from '../../regtest/regtest-helpers';
import { closeLeftoverExtensionPages } from '../approval-popup';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { approveCat21WalletConnectPopup, approveCat21WalletSignPopup } from '../cat21wallet-sign-popup';
import { launchWalletContext } from '../launch-wallet-context';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { onboardCat21Wallet } from '../onboard-cat21wallet';

/**
 * Each request the SDK sends to CAT-21 wallet, on testnet4, with the real
 * extension: getAddresses, signPsbt and signMessage. The wallet keeps testnet4
 * apart from testnet3, so the approval popup must run on `testnet4`, and the
 * signatures must verify against the tb1 addresses and keys it returned there.
 *
 * No chain: the coin in the PSBT exists nowhere and nothing is broadcast.
 */

const EXT_PATH = path.resolve(__dirname, '../../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results');
const TESTNET = toScureNetwork(Network.Testnet4);
const COIN = { txid: '11'.repeat(32), vout: 0, value: 100_000 };

let context: BrowserContext;

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.resolve(RESULTS_DIR, `cat21wallet-testnet4-${name}.png`), fullPage: true }).catch(() => undefined);
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Cat21 Wallet extension not unpacked at ${EXT_PATH}. This is a missing prerequisite, not a test failure: run e2e/playwright/playwright-bootstrap.sh cat21wallet.`);
  }
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) {
    throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');
  }
  context = await launchWalletContext({ wallet: 'cat21wallet', extensionPath: EXT_PATH });
  await installLeatherOfflineRoutes(context);
  await installCat21WalletOrdRoutes(context);
  await installCat21WalletApiRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  const onboardPage = await context.newPage();
  await onboardCat21Wallet(onboardPage, worker.url().split('/')[2]);
});

test.afterAll(async () => {
  await context?.close();
});

/** The network the popup was opened for: its page reads the `network` parameter of its own address. */
function popupNetwork(popup: Page): string | null {
  const url = new URL(popup.url());
  return new URLSearchParams(url.hash.split('?')[1] ?? url.search).get('network');
}

test('CAT-21 wallet answers getAddresses, signPsbt and signMessage on testnet4', async () => {
  const harness = await context.newPage();
  await harness.goto(HARNESS_URL, { waitUntil: 'domcontentloaded' });
  await harness.waitForFunction(
    () => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true,
    undefined,
  );

  // getAddresses
  const known = new Set(context.pages());
  const connecting = harness.evaluate(() => window.ordpoolSdkHarness.connectCat21Wallet('testnet4'));
  await approveCat21WalletConnectPopup(context, known);
  const wallet = await connecting;
  await closeLeftoverExtensionPages(context, known);
  const paymentKey = Buffer.from(wallet.paymentPublicKey, 'hex');
  const ordinalsKey = Buffer.from(wallet.ordinalsPublicKey, 'hex');
  expect(wallet.paymentAddress).toMatch(/^tb1q/);
  expect(wallet.ordinalsAddress).toMatch(/^tb1p/);
  expect(wallet.paymentAddress).toBe(btc.p2wpkh(paymentKey, TESTNET).address);
  expect(wallet.ordinalsAddress).toBe(btc.p2tr(ordinalsKey, undefined, TESTNET).address);

  // signPsbt
  const { tx } = createTransaction(
    KnownOrdinalWalletType.cat21wallet, wallet.ordinalsAddress, { ...COIN, status: { confirmed: true } },
    paymentKey, wallet.paymentAddress, 1_500n, false, Network.Testnet4,
  );
  const knownBeforeSign = new Set(context.pages());
  const signing = harness.evaluate((args) => window.ordpoolSdkHarness.signFundingInput(args), {
    walletType: 'cat21wallet' as const,
    psbtHex: Buffer.from(tx.toPSBT(0)).toString('hex'),
    paymentAddress: wallet.paymentAddress,
    network: 'testnet4' as const,
  });
  const psbtPopup = await approveCat21WalletSignPopup({
    context, knownPages: knownBeforeSign, expectedSignAtIndex: 0, screenshot: (p) => shot(p, 'sign-psbt'),
  });
  expect(popupNetwork(psbtPopup)).toBe('testnet4');
  const signed = btc.Transaction.fromRaw(Buffer.from((await signing).txHex, 'hex'));
  expect(Buffer.from(signed.unsignedTx).toString('hex')).toBe(Buffer.from(tx.unsignedTx).toString('hex'));
  const [signature, signedKey] = signed.getInput(0).finalScriptWitness!;
  expect(Buffer.from(signedKey).toString('hex')).toBe(wallet.paymentPublicKey);
  expect(signature.at(-1)).toBe(btc.SigHash.ALL);
  const digest = signed.preimageWitnessV0(0, btc.p2pkh(paymentKey, TESTNET).script, btc.SigHash.ALL, BigInt(COIN.value));
  expect(secp256k1.verify(secp256k1.Signature.fromDER(signature.slice(0, -1)).toCompactRawBytes(), digest, paymentKey)).toBe(true);

  // signMessage
  const knownBeforeMessage = new Set(context.pages());
  const messaging = harness.evaluate((args) => window.ordpoolSdkHarness.signMessage(args), {
    walletType: 'cat21wallet' as const, address: wallet.ordinalsAddress, message: 'ordpool on testnet4', network: 'testnet4' as const,
  });
  const messagePopup = await approveCat21WalletSignPopup({
    context, knownPages: knownBeforeMessage, screenshot: (p) => shot(p, 'sign-message'),
  });
  expect(popupNetwork(messagePopup)).toBe('testnet4');
  const message = await messaging;
  expect(message.reason).toBeNull();
  expect(message.verified).toBe(true);
});
