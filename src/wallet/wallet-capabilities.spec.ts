import { describe, expect, it } from '@jest/globals';

import { KnownOrdinalWalletType } from './wallet.service.types.js';
import { KnownOrdinalWallets } from './known-ordinal-wallets.js';
import { walletSigners } from './signers/index.js';
import {
  WALLET_MATRIX,
  WalletCapability,
  WalletPlatform,
  CapabilitySupport,
  capabilityOf,
  supportsCapability,
  walletsSupporting,
  walletsForPlatform,
  walletMatrixEntry,
  walletActionNotice,
  walletCustodyCaveat,
  usesSingleAddress,
  SINGLE_ADDRESS_CAVEAT,
  singleAddressCaveat,
  SINGLE_ADDRESS_PILL_LABEL,
  singleAddressPillAccessibleName,
} from './wallet-capabilities.js';

const ids = (entries: readonly { wallet: KnownOrdinalWalletType }[]): KnownOrdinalWalletType[] =>
  entries.map(e => e.wallet).sort();

describe('WALLET_MATRIX / signer registry consistency', () => {
  it('has exactly one matrix row per shipped signer (no drift in either direction)', () => {
    const matrixWallets = WALLET_MATRIX.map(e => e.wallet).sort();
    const signerWallets = walletSigners.map(s => s.providerId).sort();
    expect(matrixWallets).toEqual(signerWallets);
  });

  it('lists all ten wallets exactly once', () => {
    expect(ids(WALLET_MATRIX)).toEqual([
      KnownOrdinalWalletType.alby,
      KnownOrdinalWalletType.binance,
      KnownOrdinalWalletType.cat21wallet,
      KnownOrdinalWalletType.leather,
      KnownOrdinalWalletType.okx,
      KnownOrdinalWalletType.phantom,
      KnownOrdinalWalletType.unisat,
      KnownOrdinalWalletType.wizz,
      KnownOrdinalWalletType.xpub,
      KnownOrdinalWalletType.xverse,
    ]);
  });
});

describe('the matrix is the only authority on where a wallet is reachable', () => {
  // This replaces a spec that asserted a `hiddenFromPicker` flag never
  // disagreed with the matrix. The flag said exactly "not reachable on
  // Desktop", which the matrix already states, so it was a second copy of
  // one fact and the spec existed only to police the copy. The flag is
  // gone and wallet.service derives the same set from the matrix, which is
  // what these pin instead.
  it('names the wallets a desktop detection stream must drop, and they are the non-Desktop ones', () => {
    const desktop = walletsForPlatform(WalletPlatform.Desktop).map(e => e.wallet);
    const dropped = WALLET_MATRIX
      .filter(e => !e.platforms.includes(WalletPlatform.Desktop))
      .map(e => e.wallet);

    // Positive assertion on the actual membership, not a property that
    // holds for any partition: these two wallets ship no working Bitcoin
    // provider in their DESKTOP binary.
    expect(dropped).toEqual([KnownOrdinalWalletType.phantom, KnownOrdinalWalletType.binance]);
    expect(desktop).not.toContain(KnownOrdinalWalletType.phantom);
    expect(desktop).not.toContain(KnownOrdinalWalletType.binance);
    expect(desktop).toContain(KnownOrdinalWalletType.leather);
  });

  it('every wallet is reachable on at least one platform, or it could never be used', () => {
    for (const entry of WALLET_MATRIX) {
      expect(entry.platforms.length).toBeGreaterThan(0);
    }
  });
});

describe('capabilityOf', () => {
  it('cat21wallet mint is Proven', () => {
    expect(capabilityOf(KnownOrdinalWalletType.cat21wallet, WalletCapability.Cat21Mint).support)
      .toBe(CapabilitySupport.Proven);
  });

  it('OKX parent-child is Proven (regtest child roundtrip signs the reveal parent input)', () => {
    expect(capabilityOf(KnownOrdinalWalletType.okx, WalletCapability.InscriptionParentChild).support)
      .toBe(CapabilitySupport.Proven);
  });

  it('UniSat and Wizz parent-child are Proven but carry the active-Taproot-address caveat', () => {
    for (const w of [KnownOrdinalWalletType.unisat, KnownOrdinalWalletType.wizz]) {
      const status = capabilityOf(w, WalletCapability.InscriptionParentChild);
      expect(status.support).toBe(CapabilitySupport.Proven);
      expect(status.caveat).toMatch(/Taproot/);
    }
  });

  it('is a total function: an unknown wallet resolves to Unsupported', () => {
    expect(capabilityOf('made-up-wallet' as KnownOrdinalWalletType, WalletCapability.Cat21Mint).support)
      .toBe(CapabilitySupport.Unsupported);
  });
});

