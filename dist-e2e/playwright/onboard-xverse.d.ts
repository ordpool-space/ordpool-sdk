import { BrowserContext, Locator, Page } from '@playwright/test';
/**
 * Wallet 1 on Xverse's "Select a wallet to restore" picker, in either form it
 * takes. With account data from Xverse's backend the card offers "See
 * accounts"; when that lookup fails ("We couldn't retrieve account data due to
 * network issues") the card is a plain "Wallet 1 Account-based" button. Both
 * restore the same first account, and the Confirm that follows is the same.
 */
export declare function xverseRestorePickerWallet1(page: Page): Locator;
/**
 * One line on what an Xverse extension page and the extension's service
 * worker are doing: the page's URL and the start of its text, and for each
 * service worker whether it answers an evaluate. It tells a page that rendered
 * something the readiness check does not expect apart from an extension whose
 * worker no longer answers, which the readiness check alone cannot.
 */
export declare function describeXverseExtensionState(page: Pick<Page, 'url' | 'evaluate'>, context: Pick<BrowserContext, 'serviceWorkers'>, probeMs?: number): Promise<string>;
/**
 * Clicks an onboarding button. A click that fails throws with what the page
 * showed then: a button can leave the DOM because the page went on by itself
 * or because it went blank, and Playwright's own error reads the same for both.
 * The state is logged for a click that worked too, so a red run has a green one
 * to compare with.
 */
export declare function clickOrTellState(button: Pick<Locator, 'click'>, label: string, describeState: () => Promise<string>): Promise<void>;
/** Drive Xverse onboarding from the BIP-39 test seed to a restored wallet. */
export declare function onboardXverse(context: BrowserContext, extensionId: string, opts?: {
    password?: string;
    mnemonic?: string;
}): Promise<void>;
/**
 * Dismiss the feature announcement Xverse may show on the first popup open
 * (the Spark, Xverse Cash or Starknet promo, each closed by "Not now"), so it
 * cannot sit over the settings screen the caller opens next. Returns whether
 * it was there. Clicked like a person would, then required to go away.
 */
export declare function dismissXversePromo(notNow: Pick<Locator, 'waitFor' | 'click'>): Promise<boolean>;
/**
 * Whether Xverse's popup has settled on a screen: the home screen ("Account 1"),
 * a feature promo over it ("Not now", the Zest card), or the lock screen (its
 * password field). Runs in the page, so it reads only `document`.
 *
 * The lock screen counts. A context that onboarded in this run can still open
 * its popup locked, and a locked wallet loads nothing and never shows the home
 * screen, so a check that waits for home alone watches it until it gives up.
 */
export declare function xversePopupSettled(): boolean;
/** Switch a just-onboarded Xverse to Bitcoin Regtest (Testnet mode + Regtest). */
export declare function primeAndSwitchToRegtest(context: BrowserContext, extensionId: string): Promise<void>;
/**
 * Override the built-in Regtest network's server so Xverse asks our local
 * esplora instead of the default sBTC mempool. Xverse stores networks in
 * chrome.storage.local under `persistentStore::networks` as JSON. `electrsApiUrl`
 * is Xverse's own name for the field, whichever server answers there: under any
 * other name it keeps asking the default and its signing window never opens.
 */
export declare function overrideRegtestEsploraUrl(context: BrowserContext, extensionId: string, esploraUrl: string): Promise<void>;
//# sourceMappingURL=onboard-xverse.d.ts.map