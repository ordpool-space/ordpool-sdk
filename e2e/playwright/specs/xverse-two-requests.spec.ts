/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import { approvalGate, waitForApprovalPopup, waitForStyleClickable } from '../approval-popup';
import { onboardXverse } from '../onboard-xverse';
import { installXverseOfflineRoutes } from '../xverse-offline-routes';
import { approveXverseConnect, unlockXverse } from '../xverse-popup';
import { launchWalletContext } from '../launch-wallet-context';
import { HARNESS_URL } from '../../regtest/regtest-helpers';

/** Measurement: how long after Xverse answers one request does it take the next one? */
const EXT_PATH = path.resolve(__dirname, '../../extensions/xverse');
const GAPS = [0, 0, 0, 0, 0, 0, 50, 50, 50, 100, 100, 100, 200, 200, 200, 400, 400, 400, 800, 800, 800];
const BUTTON = /^(sign message|sign|confirm|approve)$/i;
interface Probe { log: string[]; second?: string; third?: string }
type W = { probe: Probe };

let context: BrowserContext;
let extensionId: string;
test.beforeAll(async () => {
  context = await launchWalletContext({ wallet: 'xverse', extensionPath: EXT_PATH });
  await installXverseOfflineRoutes(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];
  await onboardXverse(context, extensionId);
});
test.afterAll(async () => { await context?.close(); });

const control = (p: Page) => p.getByRole('button', { name: BUTTON }).first();
async function openHarness(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as unknown as { ordpoolSdkHarnessReady?: true }).ordpoolSdkHarnessReady === true);
  return page;
}

test('two requests back to back', async () => {
  test.setTimeout(25 * 60_000);
  await unlockXverse(context, extensionId);
  const first = await openHarness();
  const wallet = await approveXverseConnect(context, () => first.evaluate(() => window.ordpoolSdkHarness.connectXverse('mainnet')));
  await first.close();
  const rows: string[] = [];
  for (const gap of GAPS) {
    const page = await openHarness();
    const known = new Set(context.pages());
    await page.evaluate(({ address, wait }) => {
      const probe: Probe = { log: [] };
      (window as unknown as W).probe = probe;
      const note = (s: string) => probe.log.push(`${s}@${Date.now()}`);
      for (const e of ['focus', 'blur']) window.addEventListener(e, () => note(e));
      document.addEventListener('visibilitychange', () => note(document.visibilityState));
      const sign = (m: string) => window.ordpoolSdkHarness.signMessage({ walletType: 'xverse' as never, address, message: m });
      void sign('one').then(async () => {
        note('answer1');
        if (wait > 0) await new Promise((r) => { setTimeout(r, wait); });
        note(`request2 focus=${document.hasFocus()}`);
        await sign('two');
        probe.second = 'signed';
      }).catch((e: unknown) => { probe.second = `error ${String(e)}`; });
    }, { address: wallet.ordinalsAddress, wait: gap });
    const approve = async (): Promise<number> => {
      const popup = await waitForApprovalPopup({ context, knownPages: known, isApproval: approvalGate({ url: /^chrome-extension:\/\//, control }) });
      known.add(popup);
      await waitForStyleClickable(control(popup), { label: 'probe' });
      const closed = popup.waitForEvent('close').then(() => Date.now());
      await control(popup).click();
      return closed;
    };
    // A popup that never opens rejects after 30 s: that is the hang.
    const outcome = () => approve().then(() => 'opened', (e: unknown) => `HANG(${String(e).split('\n')[0]})`);
    const closed1 = await approve();
    const opened = await outcome();
    let again = '';
    if (opened !== 'opened') {
      // Does the wallet take a new request after the one it swallowed?
      await page.evaluate((address) => {
        const { probe } = window as unknown as W;
        void window.ordpoolSdkHarness.signMessage({ walletType: 'xverse' as never, address, message: 'three' })
          .then(() => { probe.third = 'signed'; }, (e: unknown) => { probe.third = `error ${String(e)}`; });
      }, wallet.ordinalsAddress);
      again = `then ${await outcome()}`;
    } else {
      await page.waitForFunction(() => (window as unknown as W).probe.second !== undefined);
    }
    const p = await page.evaluate(() => (window as unknown as W).probe);
    const row = `[two] gap=${gap} ${opened} ${again} second=${p.second} third=${p.third} closed1@${closed1} ${p.log.join(' ')}`;
    console.log(row); rows.push(row);
    await page.close();
  }
  console.log(`[two] hangs ${rows.filter((r) => r.includes('HANG')).length} of ${rows.length}`);
  expect(rows).toHaveLength(GAPS.length);
});