describe('supportsCapability (platform-aware)', () => {
  it('Phantom mint is false on desktop, true on mobile (desktop provider dormant)', () => {
    expect(supportsCapability(KnownOrdinalWalletType.phantom, WalletCapability.Cat21Mint, WalletPlatform.Desktop))
      .toBe(false);
    expect(supportsCapability(KnownOrdinalWalletType.phantom, WalletCapability.Cat21Mint, WalletPlatform.Mobile))
      .toBe(true);
  });

  it('OKX parent-child is true (proven on regtest)', () => {
    expect(supportsCapability(KnownOrdinalWalletType.okx, WalletCapability.InscriptionParentChild))
      .toBe(true);
    expect(supportsCapability(KnownOrdinalWalletType.okx, WalletCapability.InscriptionParentChild, WalletPlatform.Desktop))
      .toBe(true);
  });

  it('UniSat parent-child is true on desktop', () => {
    expect(supportsCapability(KnownOrdinalWalletType.unisat, WalletCapability.InscriptionParentChild, WalletPlatform.Desktop))
      .toBe(true);
  });
});

describe('walletsSupporting', () => {
  it('parent-child, proven only: cat21wallet, xverse, leather, unisat, wizz, okx, xpub', () => {
    expect(ids(walletsSupporting(WalletCapability.InscriptionParentChild, { minSupport: CapabilitySupport.Proven })))
      .toEqual([
        KnownOrdinalWalletType.cat21wallet,
        KnownOrdinalWalletType.leather,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.unisat,
        KnownOrdinalWalletType.wizz,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });

  it('parent-child, adapter+ (default): all except Alby (the only Unsupported)', () => {
    expect(ids(walletsSupporting(WalletCapability.InscriptionParentChild)))
      .toEqual([
        KnownOrdinalWalletType.binance,
        KnownOrdinalWalletType.cat21wallet,
        KnownOrdinalWalletType.leather,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.phantom,
        KnownOrdinalWalletType.unisat,
        KnownOrdinalWalletType.wizz,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });

  it('parent-child on mobile: xverse, okx, phantom, binance, xpub', () => {
    expect(ids(walletsSupporting(WalletCapability.InscriptionParentChild, { platform: WalletPlatform.Mobile })))
      .toEqual([
        KnownOrdinalWalletType.binance,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.phantom,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });

  it('mint on mobile: xverse, okx, phantom, binance, xpub (the five mobile-reachable wallets)', () => {
    expect(ids(walletsSupporting(WalletCapability.Cat21Mint, { platform: WalletPlatform.Mobile })))
      .toEqual([
        KnownOrdinalWalletType.binance,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.phantom,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });

  it('transfer proven: cat21wallet, xverse, leather, unisat, wizz, okx, xpub (alby transfer unsupported: no per-input signing)', () => {
    expect(ids(walletsSupporting(WalletCapability.Cat21Transfer, { minSupport: CapabilitySupport.Proven })))
      .toEqual([
        KnownOrdinalWalletType.cat21wallet,
        KnownOrdinalWalletType.leather,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.unisat,
        KnownOrdinalWalletType.wizz,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });

  it('offer-accept proven: cat21wallet, leather, unisat, wizz, xverse, okx, xpub (alby offers unsupported)', () => {
    expect(ids(walletsSupporting(WalletCapability.Cat21OfferAccept, { minSupport: CapabilitySupport.Proven })))
      .toEqual([
        KnownOrdinalWalletType.cat21wallet,
        KnownOrdinalWalletType.leather,
        KnownOrdinalWalletType.okx,
        KnownOrdinalWalletType.unisat,
        KnownOrdinalWalletType.wizz,
        KnownOrdinalWalletType.xpub,
        KnownOrdinalWalletType.xverse,
      ]);
  });
});

describe('walletsForPlatform', () => {
  it('desktop: cat21wallet, xverse, leather, unisat, wizz, okx, alby, xpub (Phantom + Binance are mobile-only)', () => {
    expect(ids(walletsForPlatform(WalletPlatform.Desktop))).toEqual([
      KnownOrdinalWalletType.alby,
      KnownOrdinalWalletType.cat21wallet,
      KnownOrdinalWalletType.leather,
      KnownOrdinalWalletType.okx,
      KnownOrdinalWalletType.unisat,
      KnownOrdinalWalletType.wizz,
      KnownOrdinalWalletType.xpub,
      KnownOrdinalWalletType.xverse,
    ]);
  });

  it('mobile: xverse, okx, phantom, binance, xpub', () => {
    expect(ids(walletsForPlatform(WalletPlatform.Mobile))).toEqual([
      KnownOrdinalWalletType.binance,
      KnownOrdinalWalletType.okx,
      KnownOrdinalWalletType.phantom,
      KnownOrdinalWalletType.xpub,
      KnownOrdinalWalletType.xverse,
    ]);
  });
});

describe('watch-only entry', () => {
  it('xpub is signingMode watch-only and reachable on both platforms', () => {
    const entry = walletMatrixEntry(KnownOrdinalWalletType.xpub);
    expect(entry?.signingMode).toBe('watch-only');
    expect([...(entry?.platforms ?? [])].sort()).toEqual([WalletPlatform.Desktop, WalletPlatform.Mobile]);
  });

  it('every injected wallet is signingMode injected', () => {
    const injected = WALLET_MATRIX.filter(e => e.wallet !== KnownOrdinalWalletType.xpub);
    expect(injected.every(e => e.signingMode === 'injected')).toBe(true);
  });
});

describe('user-facing copy in the matrix', () => {
  /**
   * Words that describe OUR engineering rather than the user's wallet.
   * Coverage claims, CI vocabulary, fork lineage and internal tool names
   * are not facts a person choosing a wallet can act on, and shipping
   * them reads as us reassuring ourselves. `CapabilitySupport` carries
   * that signal inside the SDK instead.
   */
  const ENGINEERING_VOCABULARY = [
    'regtest',
    'e2e',
    'end-to-end',
    'coverage',
    'test network',
    'testnet',
    'ci',
    'verified',
    'unit test',
    'fork',
    'adapter',
    'signer',
    'psbt',
    'orchestrator',
    'sdk',
  ];

  /** Every string the matrix hands a frontend to print verbatim. */
  const userFacingStrings = (): { where: string; text: string }[] =>
    WALLET_MATRIX.flatMap(entry => [
      ...(entry.note ? [{ where: `${entry.wallet}.note`, text: entry.note }] : []),
      ...Object.entries(entry.capabilities).flatMap(([capability, status]) =>
        status?.caveat ? [{ where: `${entry.wallet}.${capability}.caveat`, text: status.caveat }] : [],
      ),
    ]);

  it.each(ENGINEERING_VOCABULARY)('no matrix copy says "%s"', word => {
    const boundary = new RegExp(`\\b${word}\\b`, 'i');
    const offenders = userFacingStrings()
      .filter(s => boundary.test(s.text))
      .map(s => `${s.where}: ${s.text}`);
    expect(offenders).toEqual([]);
  });

  it('every caveat is a complete sentence a site can print verbatim', () => {
    const notPrintable = WALLET_MATRIX.flatMap(entry =>
      Object.entries(entry.capabilities)
        .filter(([, status]) => status?.caveat !== undefined)
        .filter(([, status]) => {
          const text = status!.caveat!;
          const startsAsSentence = /^[A-Z]/.test(text);
          const endsAsSentence = /[.!?]$/.test(text);
          return !startsAsSentence || !endsAsSentence;
        })
        .map(([capability, status]) => `${entry.wallet}.${capability}: ${status!.caveat}`),
    );
    expect(notPrintable).toEqual([]);
  });

  it('no caveat names the wallets to use instead (that list is computed from the matrix)', () => {
    const walletNames = WALLET_MATRIX.map(e => e.label);
    const namesOthers = WALLET_MATRIX.flatMap(entry =>
      Object.entries(entry.capabilities)
        .filter(([, status]) => status?.caveat !== undefined)
        .filter(([, status]) =>
          walletNames.some(name => name !== entry.label && status!.caveat!.includes(name)),
        )
        .map(([capability, status]) => `${entry.wallet}.${capability}: ${status!.caveat}`),
    );
    expect(namesOthers).toEqual([]);
  });

  it('every wallet the picker offers carries a note', () => {
    const withoutNote = WALLET_MATRIX.filter(e => !e.note?.trim()).map(e => e.wallet);
    expect(withoutNote).toEqual([]);
  });
});

describe('walletActionNotice', () => {
  // Offer create is the buyer's bid, offer accept the seller's sale (ord
  // `wallet offer create` / `wallet offer accept`, HQ CLAUDE.md ord parity).
  it('names offer create as the buyer side and offer accept as the seller side', () => {
    const accept = walletActionNotice(KnownOrdinalWalletType.alby, WalletCapability.Cat21OfferAccept);
    expect(accept?.actionPhrase).toBe('sell a cat');
    expect(accept?.reason).toBe(
      "Alby can't sell a cat: it signs all or nothing, and a trade needs each side to sign only its own part.",
    );
  });

  it('says nothing when the wallet can just do it', () => {
    expect(walletActionNotice(KnownOrdinalWalletType.xverse, WalletCapability.Cat21OfferCreate)).toBeNull();
  });

  it('blocks with the reason and the wallets that can, computed from the matrix', () => {
    const notice = walletActionNotice(KnownOrdinalWalletType.alby, WalletCapability.Cat21OfferCreate);

    expect(notice?.kind).toBe('blocked');
    expect(notice?.message).toBe(
      "Alby can't make an offer on a cat: it signs all or nothing, and a trade needs each side to sign only its own part."
      + ' Connect CAT-21 wallet, Xverse, Leather, UniSat, Wizz, OKX or Watch-only (xpub) to make an offer on a cat.',
    );
  });

  it('never offers a wallet that cannot do the action, so a block cannot suggest itself', () => {
    for (const capability of Object.values(WalletCapability)) {
      const offered = walletsSupporting(capability).map(e => e.wallet);
      const incapable = WALLET_MATRIX
        .filter(e => capabilityOf(e.wallet, capability).support === CapabilitySupport.Unsupported)
        .map(e => e.wallet);
      expect(offered.filter(w => incapable.includes(w))).toEqual([]);
    }
  });

  it('falls back to a plain sentence when an unsupported capability has no caveat', () => {
    const notice = walletActionNotice(KnownOrdinalWalletType.alby, WalletCapability.SignMessage);
    expect(notice?.kind).toBe('blocked');
    expect(notice?.message.startsWith('Alby cannot sign a message.')).toBe(true);
  });

  it('reads the alternatives for the platform it is asked about', () => {
    const mobile = walletActionNotice(
      KnownOrdinalWalletType.alby,
      WalletCapability.Cat21OfferCreate,
      { platform: WalletPlatform.Mobile },
    );
    // Leather is desktop-only, so a mobile user must never be sent to it.
    expect(mobile?.message).not.toContain('Leather');
    expect(mobile?.message).toContain('Xverse');
  });

  it('hands back the parts so a narrow surface can render the wallets as a list', () => {
    const notice = walletActionNotice(KnownOrdinalWalletType.alby, WalletCapability.Cat21OfferCreate);

    expect(notice?.reason).toBe(
      "Alby can't make an offer on a cat: it signs all or nothing, and a trade needs each side to sign only its own part.",
    );
    expect(notice?.alternatives).toEqual([
      'CAT-21 wallet', 'Xverse', 'Leather', 'UniSat', 'Wizz', 'OKX', 'Watch-only (xpub)',
    ]);
    expect(notice?.actionPhrase).toBe('make an offer on a cat');
    // The prose form stays available and stays consistent with the parts.
    expect(notice?.message).toBe(`${notice?.reason} Connect ${notice?.alternatives.slice(0, -1).join(', ')}`
      + ` or ${notice?.alternatives.at(-1)} to ${notice?.actionPhrase}.`);
  });

  it('names no alternatives on a precondition, since the connected wallet can already do it', () => {
    const notice = walletActionNotice(KnownOrdinalWalletType.unisat, WalletCapability.SignMessage);
    expect(notice?.alternatives).toEqual([]);
    expect(notice?.reason).toBe(notice?.message);
  });

  it('flags a precondition as precheck, not as a block', () => {
    const notice = walletActionNotice(KnownOrdinalWalletType.unisat, WalletCapability.SignMessage);
    expect(notice?.kind).toBe('precheck');
    expect(notice?.message).toBe('Switch your wallet to its Taproot (bc1p…) address, then connect again.');
  });
});

describe('walletCustodyCaveat / single-address wallets', () => {
  const SINGLE = [
    KnownOrdinalWalletType.unisat,
    KnownOrdinalWalletType.wizz,
    KnownOrdinalWalletType.okx,
    KnownOrdinalWalletType.alby,
    KnownOrdinalWalletType.binance,
  ];
  const SEPARATED = [
    KnownOrdinalWalletType.cat21wallet,
    KnownOrdinalWalletType.xverse,
    KnownOrdinalWalletType.leather,
    KnownOrdinalWalletType.phantom,
    KnownOrdinalWalletType.xpub,
  ];

  it('flags every wallet whose connector fills both address slots from one address', () => {
    // Ground truth is the connectors: unisatBasicInfoToWalletInfo and its
    // three siblings each take a single `address`, and Alby assigns the same
    // string to both slots. Five of nine, not one.
    expect(WALLET_MATRIX.filter(e => e.singleAddress).map(e => e.wallet).sort())
      .toEqual([...SINGLE].sort());
  });

  it.each(SINGLE)('%s gets the caveat', wallet => {
    expect(walletCustodyCaveat(wallet)).toBe(SINGLE_ADDRESS_CAVEAT);
  });

  it.each(SEPARATED)('%s gets nothing, because it separates the two', wallet => {
    expect(walletCustodyCaveat(wallet)).toBeNull();
  });

  it('says the same thing about every wallet in the category', () => {
    const distinct = new Set(SINGLE.map(w => walletCustodyCaveat(w)));
    expect(distinct.size).toBe(1);
  });

  it('is independent of capability level, since a wallet can do the job and still risk the result', () => {
    expect(supportsCapability(KnownOrdinalWalletType.unisat, WalletCapability.Cat21Mint)).toBe(true);
    expect(walletCustodyCaveat(KnownOrdinalWalletType.unisat)).not.toBeNull();
  });

  it('describes the mechanism and never passes a verdict on a product', () => {
    expect(SINGLE_ADDRESS_CAVEAT).toMatch(/[.!?]$/);
    for (const verdict of ['unsafe', 'dangerous', 'insecure', 'bad wallet', 'avoid', 'not safe']) {
      expect(SINGLE_ADDRESS_CAVEAT.toLowerCase()).not.toContain(verdict);
    }
  });

  it('names no third-party wallet, so it cannot rot when the matrix changes', () => {
    for (const entry of WALLET_MATRIX) {
      if (entry.wallet === KnownOrdinalWalletType.cat21wallet) continue;
      expect(SINGLE_ADDRESS_CAVEAT).not.toContain(entry.label);
    }
  });

  it('names the asset the reader came for, so a cube site does not say cats', () => {
    expect(singleAddressCaveat('cubes')).toContain('your coins and your cubes at one address');
    expect(singleAddressCaveat('cubes')).not.toContain('your cats');
    expect(singleAddressCaveat()).toContain('your coins and your cats at one address');
  });

  it('keeps the scan clause asset-agnostic, because the scan is wider than any one product', () => {
    // We check inscriptions, runes, rare sats and cats. Saying "checks a coin
    // for cubes" would understate it and would be wrong on the other sites.
    for (const noun of ['cats', 'cubes', 'inscriptions']) {
      expect(singleAddressCaveat(noun)).toContain('checks what a coin is carrying before it spends it');
    }
  });

  it('opens with reassurance before the risk, so nobody reads a hazard notice', () => {
    // Sentence order is the whole difference between an info note and a
    // warning: what is safe HERE lands before what goes wrong elsewhere.
    const text = singleAddressCaveat();
    const reassurance = text.indexOf('That is fine here');
    const risk = text.indexOf('Other sites do not look');
    // Both present first: a missing clause indexes to -1, which would sort
    // "before" everything and let this pass while saying nothing.
    expect(reassurance).toBeGreaterThan(-1);
    expect(risk).toBeGreaterThan(-1);
    expect(reassurance).toBeLessThan(risk);
  });

  it('names the connected wallet when it is known', () => {
    expect(singleAddressCaveat('cats', 'UniSat')).toContain(
      'Your UniSat wallet keeps your coins and your cats at one address',
    );
    expect(singleAddressCaveat('cats', 'OKX')).toContain('Your OKX wallet keeps');
  });

  it('falls back to "This wallet" when the name is unknown', () => {
    expect(singleAddressCaveat('cats')).toContain('This wallet keeps');
    expect(singleAddressCaveat('cats')).not.toContain('Your undefined');
  });

  it('does not say "wallet" twice for a label that already ends in it', () => {
    // Binance ships as "Binance Web3 Wallet" AND is one of the five wallets
    // that trigger this caveat, so this is a real reader, not a hypothetical.
    const text = singleAddressCaveat('cats', 'Binance Web3 Wallet');
    expect(text).toContain('Your Binance Web3 Wallet keeps');
    expect(text).not.toContain('Wallet wallet');
  });

  it('names every single-address wallet without producing a double noun', () => {
    for (const entry of WALLET_MATRIX.filter(e => e.singleAddress)) {
      const text = singleAddressCaveat('cats', entry.label);
      expect(text).toContain(`Your ${entry.label}`);
      expect(text.toLowerCase()).not.toContain('wallet wallet');
    }
  });

  it('changes only the noun, never the mechanism or the ways out', () => {
    const cats = singleAddressCaveat('cats');
    const cubes = singleAddressCaveat('cubes');
    expect(cats.replaceAll('your cats', 'X')).toBe(cubes.replaceAll('your cubes', 'X'));
  });

  it('lists every ordpool-family tool that checks a coin', () => {
    for (const tool of ['cat21.space', 'ordpool.space', 'cubes.haushoppe.art', 'CAT-21 wallet']) {
      expect(SINGLE_ADDRESS_CAVEAT).toContain(tool);
    }
  });

  it('gives both ways out, not just the one that costs a new wallet', () => {
    expect(SINGLE_ADDRESS_CAVEAT).toContain('Start a fresh address');
    expect(SINGLE_ADDRESS_CAVEAT).toContain('keeps your coins and your cats apart');
  });
});

describe('usesSingleAddress', () => {
  it('is true when a connected wallet returns one address for both roles', () => {
    expect(usesSingleAddress({ ordinalsAddress: 'bc1pabc', paymentAddress: 'bc1pabc' })).toBe(true);
  });

  it('is false when the two differ', () => {
    expect(usesSingleAddress({ ordinalsAddress: 'bc1pabc', paymentAddress: '3Xyz' })).toBe(false);
  });

  it('is false rather than throwing when nothing is connected', () => {
    expect(usesSingleAddress(null)).toBe(false);
    expect(usesSingleAddress(undefined)).toBe(false);
    expect(usesSingleAddress({})).toBe(false);
  });

  it('does not report a match when both are missing, which is absence not equality', () => {
    // Two undefined addresses are equal to each other; treating that as
    // "single address" would warn every disconnected user.
    expect(usesSingleAddress({ ordinalsAddress: undefined, paymentAddress: undefined })).toBe(false);
    expect(usesSingleAddress({ ordinalsAddress: '', paymentAddress: '' })).toBe(false);
  });
});

describe('the compact single-address indicator', () => {
  it('labels the arrangement, not the asset, so one string serves every site', () => {
    expect(SINGLE_ADDRESS_PILL_LABEL).toBe('One address');
    for (const noun of ['cat', 'cats', 'cube', 'cubes', 'inscription']) {
      expect(SINGLE_ADDRESS_PILL_LABEL.toLowerCase()).not.toContain(noun);
    }
  });

  it('keeps the label short enough to ride a pill', () => {
    // Not a style preference: past a pill's width this stops being a compact
    // indicator, and the design question becomes a different one.
    expect(SINGLE_ADDRESS_PILL_LABEL.length).toBeLessThanOrEqual(14);
  });

  it('gives a reader who never sees the amber the whole message', () => {
    const name = singleAddressPillAccessibleName();
    expect(name).toBe('This wallet keeps your coins and your cats on one address. Open for details.');
    // The condition, so colour is never the only channel...
    expect(name).toContain('one address');
    // ...and the affordance, so they know it opens something.
    expect(name).toContain('Open for details');
  });

  it('never announces the widget instead of the condition', () => {
    const name = singleAddressPillAccessibleName().toLowerCase();
    for (const widgetWord of ['warning icon', 'alert icon', 'button', 'badge', 'indicator']) {
      expect(name).not.toContain(widgetWord);
    }
  });

  it('names the asset the reader came for', () => {
    expect(singleAddressPillAccessibleName('cubes')).toContain('your cubes on one address');
    expect(singleAddressPillAccessibleName('cubes')).not.toContain('cats');
  });

  it('says more than the label, because it has room to', () => {
    expect(singleAddressPillAccessibleName().length).toBeGreaterThan(SINGLE_ADDRESS_PILL_LABEL.length * 3);
  });
});
