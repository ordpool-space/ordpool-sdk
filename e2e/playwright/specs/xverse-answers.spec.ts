/**
 * @test-kind e2e
 * Real:   the published Xverse extension, bitcoind, the chosen Esplora server, one coin on each address, the person's clicks in Xverse's windows
 * Faked:  nothing
 * Proves: the extension answers every raw provider call, granted and declined, as XVERSE_ANSWERS holds it. The replica of the
 *         phone app is held to the same table (`e2e/pages/xverse-app.spec.ts`), so it cannot drift away from the extension.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { firstValueFrom, from } from 'rxjs';

import { createRequestSpacing } from '../../../src/wallet/signers/request-spacing';
import { harnessUrl, mineBlocks, rpc, waitForEsploraSync, waitForUtxoAt } from '../../regtest/regtest-helpers';
import { clickApprovalAndRequireClose, approvalGate, waitForApprovalPopup } from '../approval-popup';
import { SEED_USER_DATA_DIR } from '../global-setup';
import { launchWalletContext } from '../launch-wallet-context';
import { XVERSE_ANSWERS, readXverseAnswers, type XversePerson } from '../xverse-answers';
import { installXverseOfflineRoutes } from '../xverse-offline-routes';
import { approveXverseConnect, approveXverseSignPopup, declineXversePopup, unlockXverse } from '../xverse-popup';

const EXT_PATH = path.resolve(__dirname, '../../extensions/xverse');
const APPROVE_MESSAGE = /^(sign message|sign|confirm|approve)$/i;

let context: BrowserContext;
let extensionId: string;

test.beforeAll(async () => {
  const workingDir = `${SEED_USER_DATA_DIR}.answers-${process.pid}-${Date.now()}`;
  fs.cpSync(SEED_USER_DATA_DIR, workingDir, { recursive: true });
  for (const stale of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.rmSync(path.join(workingDir, stale), { force: true });
  context = await launchWalletContext({ wallet: 'xverse', extensionPath: EXT_PATH, userDataDir: workingDir });
  await installXverseOfflineRoutes(context);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];
});
test.afterAll(async () => { await context?.close(); });

/** Clicks through the window of one request, the way a person does. */
const spaced = createRequestSpacing();
const person: XversePerson = (ask, prompt, decision) => firstValueFrom(spaced(() => from((async () => {
  const knownPages = new Set(context.pages());
  const label = `Xverse ${prompt} window`;
  if (prompt === 'connect' && decision === 'approve') return approveXverseConnect(context, ask);
  const answer = ask();
  if (decision === 'decline') await declineXversePopup({ context, knownPages, label });
  else if (prompt === 'transaction') await approveXverseSignPopup({ context, knownPages, label });
  else {
    const sign = (p: Page) => p.getByRole('button', { name: APPROVE_MESSAGE }).first();
    const popup = await waitForApprovalPopup({ context, knownPages, isApproval: approvalGate({ url: /^chrome-extension:\/\//, control: sign }) });
    await clickApprovalAndRequireClose(sign(popup), popup, { label });
  }
  return answer;
})())));

test('Xverse answers what XVERSE_ANSWERS holds, granted and declined', async () => {
  await unlockXverse(context, extensionId);
  const page = await context.newPage();
  await page.goto(harnessUrl(), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => 'XverseProviders' in window);

  const answers = await readXverseAnswers(page, person, async ({ payment, ordinals }) => {
    rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', payment, '0.0005');
    rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', ordinals, '0.00003');
    await waitForEsploraSync(mineBlocks(1));
    return { payment: await waitForUtxoAt(payment, 50_000), ordinals: await waitForUtxoAt(ordinals, 3_000) };
  });
  console.log(`[xverse-answers] ${JSON.stringify(answers)}`);
  expect(answers).toEqual(XVERSE_ANSWERS);
});
