/**
 * @test-kind unit
 * Real:   dismissXversePromo and the visibility probe it uses, describeXverseExtensionState, xversePopupSettled
 * Faked:  the "Not now" control (click/waitFor), the page (url/evaluate) and context (serviceWorkers), shapes: @playwright/test types;
 *         the popup's `document` (body.innerText, querySelector), the two members xversePopupSettled reads
 * Proves: a shown promo is clicked away and must disappear; an absent one is left alone; the state probe names
 *         the page text and each worker's answer, and reports a hung page or worker instead of hanging; the
 *         popup counts as settled on its home screen, a promo and its lock screen, and not on a blank shell
 */
import { describeXverseExtensionState, dismissXversePromo, xversePopupSettled } from './onboard-xverse';

function notNow(shown: boolean, goesAway = true) {
  const calls: string[] = [];
  return {
    calls,
    control: {
      waitFor: async (o?: { state?: string; timeout?: number }) => {
        calls.push(`waitFor:${o?.state}`);
        if (o?.state === 'visible' && !shown) throw new Error('probe: not visible');
        if (o?.state === 'hidden' && !goesAway) throw new Error('Not now still visible');
      },
      click: async () => { calls.push('click'); },
    },
  };
}

describe('dismissXversePromo', () => {
  it('clicks a shown promo away and waits for it to go', async () => {
    const { calls, control } = notNow(true);
    await expect(dismissXversePromo(control)).resolves.toBe(true);
    expect(calls).toEqual(['waitFor:visible', 'click', 'waitFor:hidden']);
  });

  it('leaves an absent promo alone', async () => {
    const { calls, control } = notNow(false);
    await expect(dismissXversePromo(control)).resolves.toBe(false);
    expect(calls).toEqual(['waitFor:visible']);
  });

  it('fails when the promo stays after the click', async () => {
    const { control } = notNow(true, false);
    await expect(dismissXversePromo(control)).rejects.toThrow('Not now still visible');
  });
});

describe('describeXverseExtensionState', () => {
  const page = (text: Promise<string>) => ({ url: () => 'chrome-extension://x/popup.html', evaluate: () => text }) as never;
  const worker = (answer: Promise<number>) => ({ url: () => 'chrome-extension://x/background.js', evaluate: () => answer });
  const context = (workers: ReturnType<typeof worker>[]) => ({ serviceWorkers: () => workers }) as never;
  const never = <T>() => new Promise<T>(() => {});

  it('names the page text and a worker that answers', async () => {
    await expect(describeXverseExtensionState(page(Promise.resolve('  Unlock\n your   wallet ')), context([worker(Promise.resolve(1))]), 50))
      .resolves.toBe('page chrome-extension://x/popup.html text "Unlock your wallet"; service workers (1): chrome-extension://x/background.js answers');
  });

  it('reports a hung page and a hung worker instead of hanging with them', async () => {
    await expect(describeXverseExtensionState(page(never()), context([worker(never())]), 50))
      .resolves.toBe('page chrome-extension://x/popup.html text no answer in 50 ms; service workers (1): chrome-extension://x/background.js no answer in 50 ms');
  });

  it('reports a failed evaluate and a context with no worker', async () => {
    await expect(describeXverseExtensionState(page(Promise.reject(new Error('Execution context was destroyed\nstack'))), context([]), 50))
      .resolves.toBe('page chrome-extension://x/popup.html text threw: Execution context was destroyed; service workers (0): none');
  });
});

describe('xversePopupSettled', () => {
  const withDocument = (innerText: string, hasPassword: boolean): boolean => {
    const g = globalThis as { document?: unknown };
    const before = g.document;
    g.document = { body: { innerText }, querySelector: (sel: string) => (hasPassword && sel === 'input[type="password"]' ? {} : null) };
    try { return xversePopupSettled(); } finally { g.document = before; }
  };

  it('settles on the home screen, a promo and the lock screen, and not on a blank shell', () => {
    expect([
      withDocument('Account 1 Private Send Receive Buy', false),
      withDocument('Introducing Spark Not now', false),
      withDocument('Zest Earn yield', false),
      withDocument('Welcome back Enter your password Unlock', true),
      withDocument('', false),
    ]).toEqual([true, true, true, true, false]);
  });
});
