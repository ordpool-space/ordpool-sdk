"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.xverseRestorePickerWallet1 = xverseRestorePickerWallet1;
exports.describeXverseExtensionState = describeXverseExtensionState;
exports.clickOrTellState = clickOrTellState;
exports.onboardXverse = onboardXverse;
exports.dismissXversePromo = dismissXversePromo;
exports.xversePopupSettled = xversePopupSettled;
exports.primeAndSwitchToRegtest = primeAndSwitchToRegtest;
exports.overrideRegtestEsploraUrl = overrideRegtestEsploraUrl;
const e2e_expect_1 = require("./e2e-expect");
const is_visible_within_1 = require("./is-visible-within");
const xverse_popup_1 = require("./xverse-popup");
const wallet_test_vectors_1 = require("./wallet-test-vectors");
/**
 * Probe: how long the screen gets to move on after one click on Confirm or
 * Continue. Xverse absorbs a click that lands before its handlers attach, the
 * expected miss that sends the loop round again; long enough for an accepted
 * click to re-render the screen.
 */
const XVERSE_TRANSITION_PROBE_MS = 5_000;
/**
 * Probe: how long one navigation gets to hydrate before it is re-navigated. A
 * slow service worker leaves a shell that never hydrates and only a fresh
 * navigation recovers, so the expected miss is a dead page, not a slow one;
 * long enough for a healthy hydration under three concurrent regtest lanes.
 */
const XVERSE_HYDRATE_PROBE_MS = 20_000;
/**
 * Probe: how long the optional "Authorize data collection" row gets to
 * render on the legal screen. Some releases drop it.
 */
const XVERSE_DATA_COLLECTION_PROBE_MS = 3_000;
/**
 * Probe: how long the optional "Not now" promo prompt gets on the first popup
 * open. It is shown only for some campaigns.
 */
const XVERSE_NOT_NOW_PROBE_MS = 1_500;
async function nextPostMnemonicState(page) {
    const handle = await page.waitForFunction(() => {
        const t = (document.body.innerText || '').toLowerCase();
        if (t.includes('wallet restored'))
            return 'restored';
        if (t.includes('preferred address type'))
            return 'address-type';
        if (t.includes('select a wallet to restore') || t.includes('we found funds'))
            return 'picker';
        return false;
    }, undefined, { polling: 250 });
    return handle.jsonValue();
}
/**
 * Wallet 1 on Xverse's "Select a wallet to restore" picker, in either form it
 * takes. With account data from Xverse's backend the card offers "See
 * accounts"; when that lookup fails ("We couldn't retrieve account data due to
 * network issues") the card is a plain "Wallet 1 Account-based" button. Both
 * restore the same first account, and the Confirm that follows is the same.
 */
function xverseRestorePickerWallet1(page) {
    return page
        .getByRole('button', { name: /see accounts/i })
        .or(page.getByRole('button', { name: /^Wallet 1\s*Account-based/i }))
        .first();
}
async function clickAndAwaitTransition(page, buttonText, sentinelGoneRegex, attempts = 3) {
    for (let i = 0; i < attempts; i++) {
        await page.waitForFunction((label) => {
            const buttons = Array.from(document.querySelectorAll('button'));
            return buttons.some(el => {
                if (el.textContent?.trim() !== label)
                    return false;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0)
                    return false;
                const style = getComputedStyle(el);
                if (style.visibility === 'hidden' || style.display === 'none')
                    return false;
                if (el.hasAttribute('disabled'))
                    return false;
                if (style.pointerEvents === 'none')
                    return false;
                return true;
            });
        }, buttonText, { polling: 250 });
        const btn = page.getByRole('button', { name: buttonText, exact: true }).first();
        await (0, e2e_expect_1.e2eExpect)(btn).toBeVisible();
        await clickOrTellState(btn, buttonText, () => describeXverseExtensionState(page, page.context()));
        const transitioned = await page.waitForFunction((re) => !(new RegExp(re, 'i')).test(document.body.innerText || ''), sentinelGoneRegex.source, { timeout: XVERSE_TRANSITION_PROBE_MS, polling: 250 }).then(() => true).catch(() => false);
        if (transitioned)
            return;
    }
    throw new Error(`"${buttonText}" did not transition past "${sentinelGoneRegex}" after ${attempts} attempts`);
}
/**
 * Probe: how long the state probe waits for the page or the service worker to
 * answer one evaluate. A hung page or worker never answers, and the probe must
 * still report that rather than hang with it.
 */
