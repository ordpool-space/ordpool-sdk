import { type BrowserContext, type Locator, type Page } from '@playwright/test';

import { approvalGate, clickApprovalAndRequireClose, waitForApprovalPopup } from './approval-popup';
import { dismissOkxAssetTransferPromo } from './okx-sign-popup';

/** A wallet whose sign window `declineSignPopup` knows. Xverse has `declineXversePopup`. */
export type DeclinableWallet = 'cat21wallet' | 'leather' | 'unisat' | 'okx';

/** The refusing button of each wallet's sign window. UniSat and OKX draw it as styled text, not as a button. */
export const SIGN_DECLINE_CONTROL: Record<DeclinableWallet, (popup: Page) => Locator> = {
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
export async function declineSignPopup(opts: {
  context: BrowserContext;
  knownPages: Set<Page>;
  wallet: DeclinableWallet;
}): Promise<void> {
  const control = SIGN_DECLINE_CONTROL[opts.wallet];
  const popup = await waitForApprovalPopup({
    context: opts.context,
    knownPages: opts.wallet === 'okx' ? new Set<Page>() : opts.knownPages,
    isApproval: approvalGate({ url: /^chrome-extension:\/\//, control }),
  });
  if (opts.wallet === 'okx') await dismissOkxAssetTransferPromo(popup);
  await clickApprovalAndRequireClose(control(popup), popup, { label: `${opts.wallet} sign window, declined` });
}
