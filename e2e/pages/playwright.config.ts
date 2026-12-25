import { defineConfig } from '@playwright/test';
import * as path from 'node:path';

import { E2E_TIMEOUT_ENV } from '../e2e-timeout';

/** The per-wait bound, as in `e2e/playwright/playwright.config.ts`. */
const WAIT_TIMEOUT_MS = 30_000;
process.env[E2E_TIMEOUT_ENV] = String(WAIT_TIMEOUT_MS);

/** Specs that need real browser pages and nothing else: no wallet, no node, no server. */
export default defineConfig({
  testDir: __dirname,
  workers: 1,
  retries: 0,
  timeout: 2 * WAIT_TIMEOUT_MS,
  expect: { timeout: WAIT_TIMEOUT_MS },
  use: { actionTimeout: WAIT_TIMEOUT_MS, navigationTimeout: WAIT_TIMEOUT_MS, trace: 'retain-on-failure' },
  outputDir: path.resolve(__dirname, '../../test-results/pages'),
  reporter: 'list',
});
