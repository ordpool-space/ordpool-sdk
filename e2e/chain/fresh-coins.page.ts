/** The SDK's own read of an address' coins over the page's fetch; bundled by `fresh-coins.chain.spec.ts`. */
import { firstValueFrom } from 'rxjs';

import { Cat21Service } from '../../src/cat21-mint/cat21.service';
import type { Network } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';

export const coinsAt = (origin: string) => {
  const config = { mempoolApiUrl: origin, cat21ApiUrl: origin, ordApiUrl: origin, cat21OrdApiUrl: origin, contentScan: SCAN_WITHOUT_PALINDROMES };
  const service = new Cat21Service(config, 'regtest' as Network);
  return async (address: string) => (await firstValueFrom(service.getUtxos(address))).map((u) => ({ txid: u.txid, value: u.value }));
};

Object.assign(window, { coinsAt });
