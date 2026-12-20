import type { ContentScanSetting } from './content-scan-setting.js';

/**
 * Runtime config the cat21-mint services need. The consumer passes it
 * to `new Cat21Service(config, network)` / `new Cat21ApiService(config)`
 * / `new UtxoContentScanner(config)`; the SDK doesn't know about
 * specific environments.
 *
 * - `mempoolApiUrl`: base URL of the mempool-style backend, WITHOUT /api
 *   (`https://api.ordpool.space`): every reader appends `/api/...` itself
 *   (utxo lookups, raw-tx fetch, broadcast, fees, the outspend read). The
 *   network the URL points at must match `bitcoinNetwork`; the consumer
 *   picks both.
 * - `cat21ApiUrl` — base URL of the cat21-indexer REST API
 *   (status, cats list). Same rule — match the URL to
 *   `bitcoinNetwork`.
 * - `ordApiUrl` — base URL of an ord JSON API (typically our ord
 *   instance at `ord.ordpool.space`). Used by `UtxoContentScanner`
 *   to detect inscriptions + runes per outpoint before the user
 *   mints with that UTXO.
 * - `cat21OrdApiUrl` — base URL of cat21-ord (typically
 *   `ord.cat21.space`). Same scanner uses it to detect CAT-21 cats
 *   per outpoint.
 * - `contentScan` — the network those ords index and, on a test network,
 *   whether rare palindrome sats count (`ContentScanSetting`). Required: on
 *   mainnet the check is always on.
 */
export interface Cat21SdkConfig {
  mempoolApiUrl: string;
  cat21ApiUrl: string;
  ordApiUrl: string;
  cat21OrdApiUrl: string;
  contentScan: ContentScanSetting;
}
