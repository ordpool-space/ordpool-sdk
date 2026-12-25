import { type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { type BrowserErrorGuard } from './browser-error-guard';
import type { XverseAppWallet } from './xverse-app-wallet';
/** The phones a page is opened as. Both run in Chromium: Safari's own engine is not part of this. */
export declare const PHONES: Readonly<Record<Phone, BrowserContextOptions & {
    defaultBrowserType: string;
}>>;
export type Phone = 'android' | 'iphone';
/** Playwright's phone profile without the engine it names, which `newContext` does not take. */
export declare function phoneContextOptions(phone: Phone): BrowserContextOptions;
/**
 * The page an "Open in Xverse" link asks the app to open.
 *
 * Read the way a receiver reads a query: `url` is one value, and everything
 * behind an unencoded `&` or `#` is no part of it. Throws when the link is not
 * exactly Xverse's address with `url` as its only parameter, or when the target
 * is not `expectedUrl`, character for character.
 */
export declare function xverseAppLinkTarget(href: string, expectedUrl: string): string;
/**
 * From a phone's browser into the wallet: reads the "Open in Xverse" link,
 * checks its target against `expectedUrl` and opens exactly that page in a new,
 * empty phone context that has the wallet's provider. `connect.xverse.app` is
 * never asked, so this does not show whether the real app accepts the link.
 * `errors` watches that page from before it opens; end the test with
 * `errors.assertClean()`. The caller closes the context.
 */
export declare function openInXverseApp(link: Locator, opts: {
    browser: Browser;
    wallet: XverseAppWallet;
    /** The full address the person was on. */
    expectedUrl: string;
    /** Default `android`. */
    device?: Phone;
}): Promise<{
    context: BrowserContext;
    page: Page;
    errors: BrowserErrorGuard;
}>;
//# sourceMappingURL=xverse-app-link.d.ts.map