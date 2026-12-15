/**
 * Runs before every regtest and chain spec file (`setupFilesAfterEnv` in
 * `e2e/jest.config.regtest.js`): the coins an earlier spec parked an asset
 * on are locked in the shared funding wallet before this file funds
 * anything from it. See `lockFundingWalletAssetCoins`.
 */
import { beforeAll } from '@jest/globals';

import { lockFundingWalletAssetCoins } from './regtest-helpers';

beforeAll(async () => {
  await lockFundingWalletAssetCoins();
});
