/**
 * @test-kind e2e
 * Real:   two tabs of one Chromium profile, their shared localStorage and Web Locks, the SDK's storage functions
 * Faked:  the site (one empty page, answered by the spec) and the node's answers
 * Proves: what one tab stores while another one is between reading a list and saving it is still there afterwards
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import * as path from 'node:path';

import type { HistoryTab } from './history-tabs.page';

const SITE = 'https://history.test/';
let script = '';
test.beforeAll(async () => {
  const bundled = await build({
    entryPoints: [path.join(__dirname, 'history-tabs.page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    resolveExtensions: ['.ts', '.mjs', '.js'],
  });
  script = bundled.outputFiles[0].text;
});

type TabWindow = Window & { tab: HistoryTab };
async function open(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (err) => { throw err; });
  await page.goto(SITE);
  await page.addScriptTag({ content: script });
  return page;
}
async function twoTabs(context: BrowserContext): Promise<[Page, Page]> {
  await context.route('**/*', (route) => (route.request().url() === SITE ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>tab</title>' }) : route.abort()));
  const tabs: [Page, Page] = [await open(context), await open(context)];
  await tabs[0].evaluate(() => (window as unknown as TabWindow).tab.fill());
  return tabs;
}
type Work = Parameters<HistoryTab['start']>[0];
const start = (page: Page, name: Work) => page.evaluate((n) => (window as unknown as TabWindow).tab.start(n), name);
const kept = (page: Page) => page.evaluate(() => (window as unknown as TabWindow).tab.kept());

for (const [held, other, after] of [
  ['refresh the list', 'keep an export', { own: ['exported', 'pending'], earlier: [false] }],
  ['take an entry off', 'keep an export', { own: ['exported'], earlier: [] }],
  ['add an entry', 'keep an export', { own: ['exported', 'pending'], earlier: [false] }],
  ['refresh the earlier list', 'keep a record', { own: ['pending'], earlier: [true, false] }],
  ['refresh both lists, read from the earlier one', 'keep a record', { own: ['pending'], earlier: [true, false] }],
] as const) {
  test(`${held}, while the other tab does this: ${other}`, async ({ context }) => {
    const [a, b] = await twoTabs(context);
    await start(a, held);
    await expect(a).toHaveTitle('holding');
    await start(b, other);
    // The other tab either waits for the list or, with nothing to keep it out, has already written.
    await expect.poll(async () => (await b.title()) === 'done' || await a.evaluate(() => (window as unknown as TabWindow).tab.waited())).toBe(true);
    await a.evaluate(() => (window as unknown as TabWindow).tab.letGo());
    for (const page of [a, b]) await expect(page).toHaveTitle('done');
    expect(await kept(b)).toEqual(after);
  });
}

test('two tabs refreshing both lists at once both finish', async ({ context }) => {
  const tabs = await twoTabs(context);
  await Promise.all(tabs.map((page) => start(page, 'refresh without waiting')));
  for (const page of tabs) await expect(page).toHaveTitle('done');
  expect(await kept(tabs[0])).toEqual({ own: ['pending'], earlier: [false] });
});
