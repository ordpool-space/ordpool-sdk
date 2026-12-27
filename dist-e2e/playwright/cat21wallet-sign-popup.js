"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.approveCat21WalletConnectPopup = approveCat21WalletConnectPopup;
exports.readCat21WalletSignRequest = readCat21WalletSignRequest;
exports.readCat21WalletMessageRequest = readCat21WalletMessageRequest;
exports.approveCat21WalletSignPopup = approveCat21WalletSignPopup;
const e2e_timeout_1 = require("../e2e-timeout");
const e2e_expect_1 = require("./e2e-expect");
const approval_popup_1 = require("./approval-popup");
/**
 * Wait for the Cat21 Wallet's getAddresses approval popup to open
 * in `context`, then click the approve button.
 *
 * Identified by the `get-addresses-approve-button` testid on a
 * chrome-extension:// page (see the wallet's OnboardingSelectors
 * bundle). Every cat21wallet spec that connects to the dapp goes
 * through this surface.
 */
async function approveCat21WalletConnectPopup(context, knownPages) {
    const approval = await (0, approval_popup_1.waitForApprovalPopup)({
        context,
        knownPages,
        isApproval: async (p) => {
            if (!p.url().startsWith('chrome-extension://'))
                return false;
            await p
                .getByTestId('get-addresses-approve-button')
                .waitFor({ state: 'visible' });
            return true;
        },
    });
    // The wallet closes the popup the moment it accepts the approval, so the
    // close is the proof the click landed.
    await (0, approval_popup_1.clickApprovalAndRequireClose)(approval.getByTestId('get-addresses-approve-button'), approval, {
        label: 'Cat21 Wallet connect popup',
    });
}
/** How often a dialog is scrolled to its end again while its button is not free. */
const READ_POLL_MS = 250;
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
async function readCat21WalletSignRequest(popup, opts = {}) {
    const confirm = popup.getByTestId('sign-psbt-confirm-button');
    const region = popup.getByRole('region', { name: 'Transaction' });
    const box = popup.getByTestId('cat21-asset-consent-checkbox');
    const statement = popup.getByTestId('cat21-asset-consent-statement');
    const waitsFor = popup.getByTestId('psbt-to-read');
    const boundMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + boundMs;
    let ticked = false;
    for (;;) {
        await region.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
        if (await confirm.isEnabled())
            break;
        const reason = (await waitsFor.allTextContents()).join(' ');
        // The boxes are complete once the wallet asks for a tick.
        if (!ticked && reason.startsWith('Tick ')) {
            if (opts.assetStatement === undefined) {
                throw new Error(`Cat21 Wallet asks for a tick the caller did not name: ${(await statement.allTextContents()).join(' | ') || reason}`);
            }
            await (0, e2e_expect_1.e2eExpect)(box).toHaveCount(1);
            await (0, e2e_expect_1.e2eExpect)(statement).toHaveText(opts.assetStatement);
            await (0, e2e_expect_1.e2eExpect)(box).not.toBeChecked();
            await box.check();
            ticked = true;
            continue;
        }
        if (Date.now() > deadline) {
            throw new Error(`Cat21 Wallet sign popup: Confirm was not free within ${boundMs}ms (it waits for: ${reason || 'nothing it names'})`);
        }
        await new Promise((r) => setTimeout(r, READ_POLL_MS));
    }
    if (opts.assetStatement !== undefined && !ticked) {
        throw new Error(`Cat21 Wallet asked for no tick, expected one beside: ${opts.assetStatement}`);
    }
}
/**
 * Bring a Cat21 Wallet message request to the point where Sign is free: the
 * wallet waits until the end of the message was in view. The end goes to the
 * middle of the window, as a footer can lie over the lower edge.
 */
async function readCat21WalletMessageRequest(popup) {
    const sign = popup.getByRole('button', { name: 'Sign', exact: true });
    const end = popup.getByTestId('sign-message-end');
    const waitsFor = popup.getByTestId('scroll-to-see');
    const boundMs = (0, e2e_timeout_1.e2eTimeoutMs)();
    const deadline = Date.now() + boundMs;
    for (;;) {
        await end.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        if (await sign.isEnabled())
            return;
        if (Date.now() > deadline) {
            const reason = (await waitsFor.allTextContents()).join(' ');
            throw new Error(`Cat21 Wallet message popup: Sign was not free within ${boundMs}ms (it waits for: ${reason || 'nothing it names'})`);
        }
        await new Promise((r) => setTimeout(r, READ_POLL_MS));
    }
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
async function approveCat21WalletSignPopup(args) {
    const { context, knownPages, screenshot, expectedSignAtIndex, assetStatement } = args;
    const requireSignPsbtUrl = expectedSignAtIndex !== undefined;
    const approval = await (0, approval_popup_1.waitForApprovalPopup)({
        context,
        knownPages,
        isApproval: async (p) => {
            if (!p.url().startsWith('chrome-extension://'))
                return false;
            if (requireSignPsbtUrl && !p.url().includes('sign-psbt'))
                return false;
            await p
                .getByRole('button', { name: /^(confirm|sign|approve)$/i })
                .first()
                .waitFor({ state: 'visible' });
            return true;
        },
    });
    if (screenshot)
        await screenshot(approval);
    if (expectedSignAtIndex !== undefined) {
        const url = approval.url();
        (0, e2e_expect_1.e2eExpect)(url, 'sign popup URL must encode the sign-psbt route').toContain('sign-psbt');
        const expected = Array.isArray(expectedSignAtIndex) ? expectedSignAtIndex : [expectedSignAtIndex];
        for (const idx of expected) {
            (0, e2e_expect_1.e2eExpect)(url, `sign popup URL must carry signAtIndex=${idx}`).toContain(`signAtIndex=${idx}`);
        }
        await (0, e2e_expect_1.e2eExpect)(approval.getByTestId('psbt-signer-card'), 'psbt-signer-card must render in the sign popup').toBeVisible();
    }
    const confirmBtn = approval.getByRole('button', { name: /^(confirm|sign|approve)$/i }).first();
    await (0, e2e_expect_1.e2eExpect)(confirmBtn).toBeVisible();
    // A message to sign has its own dialog, with its own end and no box.
    if (await approval.getByTestId('sign-psbt-confirm-button').count() > 0) {
        await readCat21WalletSignRequest(approval, { assetStatement });
    }
    else {
        if (assetStatement !== undefined)
            throw new Error('an asset statement was expected, but the popup is no signPsbt request');
        await readCat21WalletMessageRequest(approval);
    }
    await (0, approval_popup_1.clickApprovalAndRequireClose)(confirmBtn, approval, { label: 'Cat21 Wallet sign popup' });
    knownPages.add(approval);
    return approval;
}
//# sourceMappingURL=cat21wallet-sign-popup.js.map