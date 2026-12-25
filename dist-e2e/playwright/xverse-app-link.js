"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PHONES = void 0;
exports.phoneContextOptions = phoneContextOptions;
exports.xverseAppLinkTarget = xverseAppLinkTarget;
exports.openInXverseApp = openInXverseApp;
const test_1 = require("@playwright/test");
const browser_error_guard_1 = require("./browser-error-guard");
/** The address Xverse's docs name for its in-app browser, on Android and iOS alike. */
const XVERSE_BROWSER_LINK = 'https://connect.xverse.app/browser';
/** The phones a page is opened as. Both run in Chromium: Safari's own engine is not part of this. */
exports.PHONES = { android: test_1.devices['Pixel 7'], iphone: test_1.devices['iPhone 14'] };
/** Playwright's phone profile without the engine it names, which `newContext` does not take. */
function phoneContextOptions(phone) {
    const { defaultBrowserType: _engine, ...options } = exports.PHONES[phone];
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
function xverseAppLinkTarget(href, expectedUrl) {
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
async function openInXverseApp(link, opts) {
    const href = await link.getAttribute('href');
    if (href === null)
        throw new Error('the "Open in Xverse" element carries no href');
    const target = xverseAppLinkTarget(href, opts.expectedUrl);
    const context = await opts.browser.newContext(phoneContextOptions(opts.device ?? 'android'));
    const errors = (0, browser_error_guard_1.installContextErrorGuard)(context);
    await opts.wallet.install(context);
    const page = await context.newPage();
    await page.goto(target);
    return { context, page, errors };
}
//# sourceMappingURL=xverse-app-link.js.map