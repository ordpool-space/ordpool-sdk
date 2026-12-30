/**
 * @test-kind e2e
 * Real:   a Chromium page behind the offline switches every test browser runs with
 * Faked:  the site (one page, answered by the spec)
 * Proves: Chromium takes the switch that turns the spell check off, so typing never makes it request a
 *         dictionary, and the page still sees a mouse that can hover, as under Playwright's own switch
 */
import { expect, test } from '@playwright/test';

import { offlineBrowserArgs } from '../playwright/launch-wallet-context';

test.use({ launchOptions: { args: offlineBrowserArgs() } });

const SITE = 'http://localhost:4999/';

test('no text field is spell-checked unless its page asks for it', async ({ page }) => {
  await page.route(SITE, (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><body><textarea></textarea><input><div contenteditable></div><textarea spellcheck="true"></textarea>',
  }));
  await page.goto(SITE);
  // `spellcheck` as a property is Chromium's own answer to whether it checks the element.
  const checked = await page.evaluate(() => [...document.body.children].map((e) => (e as HTMLElement).spellcheck));
  expect(checked).toEqual([false, false, false, true]);
});

test('the page still has a mouse that can hover', async ({ page }) => {
  await page.route(SITE, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto(SITE);
  const media = ['(hover: hover)', '(any-hover: hover)', '(pointer: fine)', '(any-pointer: fine)'];
  expect(await page.evaluate((queries) => queries.map((q) => matchMedia(q).matches), media)).toEqual([true, true, true, true]);
});
