/**
 * @test-kind e2e
 * Real:   a Chromium page behind the offline switches every wallet spec runs with, watchPageHosts
 * Faked:  the site (one page, answered by the spec)
 * Proves: a host the page tries to reach is noted although the request never leaves the machine
 */
import { expect, test } from '@playwright/test';

import { offlineBrowserArgs } from '../playwright/launch-wallet-context';
import { watchPageHosts } from '../playwright/page-hosts';

test.use({ launchOptions: { args: offlineBrowserArgs() } });

const SITE = 'http://localhost:4999/';
const ATTEMPTS: Record<string, (host: string) => void> = {
  'a stylesheet': (host) => { document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `https://${host}/a.css` })); },
  'an image': (host) => { new Image().src = `https://${host}/a.png`; },
  'a fetch': (host) => { fetch(`https://${host}/`).catch(() => undefined); },
  'a beacon': (host) => { navigator.sendBeacon(`https://${host}/`, 'x'); },
  'a web socket': (host) => { new WebSocket(`wss://${host}/`); },
  'a frame': (host) => { document.body.append(Object.assign(document.createElement('iframe'), { src: `https://${host}/` })); },
};

for (const [name, attempt] of Object.entries(ATTEMPTS)) {
  test(`${name} to another host is noted`, async ({ page }) => {
    await page.route(SITE, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
    const hosts = watchPageHosts(page);
    await page.goto(SITE);
    expect(hosts).toEqual(['localhost:4999']);
    await page.evaluate(attempt, 'elsewhere.test');
    await expect.poll(() => hosts).toEqual(['localhost:4999', 'elsewhere.test']);
  });
}
