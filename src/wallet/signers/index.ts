import { KnownOrdinalWalletType, WalletSigner } from '../wallet.service.types.js';
import { albySigner } from './alby.signer.js';
import { onlyAskedTransactions } from './asked-transaction.js';
import { binanceSigner } from './binance.signer.js';
import { cat21walletSigner } from './cat21wallet.signer.js';
import { leatherSigner } from './leather.signer.js';
import { okxSigner } from './okx.signer.js';
import { phantomSigner } from './phantom.signer.js';
import { psbtExportSigner } from './psbt-export.signer.js';
import { unisatSigner } from './unisat.signer.js';
import { wizzSigner } from './wizz.signer.js';
import { xverseSigner } from './xverse.signer.js';


/**
 * Sign-side wallet roster. Per CLAUDE.md "Ship every signer we
 * have code for": every WalletSigner file in this directory is
 * registered here. No second-gate filtering on top of
 * detect-by-signature.
 *
 * The wallet picker surfaces a wallet IF `window.<wallet>` is
 * present at runtime. If a user reaches the signer call, detect
 * already said yes. The registry's only job is to provide the
 * call shape — Pipeline B evidence about whether a particular
 * shipped binary honours that shape lives in skip-comments on
 * the e2e specs and docstrings on the signer files, NOT here.
 *
 * Known runtime caveats (see each signer file for details):
 *   - phantom: current desktop binary ships btc.js dormant
 *     (v26.x), so detect returns false on desktop and the
 *     signer isn't reached. Phantom mobile in-app browser is
 *     documented to expose `window.phantom.bitcoin`; signer is
 *     ready for that case automatically.
 *   - alby: signPsbt delegates to whatever on-chain backend the
 *     user wired (Alby Hub / Mutiny / …). Users without one
 *     get a runtime error from the wallet.
 *
 * `psbtExportSigner` is the universal watch-only signer (Sparrow,
 * Electrum, Coldcard, Ledger, Trezor, …). It covers any wallet
 * that speaks PSBT but doesn't inject JS into the browser.
 *
 * Read roster lives in `connectors/` and uses the same one-rule
 * gating (detect-by-signature).
 */
export const walletSigners: readonly WalletSigner[] = [
  cat21walletSigner,
  xverseSigner,
  leatherSigner,
  unisatSigner,
  okxSigner,
  wizzSigner,
  phantomSigner,
  albySigner,
  binanceSigner,
  psbtExportSigner,
];

const checkedSigners = walletSigners.map(onlyAskedTransactions);

/**
 * Returns the signer for the given wallet type, or `undefined` if
 * no matching signer is registered. It hands on only the transaction the
 * wallet was asked to sign (`onlyAskedTransactions`). Callers that need a hard
 * guarantee should look up via {@link findSignerOrThrow}.
 */
export function findSigner(type: KnownOrdinalWalletType): WalletSigner | undefined {
  return checkedSigners.find(s => s.providerId === type);
}

export function findSignerOrThrow(type: KnownOrdinalWalletType): WalletSigner {
  const signer = findSigner(type);
  if (!signer) {
    throw new Error(`No signer registered for wallet type: ${type as string}`);
  }
  return signer;
}

export { albySigner } from './alby.signer.js';
export { binanceSigner } from './binance.signer.js';
export { cat21walletSigner } from './cat21wallet.signer.js';
export { leatherSigner } from './leather.signer.js';
export { okxSigner } from './okx.signer.js';
export { phantomSigner } from './phantom.signer.js';
export { psbtExportSigner } from './psbt-export.signer.js';
export { unisatSigner } from './unisat.signer.js';
export { wizzSigner } from './wizz.signer.js';
export { xverseSigner } from './xverse.signer.js';
