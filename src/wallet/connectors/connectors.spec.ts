import { describe, expect, it } from '@jest/globals';

import { KnownOrdinalWallets } from '../known-ordinal-wallets.js';
import { detectInstalledWallets, walletConnectors } from './index.js';

/** A CAT-21 wallet provider as the extension injects it: the marker and the `request` entry point connect calls. */
const CAT21_PROVIDER = { isCat21: true, request: async () => undefined };


describe('walletConnectors registry', () => {

  it('lists CAT-21 wallet first (our own wallet), then Xverse + the rest in detection order', () => {
    expect(walletConnectors.map(c => c.providerId)).toEqual(['cat21wallet', 'xverse', 'leather', 'unisat', 'wizz', 'okx', 'phantom', 'alby', 'binance']);
  });

  it('includes Binance in the registry, detect-gated: no released binary ships the .bitcoin sub-provider yet, so detect returns false today and it auto-activates when Binance exposes the surface', () => {
    expect(walletConnectors.map(c => c.providerId)).toContain('binance');
  });

  it('marks every wallet as signing-supported at the SDK level (runtime detect-by-signature gates surface visibility — see CLAUDE.md "Ship every signer we have code for")', () => {
    expect(walletConnectors.every(c => c.signingSupported)).toBe(true);
  });
});


