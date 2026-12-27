import { type BrowserContext, type Page } from '@playwright/test';
/**
 * Wait for the Cat21 Wallet's getAddresses approval popup to open
 * in `context`, then click the approve button.
 *
 * Identified by the `get-addresses-approve-button` testid on a
 * chrome-extension:// page (see the wallet's OnboardingSelectors
 * bundle). Every cat21wallet spec that connects to the dapp goes
 * through this surface.
 */
export declare function approveCat21WalletConnectPopup(context: BrowserContext, knownPages: Set<Page>): Promise<void>;
/**
 * Bring a Cat21 Wallet signPsbt request to the point where Confirm is free, as
 * a person has to: scroll the request to its end, and tick the box for an asset
 * that leaves with a coin.
 *
 * The wallet frees Confirm once the end of the request was in view. The dialog
 * grows while it reads the coins, and nothing counts as seen before that, so
 * the scroll repeats until Confirm is enabled.
 *
 * `assetStatement` is the sentence expected beside the box. A box the caller
 * did not name is never ticked: it throws with its sentence. So does a request
 * that asks for no box although one was expected.
 */
export declare function readCat21WalletSignRequest(popup: Page, opts?: {
    assetStatement?: string | RegExp;
}): Promise<void>;
/**
 * Bring a Cat21 Wallet message request to the point where Sign is free: the
 * wallet waits until the end of the message was in view. The end goes to the
 * middle of the window, as a footer can lie over the lower edge.
 */
export declare function readCat21WalletMessageRequest(popup: Page): Promise<void>;
interface ApproveCat21WalletSignPopupArgs {
    context: BrowserContext;
    /** Pages already known before the operation that opens the popup. */
    knownPages: Set<Page>;
    /** Optional callback used to capture a screenshot of the approval page. */
    screenshot?: (page: Page) => Promise<void>;
    /**
     * Optional content gate. When provided, the helper asserts that the
     * popup URL contains `sign-psbt` and one `signAtIndex=<n>` param
     * per listed index; the `psbt-signer-card` testid must be visible
     * before the confirm click. Used by the bid + transfer specs to
     * pin WHICH inputs the wallet is about to sign; mint + inscribe
     * (single signing input, no externally-driven index) omit it.
     *
     * Pass an array (e.g. `[0, 1]`) for the transfer flow where cat21-
     * wallet signs both inputs in ONE popup via the signAtIndex-array
     * RPC shape. Pass a single number when only one index is signed.
     */
    expectedSignAtIndex?: number | number[];
    /**
     * The sentence expected beside the box of an asset that leaves with a coin,
     * with the cat and the price of the test. Without it a request that asks for
     * a tick fails, so no test ticks a box it did not name.
     */
    assetStatement?: string | RegExp;
}
/**
 * Wait for the Cat21 Wallet's sign-PSBT popup to open in `context`,
 * optionally verify the URL and DOM content, read the request to its end
 * (`readCat21WalletSignRequest`, `readCat21WalletMessageRequest`), click the
 * Confirm/Sign/Approve button and require the popup to close.
 *
 * The wallet self-closes its sign-psbt popup the moment the confirm
 * dispatch reaches the SW, so the close is the success signal, and
 * `clickApprovalAndRequireClose` fails at this click when it does not
 * come.
 *
 * After the click the approval page is added to `knownPages` so a
 * subsequent `waitForApprovalPopup` in the same spec doesn't
 * re-match this one. Returns the popup page, so a caller can add it to
 * the `knownPages` of another search or tell two popups apart.
 */
export declare function approveCat21WalletSignPopup(args: ApproveCat21WalletSignPopupArgs): Promise<Page>;
export {};
//# sourceMappingURL=cat21wallet-sign-popup.d.ts.map