const XVERSE_STATE_PROBE_MS = 5_000;
/** A value, or the name of why there is none: it did not answer in time, or it threw. */
async function answerWithin(work, ms) {
    let timer;
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ missing: `no answer in ${ms} ms` }), ms);
    });
    try {
        return await Promise.race([
            work().then((value) => ({ value }), (err) => ({ missing: `threw: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` })),
            timeout,
        ]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
    }
}
/**
 * One line on what an Xverse extension page and the extension's service
 * worker are doing: the page's URL and the start of its text, and for each
 * service worker whether it answers an evaluate. It tells a page that rendered
 * something the readiness check does not expect apart from an extension whose
 * worker no longer answers, which the readiness check alone cannot.
 */
async function describeXverseExtensionState(page, context, probeMs = XVERSE_STATE_PROBE_MS) {
    const text = await answerWithin(() => page.evaluate(() => document.body?.innerText ?? ''), probeMs);
    const shown = 'value' in text
        ? JSON.stringify(text.value.replace(/\s+/g, ' ').trim().slice(0, 160))
        : text.missing;
    const workers = context.serviceWorkers();
    const workerStates = await Promise.all(workers.map(async (w) => {
        const ping = await answerWithin(() => w.evaluate(() => 1), probeMs);
        return `${w.url()} ${'value' in ping ? 'answers' : ping.missing}`;
    }));
    return `page ${page.url()} text ${shown}; service workers (${workers.length}): ${workerStates.join(', ') || 'none'}`;
}
/**
 * Open an Xverse extension page and wait for it to hydrate, re-navigating
 * between attempts.
 *
 * A single `goto` plus a long timeout is the wrong shape here. When the
 * extension's service worker is slow to wake under load, the page renders a
 * shell that never hydrates, and no ceiling rescues it: the wait is not racing
 * a slow render, it is watching a dead page. Re-navigating re-triggers the
 * extension's bootstrap, which is what actually recovers it. Raising the
 * ceiling only makes the failure take longer to report: a single 60 s wait
 * still timed out under three concurrent regtest lanes.
 *
 * Each attempt gets a short window (`XVERSE_HYDRATE_PROBE_MS`), and a stuck
 * shell is retried rather than watched.
 */
async function gotoAndHydrate(page, url, ready, opts) {
    const attempts = opts.attempts ?? 4;
    const perAttemptMs = XVERSE_HYDRATE_PROBE_MS;
    let lastState = '';
    for (let attempt = 1; attempt <= attempts; attempt++) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        const hydrated = await page
            .waitForFunction(ready, undefined, { timeout: perAttemptMs, polling: 250 })
            .then(() => true)
            .catch(() => false);
        // Logged on success too, so a green run shows what a healthy state looks
        // like next to the one a red run records.
        lastState = await describeXverseExtensionState(page, page.context());
        if (hydrated) {
            // eslint-disable-next-line no-console
            console.log(`[xverse] ${opts.what} hydrated (attempt ${attempt}/${attempts}); ${lastState}`);
            return;
        }
        // eslint-disable-next-line no-console
        console.log(`[xverse] ${opts.what} did not hydrate in ${perAttemptMs} ms (attempt ${attempt}/${attempts}); ${lastState}; re-navigating`);
    }
    throw new Error(`Xverse ${opts.what} never hydrated after ${attempts} navigations of ${perAttemptMs} ms each (${url}). ` +
        `Last state: ${lastState}`);
}
/**
 * Clicks an onboarding button. A click that fails throws with what the page
 * showed then: a button can leave the DOM because the page went on by itself
 * or because it went blank, and Playwright's own error reads the same for both.
 * The state is logged for a click that worked too, so a red run has a green one
 * to compare with.
 */
