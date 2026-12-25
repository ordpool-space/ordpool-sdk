import { devices, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';

import { installContextErrorGuard, type BrowserErrorGuard } from './browser-error-guard';
import type { XverseAppWallet } from './xverse-app-wallet';

/** The address Xverse's docs name for its in-app browser, on Android and iOS alike. */
const XVERSE_BROWSER_LINK = 'https://connect.xverse.app/browser';

/** The phones a page is opened as. Both run in Chromium: Safari's own engine is not part of this. */
export const PHONES: Readonly<Record<Phone, BrowserContextOptions & { defaultBrowserType: string }>> = { android: devices['Pixel 7'], iphone: devices['iPhone 14'] };
export type Phone = 'android' | 'iphone';

/** Playwright's phone profile without the engine it names, which `newContext` does not take. */
export function phoneContextOptions(phone: Phone): BrowserContextOptions {
  const { defaultBrowserType: _engine, ...options } = PHONES[phone];
  return options;
}

/**
 * The page an "Open in Xverse" link asks the app to open.
 *
 * Read the way a receiver reads a query: `url` is one value, and everything
 * behind an unencoded `&` or `#` is no part of it. Throws when the link is not
 * exactly Xverse's address with `url` as its only parameter, or when the target
 * is not `expectedUrl`, character for character.
 */
export function xverseAppLinkTarget(href: string, expectedUrl: string): string {
  const link = new URL(href);
  const names = [...link.searchParams.keys()];
  const target = link.searchParams.get('url');
  if (`${link.origin}${link.pathname}` !== XVERSE_BROWSER_LINK || link.username || link.password || target === null) {
    throw new Error(`not a link to Xverse's in-app browser: ${href}`);
  }
  if (names.length !== 1 || link.hash || target !== expectedUrl) {
    throw new Error(`the link opens another page than the one it stands on\n  expected: ${expectedUrl}\n  opened:   ${target}\n  link:     ${href}`);
  }
  return target;
}

/**
 * From a phone's browser into the wallet: reads the "Open in Xverse" link,
 * checks its target against `expectedUrl` and opens exactly that page in a new,
 * empty phone context that has the wallet's provider. `connect.xverse.app` is
 * never asked, so this does not show whether the real app accepts the link.
 * `errors` watches that page from before it opens; end the test with
 * `errors.assertClean()`. The caller closes the context.
 */
export async function openInXverseApp(link: Locator, opts: {
  browser: Browser;
  wallet: XverseAppWallet;
  /** The full address the person was on. */
  expectedUrl: string;
  /** Default `android`. */
  device?: Phone;
}): Promise<{ context: BrowserContext; page: Page; errors: BrowserErrorGuard }> {
  const href = await link.getAttribute('href');
  if (href === null) throw new Error('the "Open in Xverse" element carries no href');
  const target = xverseAppLinkTarget(href, opts.expectedUrl);
  const context = await opts.browser.newContext(phoneContextOptions(opts.device ?? 'android'));
  const errors = installContextErrorGuard(context);
  await opts.wallet.install(context);
  const page = await context.newPage();
  await page.goto(target);
  return { context, page, errors };
}
