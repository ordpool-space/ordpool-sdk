import { type BrowserContext, type Locator, type Page } from '@playwright/test';
/** A wallet whose sign window `declineSignPopup` knows. Xverse has `declineXversePopup`. */
export type DeclinableWallet = 'cat21wallet' | 'leather' | 'unisat' | 'okx';
/** The refusing button of each wallet's sign window. UniSat and OKX draw it as styled text, not as a button. */
export declare const SIGN_DECLINE_CONTROL: Record<DeclinableWallet, (popup: Page) => Locator>;
/**
 * Decline the next sign window of `wallet` the way a person does, with its
 * refusing button, and require the window to close.
 *
 * Pass the pages open before the request as `knownPages`. OKX may serve the
 * window from a page that is already open, so for OKX every page is searched.
 */
export declare function declineSignPopup(opts: {
    context: BrowserContext;
    knownPages: Set<Page>;
    wallet: DeclinableWallet;
}): Promise<void>;
//# sourceMappingURL=decline-sign-popup.d.ts.map