async function clickOrTellState(button, label, describeState) {
    try {
        await button.click();
    }
    catch (err) {
        throw new Error(`Xverse "${label}" could not be clicked; ${await describeState()}`, { cause: err });
    }
    // eslint-disable-next-line no-console
    console.log(`[xverse] "${label}" clicked; ${await describeState()}`);
}
/** Drive Xverse onboarding from the BIP-39 test seed to a restored wallet. */
async function onboardXverse(context, extensionId, opts = {}) {
    const password = opts.password ?? wallet_test_vectors_1.PASSWORD_BY_WALLET.xverse;
    const mnemonic = opts.mnemonic ?? wallet_test_vectors_1.TEST_MNEMONIC;
    (0, e2e_expect_1.boundByE2eTimeout)(context);
    const page = await context.newPage();
    await gotoAndHydrate(page, `chrome-extension://${extensionId}/options.html`, () => {
        const t = (document.body.innerText || '').toLowerCase();
        return t.includes('restore') && t.includes('create');
    }, { what: 'onboarding page' });
    await page.getByText(/restore an existing wallet|restore.*wallet/i).first().click();
    await (0, e2e_expect_1.e2eExpect)(page.getByText(/legal/i).first()).toBeVisible();
    const dc = page.getByText(/authorize data collection/i).first();
    if (await (0, is_visible_within_1.isVisibleWithin)(dc, XVERSE_DATA_COLLECTION_PROBE_MS))
        await dc.click();
    await page.getByRole('button', { name: /^accept$/i }).first().click();
    const pws = page.locator('input[type="password"]');
    await (0, e2e_expect_1.e2eExpect)(pws.first()).toBeVisible();
    const pwCount = await pws.count();
    for (let i = 0; i < pwCount; i++)
        await pws.nth(i).fill(password);
    await page.getByRole('button', { name: /continue|next|confirm|done|create/i }).first().click();
    await (0, e2e_expect_1.e2eExpect)(page.getByText(/restore your wallet|what wallet are you importing/i).first()).toBeVisible();
    await page.getByText(/^xverse$/i).first().click();
    await (0, e2e_expect_1.e2eExpect)(page.getByText(/enter seed phrase/i).first()).toBeVisible();
    const seedInputs = page.locator('input[type="password"]');
    await (0, e2e_expect_1.e2eExpect)(seedInputs.first()).toBeVisible();
    await seedInputs.first().click();
    await seedInputs.first().pressSequentially(mnemonic, { delay: 25 });
    await page.getByRole('button', { name: /continue|next|restore|confirm|done/i }).first().click();
    const seen = new Set();
    for (;;) {
        const state = await nextPostMnemonicState(page);
        if (state === 'restored')
            break;
        if (seen.has(state))
            throw new Error(`stuck in post-mnemonic state: ${state}`);
        seen.add(state);
        if (state === 'picker') {
            await xverseRestorePickerWallet1(page).click();
            await clickAndAwaitTransition(page, 'Confirm', /select a wallet to restore|we found funds/i);
        }
        else if (state === 'address-type') {
            await clickAndAwaitTransition(page, 'Continue', /preferred address type/i);
        }
    }
}
/**
 * Dismiss the feature announcement Xverse may show on the first popup open
 * (the Spark, Xverse Cash or Starknet promo, each closed by "Not now"), so it
 * cannot sit over the settings screen the caller opens next. Returns whether
 * it was there. Clicked like a person would, then required to go away.
 */
async function dismissXversePromo(notNow) {
    if (!(await (0, is_visible_within_1.isVisibleWithin)(notNow, XVERSE_NOT_NOW_PROBE_MS)))
        return false;
    await notNow.click();
    await notNow.waitFor({ state: 'hidden' });
    return true;
}
/**
 * Whether Xverse's popup has settled on a screen: the home screen ("Account 1"),
 * a feature promo over it ("Not now", the Zest card), or the lock screen (its
 * password field). Runs in the page, so it reads only `document`.
 *
 * The lock screen counts. A context that onboarded in this run can still open
 * its popup locked, and a locked wallet loads nothing and never shows the home
 * screen, so a check that waits for home alone watches it until it gives up.
 */
