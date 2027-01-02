/**
 * @test-kind e2e
 * Real:   a Chromium page that scrolls, the steps that read a Cat21 Wallet request and a message to their end
 * Faked:  the dialogs, built from the test ids and sentences of cat21-wallet 2727ace8; the request grows once, as the wallet's does while it reads
 * Proves: Confirm and Sign are free only after the end was in view, a box is ticked only beside the expected sentence,
 *         and a box nobody named, a wrong sentence and a missing box all fail
 */
import { expect, test, type Page } from '@playwright/test';

import { E2E_TIMEOUT_ENV } from '../e2e-timeout';
import { readCat21WalletMessageRequest, readCat21WalletSignRequest } from '../playwright/cat21wallet-sign-popup';

const STATEMENT = 'I give away Cat #7 and the 546\u00a0sats it sits on for 100\u00a0000\u00a0sats.';

async function open(page: Page, { box, reads = true }: { box: boolean; reads?: boolean }) {
  await page.setContent(`<!doctype html><body>
    <div role="region" aria-label="Transaction" style="height:200px;overflow:auto;position:relative">
      <div id="coins" style="height:600px">Coins</div>
      ${box ? `<label><input type="checkbox" data-testid="cat21-asset-consent-checkbox"><span data-testid="cat21-asset-consent-statement">${STATEMENT}</span></label>` : ''}
      <div id="end" style="height:1px"></div>
    </div>
    <p data-testid="psbt-to-read">Checking your coins.</p>
    <button data-testid="sign-psbt-confirm-button" disabled>Confirm</button>`);
  await page.evaluate((finishes) => {
    const el = <T extends HTMLElement>(q: string) => document.querySelector<T>(q);
    const line = el('[data-testid=psbt-to-read]')!;
    const confirm = el<HTMLButtonElement>('button')!;
    const box = el<HTMLInputElement>('input');
    let read = false;
    let seen = false;
    const show = () => {
      const open = box !== null && !box.checked;
      line.textContent = !read ? 'Checking your coins.' : !seen ? 'Scroll down to see the whole request.' : open ? 'Tick the box above before you confirm.' : '';
      confirm.disabled = !read || !seen || open;
    };
    new IntersectionObserver(([entry]) => { if (read && entry.isIntersecting) { seen = true; show(); } }, { root: el('[role=region]') }).observe(el('#end')!);
    box?.addEventListener('change', show);
    if (finishes) setTimeout(() => { el('#coins')!.style.height = '1500px'; read = true; show(); }, 600);
  }, reads);
}

const confirm = (page: Page) => page.getByTestId('sign-psbt-confirm-button');

test('a request without a box is read to its end, although it grows meanwhile', async ({ page }) => {
  await open(page, { box: false });
  await expect(confirm(page)).toBeDisabled();
  await readCat21WalletSignRequest(page);
  await expect(confirm(page)).toBeEnabled();
});

test('the box beside the expected sentence is ticked', async ({ page }) => {
  await open(page, { box: true });
  await readCat21WalletSignRequest(page, { assetStatement: STATEMENT });
  await expect(page.getByTestId('cat21-asset-consent-checkbox')).toBeChecked();
  await expect(confirm(page)).toBeEnabled();
});

test('a box nobody named fails with its sentence and stays open', async ({ page }) => {
  await open(page, { box: true });
  await expect(readCat21WalletSignRequest(page)).rejects.toThrow(`asks for a tick the caller did not name: ${STATEMENT}`);
  await expect(page.getByTestId('cat21-asset-consent-checkbox')).not.toBeChecked();
});

test('a request that asks for no tick fails when one was expected', async ({ page }) => {
  await open(page, { box: false });
  await expect(readCat21WalletSignRequest(page, { assetStatement: STATEMENT })).rejects.toThrow('asked for no tick');
});

/** The message dialog: Sign turns on a moment after the end of the message was in the window. */
async function openMessage(page: Page, { frees = true } = {}) {
  await page.setContent(`<!doctype html><body>
    <div style="height:2000px">A long message</div>
    <div data-testid="sign-message-end" style="height:1px;width:1px"></div>
    <div style="height:300px"></div>
    <p data-testid="scroll-to-see">Scroll down to see the whole request.</p>
    <button disabled>Sign</button>`);
  await page.evaluate((turnsOn) => {
    const end = document.querySelector('[data-testid=sign-message-end]');
    const button = document.querySelector('button');
    if (!end || !button) throw new Error('the message dialog is incomplete');
    new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && turnsOn) setTimeout(() => { button.disabled = false; }, 600);
    }).observe(end);
  }, frees);
}

test('a long message is read to its end before Sign is free', async ({ page }) => {
  await openMessage(page);
  const sign = page.getByRole('button', { name: 'Sign' });
  await expect(sign).toBeDisabled();
  await readCat21WalletMessageRequest(page);
  await expect(sign).toBeEnabled();
});

test.describe('with a short wait', () => {
  const before = process.env[E2E_TIMEOUT_ENV];
  test.beforeEach(() => { process.env[E2E_TIMEOUT_ENV] = '2000'; });
  test.afterEach(() => { process.env[E2E_TIMEOUT_ENV] = before; });

  test('another sentence is not ticked', async ({ page }) => {
    await open(page, { box: true });
    await expect(readCat21WalletSignRequest(page, { assetStatement: STATEMENT.replace('#7', '#8') })).rejects.toThrow('toHaveText');
    await expect(page.getByTestId('cat21-asset-consent-checkbox')).not.toBeChecked();
  });

  test('a request that is never read says what it waits for', async ({ page }) => {
    await open(page, { box: false, reads: false });
    await expect(readCat21WalletSignRequest(page)).rejects.toThrow('it waits for: Checking your coins.');
  });

  test('a message whose Sign never turns on says what it waits for', async ({ page }) => {
    await openMessage(page, { frees: false });
    await expect(readCat21WalletMessageRequest(page)).rejects.toThrow('it waits for: Scroll down to see the whole request.');
  });
});
