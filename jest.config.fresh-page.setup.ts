import { afterEach } from '@jest/globals';

import { forgetOwnSpendsForTests } from './src/cat21-core/own-spends';

/**
 * Every test is a page of its own. The list of coins this page has spent lives
 * as long as the loaded module, which is a whole spec file here, so a test that
 * sends would take its coin away from the next one.
 */
afterEach(() => forgetOwnSpendsForTests());