function xversePopupSettled() {
    const t = (document.body.innerText || '').toLowerCase();
    return t.includes('account 1') || t.includes('not now') || t.includes('zest')
        || document.querySelector('input[type="password"]') !== null;
}
/** Switch a just-onboarded Xverse to Bitcoin Regtest (Testnet mode + Regtest). */
async function primeAndSwitchToRegtest(context, extensionId) {
    (0, e2e_expect_1.boundByE2eTimeout)(context);
    const primer = await context.newPage();
    await primer.setViewportSize({ width: 400, height: 800 });
    await gotoAndHydrate(primer, `chrome-extension://${extensionId}/popup.html`, xversePopupSettled, { what: 'popup' });
    // Unlock if the popup settled on the lock screen. Home is "Account 1" or a
    // promo over it, the other screens xversePopupSettled accepts.
    const password = primer.locator('input[type="password"]').first();
    const notNow = primer.getByText('Not now', { exact: true }).first();
    const home = primer.getByText('Account 1', { exact: true }).first()
        .or(notNow)
        .or(primer.getByText(/zest/i).first());
    await (0, xverse_popup_1.unlockXverseControls)({
        password,
        unlock: primer.getByRole('button', { name: /^unlock$/i }).first(),
        home,
        settled: password.or(home),
    }, wallet_test_vectors_1.PASSWORD_BY_WALLET.xverse);
    await dismissXversePromo(notNow);
    await primer.goto(`chrome-extension://${extensionId}/popup.html#/settings/change-network`, { waitUntil: 'domcontentloaded' });
    await primer.waitForFunction(() => /testnet mode/i.test(document.body.innerText || ''));
    // Toggle Testnet mode via a DOM-relative locator (no coordinate clicks —
    // E2E_BEST_PRACTICES). Scope the switch to the settings row that holds the
    // "Testnet mode" label so we never flip an unrelated control; fall back to the
    // single switch on the change-network page if the row scoping finds none.
    const rowSwitch = primer
        .getByText('Testnet mode', { exact: true })
        .locator('xpath=ancestor-or-self::*[.//*[@role="switch"] or .//*[@role="checkbox"] or .//input[@type="checkbox"]][1]')
        .locator('[role="switch"], [role="checkbox"], input[type="checkbox"]')
        .first();
    const pageSwitch = primer.locator('[role="switch"], [role="checkbox"], input[type="checkbox"]').first();
    const testnetToggle = (await rowSwitch.count()) > 0 ? rowSwitch : pageSwitch;
    await (0, e2e_expect_1.e2eExpect)(testnetToggle).toBeVisible();
    await testnetToggle.click();
    await primer.waitForFunction(() => {
        const txt = document.body.innerText || '';
        return /testnet/i.test(txt) && /BITCOIN[\s\S]{0,80}testnet/i.test(txt);
    }, undefined, { polling: 250 });
    await primer.getByText('Regtest', { exact: true }).first().click();
    // Verify the switch actually took. A failed network switch must surface HERE,
    // not downstream as a mystery zero-balance — throw a clear error if the popup
    // never reflects BITCOIN → Regtest.
    await primer.waitForFunction(() => /BITCOIN[\s\S]{0,40}\bRegtest\b/.test(document.body.innerText || ''), undefined, { polling: 250 }).catch(() => {
        throw new Error('Xverse Regtest switch not verified: popup never showed BITCOIN → Regtest');
    });
}
/**
 * Override the built-in Regtest network's server so Xverse asks our local
 * esplora instead of the default sBTC mempool. Xverse stores networks in
 * chrome.storage.local under `persistentStore::networks` as JSON. `electrsApiUrl`
 * is Xverse's own name for the field, whichever server answers there: under any
 * other name it keeps asking the default and its signing window never opens.
 */
async function overrideRegtestEsploraUrl(context, extensionId, esploraUrl) {
    (0, e2e_expect_1.boundByE2eTimeout)(context);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async ([key, url]) => {
        const c = window.chrome;
        const current = await new Promise(r => c.storage.local.get(key, r));
        const raw = current[key];
        if (!raw)
            throw new Error(`${key} not in chrome.storage.local`);
        const parsed = JSON.parse(raw);
        const target = parsed.value.configurations.find(cfg => cfg.id === 'bitcoin-regtest');
        if (!target)
            throw new Error('bitcoin-regtest not in configurations');
        if (typeof target.electrsApiUrl !== 'string')
            throw new Error('bitcoin-regtest has no electrsApiUrl');
        target.electrsApiUrl = url;
        await new Promise(r => c.storage.local.set({ [key]: JSON.stringify(parsed) }, r));
    }, ['persistentStore::networks', esploraUrl]);
    await page.close();
}
//# sourceMappingURL=onboard-xverse.js.map