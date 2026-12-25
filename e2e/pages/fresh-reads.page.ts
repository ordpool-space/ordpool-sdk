/** Every read of `SERVER_CALLS` over the page's own `fetch`, by the name the table gives it; bundled by `fresh-reads.spec.ts`. */
import { firstValueFrom } from 'rxjs';

import { fetchCat21Status, fetchLatestCatNumbers } from '../../src/cat21-mint/cat21-api.fetch';
import { Cat21ApiService } from '../../src/cat21-mint/cat21-api.service';
import { Cat21Service } from '../../src/cat21-mint/cat21.service';
import { lookupRuneEtching } from '../../src/cat21-mint/rune-etching';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { lookupCatRecord } from '../../src/cat21-ord/cat-number';
import { cat21OrdFetchReader, getCatsAtOutput } from '../../src/cat21-ord/cats-at-output';
import { readPayingCoins } from '../../src/cat21-core/coin-details';
import { inspectCatUtxoViaOrd, readOutspend } from '../../src/cat21-ord/inspect-cat-utxo';
import { esploraHistoryNode } from '../../src/history/esplora-history-node';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { checkInscriptionsExist } from '../../src/inscribe/inscription-existence';
import { batchParentFromInscriptionId } from '../../src/inscribe/parent-resolve';
import { findRareSatsInOutputs } from '../../src/inscribe/sat-picker';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import type { Network } from '../../src/network';
import { catsAtAddress } from '../../src/wallet/xpub/cats-at-address';
import { classifyOutpoint } from '../../src/wallet/xpub/classify-outpoint';
import { makeWatchOnlyProbe } from '../../src/wallet/xpub/make-watch-only-probe';

export const TXID = 'ab'.repeat(32);
const INSCRIPTION_ID = `${TXID}i0`;
const COIN = `${TXID}:0`;
const ADDRESS = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';

export function reads(api: string): Record<string, () => Promise<unknown>> {
  const electrs = `${api}/electrs`;
  const urls = { ordApiUrl: `${api}/ord`, cat21OrdApiUrl: `${api}/cat21-ord`, contentScan: SCAN_WITHOUT_PALINDROMES };
  const config = { ...urls, mempoolApiUrl: electrs, cat21ApiUrl: `${api}/cat21-indexer` };
  const service = new Cat21Service(config, 'regtest' as Network);
  const indexer = new Cat21ApiService(config);
  const node = esploraHistoryNode([electrs]);
  return {
    'Cat21Service.getUtxos': () => firstValueFrom(service.getUtxos(ADDRESS)),
    'Cat21Service.getTransactionHex': () => firstValueFrom(service.getTransactionHex(TXID)),
    'Cat21Service.pendingMints$': () => firstValueFrom(service.pendingMints$([ADDRESS])),
    'Cat21Service.recommendedFees$': () => firstValueFrom(new Cat21Service({ ...config, mempoolApiUrl: `${api}/mempool-backend` }, 'regtest' as Network).recommendedFees$),
    'makeWatchOnlyProbe': () => makeWatchOnlyProbe({ ...urls, esploraApiUrl: electrs })(ADDRESS),
    'readOutspendStatus, readOutspend': () => readOutspend(electrs, COIN),
    'esploraTxStatus': () => esploraTxStatus([electrs])(TXID),
    'esploraHistoryNode.spenderOf': () => node.spenderOf(COIN),
    'esploraHistoryNode.txHex': () => node.txHex(TXID),
    'esploraHistoryNode.blockHeightOf': () => node.blockHeightOf(TXID),
    'esploraHistoryNode.tipHeight': () => node.tipHeight(),
    'UtxoContentScanner': () => new UtxoContentScanner(config).classify(COIN),
    'classifyOutpoint': () => classifyOutpoint(COIN, urls),
    'findRareSatsInOutputs': () => findRareSatsInOutputs([{ txid: TXID, vout: 0 }], { ordBaseUrl: urls.ordApiUrl, scan: { classify: async () => 'clean' } } as unknown as Parameters<typeof findRareSatsInOutputs>[1]),
    'checkInscriptionsExist': () => checkInscriptionsExist([INSCRIPTION_ID], { ordBaseUrl: urls.ordApiUrl }),
    'batchParentFromInscriptionId': () => batchParentFromInscriptionId(INSCRIPTION_ID, { ordBaseUrl: urls.ordApiUrl } as Parameters<typeof batchParentFromInscriptionId>[1]),
    'getCatsAtOutput': () => getCatsAtOutput(cat21OrdFetchReader(urls.cat21OrdApiUrl), TXID, 0),
    'inspectCatUtxoViaOrd': () => inspectCatUtxoViaOrd(COIN, { ...urls, esploraApiUrl: electrs }),
    'lookupCatRecord, lookupCatNumber': () => lookupCatRecord(urls.cat21OrdApiUrl, TXID as Parameters<typeof lookupCatRecord>[1]),
    'catsAtAddress, addressHoldsCat': () => catsAtAddress(ADDRESS, urls),
    'lookupRuneEtching, resolveRuneEtchingTxid': () => lookupRuneEtching('UNCOMMON•GOODS', { ordBaseUrl: urls.ordApiUrl }),
    'Cat21ApiService.getStatus': () => firstValueFrom(indexer.getStatus()),
    'Cat21ApiService.getLatestCatNumbers': () => firstValueFrom(indexer.getLatestCatNumbers(48)),
    'fetchCat21Status': () => fetchCat21Status(config.cat21ApiUrl),
    'fetchLatestCatNumbers': () => fetchLatestCatNumbers(config.cat21ApiUrl, 48),
  };
}

/** The coins of a legacy address as an action lists them, read by one service that lives as long as the page. */
export function coinList(api: string, paymentAddress: string): () => Promise<Array<string | null>> {
  const service = new Cat21Service({ mempoolApiUrl: `${api}/electrs`, cat21ApiUrl: api, ordApiUrl: api, cat21OrdApiUrl: api, contentScan: SCAN_WITHOUT_PALINDROMES }, 'regtest' as Network);
  const port = { spendableUtxos: (address: string) => firstValueFrom(service.getUtxos(address)) };
  return async () => (await readPayingCoins(port, { paymentAddress, network: 'regtest' as Network })).map((coin) => coin.landingRefusal?.code ?? null);
}

Object.assign(window, { reads, coinList });
