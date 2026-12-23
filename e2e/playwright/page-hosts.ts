import type { Page } from '@playwright/test';

/**
 * Every host the page itself tries to reach from this call on, each once, in
 * the order first tried. Call it before the first `goto`, so that the page's
 * own address is on the list and an empty list means that nothing was watched.
 *
 * A request counts when it is made, whether it is answered, routed or fails:
 * `launchWalletContext` lets nothing leave the machine, and a visitor's browser
 * would have sent it. Requests of a wallet's own pages and service worker are
 * not the page's; those are in the net log.
 */
export function watchPageHosts(page: Page): readonly string[] {
  const hosts: string[] = [];
  const note = (url: string): void => {
    const { protocol, host } = new URL(url);
    if (/^(https?|wss?):$/.test(protocol) && !hosts.includes(host)) hosts.push(host);
  };
  page.on('request', (request) => note(request.url()));
  page.on('websocket', (socket) => note(socket.url()));
  return hosts;
}