describe('detectInstalledWallets', () => {

  it('returns all nine as not-installed when window is undefined', () => {
    const { installedWallets, notInstalledWallets } = detectInstalledWallets(undefined);
    expect(installedWallets).toEqual([]);
    expect(notInstalledWallets).toEqual([
      KnownOrdinalWallets.cat21wallet,
      KnownOrdinalWallets.xverse,
      KnownOrdinalWallets.leather,
      KnownOrdinalWallets.unisat,
      KnownOrdinalWallets.wizz,
      KnownOrdinalWallets.okx,
      KnownOrdinalWallets.phantom,
      KnownOrdinalWallets.alby,
      KnownOrdinalWallets.binance,
    ]);
  });

  it('returns all nine as installed when every extension is present', () => {
    const win = { Cat21Provider: CAT21_PROVIDER, XverseProviders: {}, LeatherProvider: {}, unisat: {}, wizz: {}, okxwallet: { bitcoin: {} }, phantom: { bitcoin: {} }, alby: {}, binancew3w: { bitcoin: {} } };
    const { installedWallets, notInstalledWallets } = detectInstalledWallets(win);
    expect(installedWallets).toEqual([
      KnownOrdinalWallets.cat21wallet,
      KnownOrdinalWallets.xverse,
      KnownOrdinalWallets.leather,
      KnownOrdinalWallets.unisat,
      KnownOrdinalWallets.wizz,
      KnownOrdinalWallets.okx,
      KnownOrdinalWallets.phantom,
      KnownOrdinalWallets.alby,
      KnownOrdinalWallets.binance,
    ]);
    expect(notInstalledWallets).toEqual([]);
  });

  it('partitions correctly when only some are installed', () => {
    const win = { XverseProviders: {}, unisat: {} };
    const { installedWallets, notInstalledWallets } = detectInstalledWallets(win);
    expect(installedWallets).toEqual([KnownOrdinalWallets.xverse, KnownOrdinalWallets.unisat]);
    expect(notInstalledWallets).toEqual([
      KnownOrdinalWallets.cat21wallet,
      KnownOrdinalWallets.leather,
      KnownOrdinalWallets.wizz,
      KnownOrdinalWallets.okx,
      KnownOrdinalWallets.phantom,
      KnownOrdinalWallets.alby,
      KnownOrdinalWallets.binance,
    ]);
  });

  it('keeps a stable detection order matching walletConnectors', () => {
    const { installedWallets } = detectInstalledWallets({ unisat: {}, LeatherProvider: {}, XverseProviders: {}, wizz: {}, okxwallet: { bitcoin: {} }, phantom: { bitcoin: {} }, alby: {}, binancew3w: { bitcoin: {} }, Cat21Provider: CAT21_PROVIDER });
    expect(installedWallets.map(w => w.label)).toEqual([
      KnownOrdinalWallets.cat21wallet.label,
      KnownOrdinalWallets.xverse.label,
      KnownOrdinalWallets.leather.label,
      KnownOrdinalWallets.unisat.label,
      KnownOrdinalWallets.wizz.label,
      KnownOrdinalWallets.okx.label,
      KnownOrdinalWallets.phantom.label,
      KnownOrdinalWallets.alby.label,
      KnownOrdinalWallets.binance.label,
    ]);
  });

  it('does not list Alby for window.webln alone: every Lightning wallet injects it, and connect calls window.alby', () => {
    expect(detectInstalledWallets({ webln: {} }).installedWallets).toEqual([]);
    expect(detectInstalledWallets({ alby: {}, webln: {} }).installedWallets).toEqual([KnownOrdinalWallets.alby]);
  });

  it('requires window.phantom.bitcoin (BTC sub-provider) — bare phantom without it is NOT considered installed', () => {
    const { installedWallets: notForBtc } = detectInstalledWallets({ phantom: {} });
    expect(notForBtc).toEqual([]);
    const { installedWallets: forBtc } = detectInstalledWallets({ phantom: { bitcoin: {} } });
    expect(forBtc).toEqual([KnownOrdinalWallets.phantom]);
  });

  it('detects Wizz via the legacy window.atom binding (formerly Atom Wallet)', () => {
    const { installedWallets } = detectInstalledWallets({ atom: {} });
    expect(installedWallets).toEqual([KnownOrdinalWallets.wizz]);
  });

  it('requires window.okxwallet.bitcoin (the BTC sub-provider) — bare okxwallet without it is NOT considered installed', () => {
    // OKX is multi-chain; users may have it installed but without
    // the BTC plugin enabled. Distinguish from "OKX active for BTC".
    const { installedWallets: notForBtc } = detectInstalledWallets({ okxwallet: {} });
    expect(notForBtc).toEqual([]);
    const { installedWallets: forBtc } = detectInstalledWallets({ okxwallet: { bitcoin: {} } });
    expect(forBtc).toEqual([KnownOrdinalWallets.okx]);
  });

  it('surfaces Binance when window.binancew3w.bitcoin is present, and NOT when the .bitcoin sub-provider is absent (detect-gated auto-activation)', () => {
    const { installedWallets: withBtc } = detectInstalledWallets({ binancew3w: { bitcoin: {} } });
    expect(withBtc).toEqual([KnownOrdinalWallets.binance]);
    // The shipped binary injects binancew3w without a .bitcoin sub-provider.
    const { installedWallets: noBtc } = detectInstalledWallets({ binancew3w: { wallet: {} } });
    expect(noBtc).toEqual([]);
  });

  it('does not list Leather for the pre-rebrand HiroWalletProvider alone: connect and sign call window.LeatherProvider', () => {
    expect(detectInstalledWallets({ HiroWalletProvider: {} }).installedWallets).toEqual([]);
    expect(detectInstalledWallets({ LeatherProvider: {}, HiroWalletProvider: {} }).installedWallets)
      .toEqual([KnownOrdinalWallets.leather]);
  });

  it('does not list UniSat for Binance\'s window.unisat proxy (isBinance); Binance is listed by its own connector', () => {
    expect(detectInstalledWallets({ unisat: { isBinance: true }, binancew3w: { bitcoin: {} } }).installedWallets)
      .toEqual([KnownOrdinalWallets.binance]);
    expect(detectInstalledWallets({ unisat: {} }).installedWallets).toEqual([KnownOrdinalWallets.unisat]);
  });

  it('detects CAT-21 wallet via window.Cat21Provider.isCat21', () => {
    const { installedWallets } = detectInstalledWallets({ Cat21Provider: CAT21_PROVIDER });
    expect(installedWallets).toEqual([KnownOrdinalWallets.cat21wallet]);
  });

  // WBIP004: an entry's `id` is the provider's path on the window; the entry
  // carries no provider of its own (fetched/wbip004.txt:74-78).
  it('resolves a WBIP004 btc_providers entry through window[id], and lists nothing for an entry whose window[id] is not a CAT-21 provider', () => {
    const entry = { id: 'Cat21Provider', name: 'CAT-21 wallet' };
    expect(detectInstalledWallets({ btc_providers: [entry] }).installedWallets).toEqual([]);
    expect(detectInstalledWallets({ btc_providers: [entry], Cat21Provider: { request: async () => undefined } }).installedWallets).toEqual([]);
    expect(detectInstalledWallets({ btc_providers: [entry], Cat21Provider: CAT21_PROVIDER }).installedWallets)
      .toEqual([KnownOrdinalWallets.cat21wallet]);
  });

  it('rejects window.Cat21Provider without isCat21 (an unrelated extension squatted the slot — without the marker we must not trust it)', () => {
    const { installedWallets } = detectInstalledWallets({ Cat21Provider: {} });
    expect(installedWallets).toEqual([]);
  });

  it('shows CAT-21 wallet via the canonical Cat21Provider slot even when the wallet has ALSO politely backfilled LeatherProvider (no real Leather installed) — never doubled up', () => {
    // CAT-21 wallet always populates window.Cat21Provider AND
    // backfills window.LeatherProvider when real Leather isn't
    // installed (politeness model). The backfilled LeatherProvider
    // carries isCat21:true; isLeatherInstalled filters those out so
    // we never surface CAT-21 wallet twice in the picker.
    const provider = { ...CAT21_PROVIDER, isLeather: true };
    const { installedWallets } = detectInstalledWallets({
      Cat21Provider: provider,
      LeatherProvider: provider,
    });
    expect(installedWallets).toEqual([KnownOrdinalWallets.cat21wallet]);
  });

  it('shows BOTH CAT-21 wallet and real Leather when both are co-installed (real Leather keeps its LeatherProvider slot per the politeness model)', () => {
    const { installedWallets } = detectInstalledWallets({
      Cat21Provider: { ...CAT21_PROVIDER, isLeather: true },
      // Real Leather — no isCat21 marker.
      LeatherProvider: {},
    });
    expect(installedWallets).toEqual([
      KnownOrdinalWallets.cat21wallet,
      KnownOrdinalWallets.leather,
    ]);
  });

  it('walks a caller-supplied connector list (for tests with stub rosters)', () => {
    // Pick Xverse explicitly so the test is stable even when the
    // roster head changes (CAT-21 wallet leads as of iter 119).
    const stubConnectors = walletConnectors.filter(c => c.providerId === 'xverse');
    const { installedWallets, notInstalledWallets } = detectInstalledWallets(
      { XverseProviders: {} },
      stubConnectors,
    );
    expect(installedWallets).toEqual([KnownOrdinalWallets.xverse]);
    expect(notInstalledWallets).toEqual([]);
  });
});
