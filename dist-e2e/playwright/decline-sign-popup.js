"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SIGN_DECLINE_CONTROL = void 0;
exports.declineSignPopup = declineSignPopup;
const approval_popup_1 = require("./approval-popup");
const okx_sign_popup_1 = require("./okx-sign-popup");
/** The refusing button of each wallet's sign window. UniSat and OKX draw it as styled text, not as a button. */
exports.SIGN_DECLINE_CONTROL = {
    cat21wallet: (p) => p.getByRole('button', { name: 'Cancel', exact: true }),
    leather: (p) => p.getByRole('button', { name: 'Cancel', exact: true }),
    unisat: (p) => p.getByText('Reject', { exact: true }).first(),
    okx: (p) => p.getByText('Reject', { exact: true }).first(),
};
/**
 * Decline the next sign window of `wallet` the way a person does, with its
 * refusing button, and require the window to close.
 *
 * Pass the pages open before the request as `knownPages`. OKX may serve the
 * window from a page that is already open, so for OKX every page is searched.
 */
async function declineSignPopup(opts) {
    const control = exports.SIGN_DECLINE_CONTROL[opts.wallet];
    const popup = await (0, approval_popup_1.waitForApprovalPopup)({
        context: opts.context,
        knownPages: opts.wallet === 'okx' ? new Set() : opts.knownPages,
        isApproval: (0, approval_popup_1.approvalGate)({ url: /^chrome-extension:\/\//, control }),
    });
    if (opts.wallet === 'okx')
        await (0, okx_sign_popup_1.dismissOkxAssetTransferPromo)(popup);
    await (0, approval_popup_1.clickApprovalAndRequireClose)(control(popup), popup, { label: `${opts.wallet} sign window, declined` });
}
//# sourceMappingURL=decline-sign-popup.js.map