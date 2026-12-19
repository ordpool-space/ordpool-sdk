import { test, expect, BrowserContext } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { installLeatherOfflineRoutes } from '../leather-offline-routes';
import { installCat21WalletApiRoutes, installCat21WalletOrdRoutes } from '../cat21wallet-ord-routes';
import { launchWalletContext } from '../launch-wallet-context';
import { HARNESS_URL } from '../../regtest/regtest-helpers';
import type { ProviderSlots } from '../fixtures/sdk-harness';

/**
 * Leather and the CAT-21 wallet installed side by side, both real extensions
 * in one browser.
 *
 * Both inject their inpage script at `document_start`, and Chrome does not fix
 * the order. Leather defines `window.LeatherProvider` without `configurable`
 * and only warns when that throws, so the CAT-21 wallet claims the slot only
 * while it is undefined and claims it `configurable`: Leather's define then
 * replaces it whichever script runs first. The CAT-21 wallet lists itself in
 * `window.btc_providers` as "CAT-21 wallet" only, never as a second Leather.
 *
 * A dapp, and sats-connect's picker (`getProviderById` resolves the id on
 * `window`), must therefore reach the real Leather for "LeatherProvider", and
 * the CAT-21 wallet under `window.Cat21Provider`.
 *
 * Each page is a fresh load, so the inpage scripts race anew; the check runs
 * on several loads so a lost race in either order shows.
 *
 * Runs in the cat21wallet shard, which stages both extensions. Every shard
 * selects its specs by a path match on the wallet name (`playwright test
 * <wallet>`), so this file's name carries no other wallet's name.
 */

const CAT21_EXT = path.resolve(__dirname, '../../extensions/cat21wallet');
const LEATHER_EXT = path.resolve(__dirname, '../../extensions/leather');
const LOADS = 8;

let context: BrowserContext;

test.beforeAll(async () => {
  for (const [name, dir] of [['Cat21 Wallet', CAT21_EXT], ['Leather', LEATHER_EXT]] as const) {
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
      throw new Error(`${name} extension not unpacked at ${dir}. This is a missing prerequisite, not a test failure: the cat21wallet shard stages both.`);
    }
  }
  if (!fs.existsSync(path.resolve(__dirname, '../fixtures/sdk-harness.js'))) {
    throw new Error('SDK harness bundle missing. Run `npm run e2e:harness:build`.');
  }
  context = await launchWalletContext({ wallet: 'cat21wallet', extensionPath: CAT21_EXT, alsoLoad: [LEATHER_EXT] });
  // Both wallets' vendor backends are answered locally or aborted (the
  // CAT-21 wallet shares Leather's), and its cat21-ord reads go to regtest.
  await installLeatherOfflineRoutes(context);
  await installCat21WalletOrdRoutes(context);
  await installCat21WalletApiRoutes(context);
});

test.afterAll(async () => {
  await context?.close();
});

test('with Leather installed, LeatherProvider, btc_providers and getProviderById all reach Leather; Cat21Provider is the CAT-21 wallet', async () => {
  const seen: ProviderSlots[] = [];
  for (let i = 0; i < LOADS; i++) {
    const page = await context.newPage();
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => (window as unknown as { ordpoolSdkHarnessReady?: boolean }).ordpoolSdkHarnessReady === true);
    // Both inpage scripts have run once each product answers its own slot.
    await page.waitForFunction(() => {
      const w = window as unknown as Record<string, { getProductInfo?: () => { name?: string } } | undefined>;
      return typeof w.Cat21Provider?.getProductInfo === 'function' && typeof w.LeatherProvider?.getProductInfo === 'function'
        && (window as unknown as { btc_providers?: unknown[] }).btc_providers !== undefined;
    });
    const slots = await page.evaluate(() => window.ordpoolSdkHarness.readProviderSlots());
    console.log(`[cat21wallet+leather] load ${i + 1}: ${JSON.stringify(slots)}`);
    seen.push(slots);
    await page.close();
  }

  const expected = {
    leatherProviderName: 'Leather',
    cat21ProviderName: 'CAT-21 wallet',
    leatherEntries: 1,
    byIdName: 'Leather',
    byIdIsWindowLeatherProvider: true,
  };
  expect(seen.map((s) => ({
    leatherProviderName: s.leatherProviderName,
    cat21ProviderName: s.cat21ProviderName,
    leatherEntries: s.btcProviders.filter((p) => p.id === 'LeatherProvider').length,
    byIdName: s.byIdName,
    byIdIsWindowLeatherProvider: s.byIdIsWindowLeatherProvider,
  }))).toEqual(Array.from({ length: LOADS }, () => expected));
});
