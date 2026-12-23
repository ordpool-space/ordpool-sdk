/**
 * @test-kind unit
 * Real:   rarePalindromesOn, classifyUtxoContent, UtxoContentScanner (fetch
 *         faked at its IO boundary), selectFunding, fundingNoticeView,
 *         coinCardView
 * Faked:  fetch, answering with the captured regtest clean coin
 *         (`cleanOutputFixture`, outpoint d1aeb210…:1), whose sat range holds
 *         one 3D palindrome, sat 664999999466
 * Proves: on mainnet the rare palindrome check is always on and an 'off'
 *         throws; a test network must say 'on' or 'off'; with 'on' a real
 *         regtest palindrome sat is named in the notice and on the coin card;
 *         with 'off' the same coin is clean and auto-picked
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { firstValueFrom } from 'rxjs';

import { Network } from '../network.js';
import { selectFunding } from '../cat21-core/select-funding.js';
import { fundingNoticeView } from '../cat21-fee/funding-notice-view.js';
import { coinCardView } from '../cat21-fee/coin-card.js';
import { assertAddressOnScanNetwork, ContentScanSetting, rarePalindromesOn } from './content-scan-setting.js';
import { Cat21Service } from './cat21.service.js';
import { classifyUtxoContent, scanOutcome } from './utxo-content.classify.js';
import { cleanOutputFixture } from './utxo-content.fixtures.js';
import { UtxoContentScanner } from './utxo-content-scanner.service.js';
import { classifyOutpoint } from '../wallet/xpub/classify-outpoint.js';
import { makeWatchOnlyProbe } from '../wallet/xpub/make-watch-only-probe.js';

const PALINDROME_SAT = '664999999466';
const CLEAN = cleanOutputFixture();
/** The captured coin's outpoint (`cleanOutputFixture`). */
const OUTPOINT = 'd1aeb2108799830d391f255d1a7a3f0c3672ad57db913fa6073aec8e83fbfaad:1';

afterEach(() => { jest.restoreAllMocks(); });

describe('rarePalindromesOn', () => {
  it('mainnet without a value is on', () => {
    expect(rarePalindromesOn({ network: Network.Mainnet })).toBe(true);
    expect(rarePalindromesOn({ network: Network.Mainnet, rarePalindromes: 'on' })).toBe(true);
  });

  it('mainnet with off throws, also through the classifier', async () => {
    const off = { network: Network.Mainnet, rarePalindromes: 'off' } as unknown as ContentScanSetting;
    expect(() => rarePalindromesOn(off)).toThrow('the rare palindrome check cannot be turned off on mainnet (got off)');
    await expect(classifyUtxoContent(CLEAN.ord, CLEAN.cat21Ord, off)).rejects.toThrow('cannot be turned off on mainnet');
  });

  it.each([Network.Testnet3, Network.Testnet4, Network.Signet, Network.Regtest] as const)('%s takes on and off, and nothing else', (network) => {
    expect(rarePalindromesOn({ network, rarePalindromes: 'on' })).toBe(true);
    expect(rarePalindromesOn({ network, rarePalindromes: 'off' })).toBe(false);
    expect(() => rarePalindromesOn({ network } as unknown as ContentScanSetting)).toThrow(`on ${network} the rare palindrome check must be set to 'on' or 'off' (got undefined)`);
  });

  it('an unknown network throws', () => {
    expect(() => rarePalindromesOn({ network: 'moonnet' } as unknown as ContentScanSetting)).toThrow('content scan for an unknown network: moonnet');
  });
});

describe('the captured regtest coin under each setting', () => {
  function scanner(contentScan: ContentScanSetting) {
    globalThis.fetch = jest.fn((input: string | URL | Request) => {
      const body = String(input).startsWith('https://cat21ord.test') ? CLEAN.cat21Ord : CLEAN.ord;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    }) as unknown as typeof fetch;
    return new UtxoContentScanner({ mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan });
  }
  const [txid, vout] = OUTPOINT.split(':');
  const coin = { txid, vout: Number(vout), value: 100_000 };

  it('on: the 3D palindrome is named in the notice and on the coin card, linked to its sat', async () => {
    const rec = await selectFunding([coin], 10_000, scanner({ network: Network.Regtest, rarePalindromes: 'on' }), undefined, 'separate-payment-address');
    expect(rec.status).toBe('asset-notice');
    const picked = rec.recommended;
    if (!picked) throw new Error('expected a recommended coin');
    expect(picked.assets?.rareSats).toEqual([{ sat: PALINDROME_SAT, offset: 99_520, block: 132, kind: 'palindrome-3d' }]);

    const line = { text: `Rare sat: 3D palindrome ${PALINDROME_SAT}`, href: `https://cat21.space/sat/${PALINDROME_SAT}` };
    expect(fundingNoticeView(picked, { status: 'asset-notice' })?.assetLines.map(({ text, href }) => ({ text, href }))).toEqual([line]);
    const card = coinCardView(picked, { feeRate: null, recommendation: null, pickedOutpoint: null, fiat: null });
    expect(card.contentLines.map(({ text, href }) => ({ text, href }))).toEqual([line]);
  });

  it('off: the same coin is clean and auto-picked', async () => {
    const rec = await selectFunding([coin], 10_000, scanner({ network: Network.Regtest, rarePalindromes: 'off' }), undefined, 'separate-payment-address');
    expect(rec.status).toBe('auto');
    expect(rec.recommended?.bucket).toBe('clean');
  });
});

describe('the wallet path reads the same setting', () => {
  function routeFetch() {
    globalThis.fetch = jest.fn((input: string | URL | Request) => {
      const url = String(input);
      const body = url.startsWith('https://esplora.test')
        ? [{ txid: OUTPOINT.split(':')[0], vout: 1, value: 100_000, status: { confirmed: true } }]
        : url.startsWith('https://cat21ord.test') ? (url.includes('/address/') ? { outputs: [], cats: [], cat_numbers: [], sat_balance: 0, runes_balances: null } : CLEAN.cat21Ord)
        : CLEAN.ord;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }) as unknown as typeof fetch;
  }
  const urls = { ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test' };

  it.each([['on', false], ['off', true]] as const)('classifyOutpoint with %s: clean %s', async (rarePalindromes, clean) => {
    routeFetch();
    const c = await classifyOutpoint(OUTPOINT, { ...urls, contentScan: { network: Network.Regtest, rarePalindromes }, catNumbers: false });
    expect(c.clean).toBe(clean);
  });

  it.each([['on', false], ['off', true]] as const)('the watch-only probe with %s: funded %s', async (rarePalindromes, funded) => {
    routeFetch();
    const probe = makeWatchOnlyProbe({ esploraApiUrl: 'https://esplora.test', ...urls, contentScan: { network: Network.Regtest, rarePalindromes } });
    const answer = await probe('bcrt1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vd7avc4');
    expect(answer.funded).toBe(funded);
  });
});

describe('the scan network must agree with the network the caller runs on', () => {
  const REGTEST_OFF: ContentScanSetting = { network: Network.Regtest, rarePalindromes: 'off' };

  it('Cat21Service refuses a content scan set for another network', () => {
    const config = { mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: '', cat21OrdApiUrl: '' };
    expect(() => new Cat21Service({ ...config, contentScan: REGTEST_OFF }, Network.Mainnet))
      .toThrow('Cat21Service: the content scan is set for regtest, but this runs on mainnet');
    expect(() => new Cat21Service({ ...config, contentScan: { network: Network.Mainnet } }, Network.Mainnet)).not.toThrow();
  });

  it('the classifier refuses an answer from another network: a regtest setting on a mainnet output', async () => {
    const mainnetOutput = { ...CLEAN.ord, address: 'bc1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vfx8kpz' };
    await expect(classifyUtxoContent(mainnetOutput, CLEAN.cat21Ord, REGTEST_OFF))
      .rejects.toThrow('classifyUtxoContent: the content scan is set for regtest, but bc1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vfx8kpz is not an address on it');
  });

  it('and a mainnet setting on the captured regtest output', async () => {
    await expect(classifyUtxoContent(CLEAN.ord, CLEAN.cat21Ord, { network: Network.Mainnet }))
      .rejects.toThrow(`but ${CLEAN.ord.address} is not an address on it`);
  });

  it('the watch-only probe refuses an address from another network', async () => {
    const probe = makeWatchOnlyProbe({ esploraApiUrl: 'https://esplora.test', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test', contentScan: REGTEST_OFF });
    await expect(probe('bc1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vfx8kpz')).rejects.toThrow('makeWatchOnlyProbe: the content scan is set for regtest');
  });

  it.each<[string, Network, boolean]>([
    ['bc1q', Network.Mainnet, true], ['bc1q', Network.Regtest, false],
    ['1A1z', Network.Mainnet, true], ['3J98', Network.Mainnet, true], ['3J98', Network.Signet, false],
    ['bcrt1q', Network.Regtest, true], ['bcrt1q', Network.Signet, false], ['bcrt1q', Network.Mainnet, false],
    ['tb1q', Network.Testnet3, true], ['tb1q', Network.Testnet4, true], ['tb1q', Network.Signet, true], ['tb1q', Network.Regtest, false],
    ['mipc', Network.Regtest, true], ['n3Gb', Network.Testnet4, true], ['2N8h', Network.Signet, true], ['mipc', Network.Mainnet, false],
    ['xyz', Network.Regtest, false],
  ])('an address starting %s on %s: %s', (prefix, network, ok) => {
    const setting = (network === Network.Mainnet ? { network } : { network, rarePalindromes: 'off' }) as ContentScanSetting;
    const check = () => assertAddressOnScanNetwork(setting, `${prefix}example`, 'spec');
    if (ok) expect(check).not.toThrow(); else expect(check).toThrow('is not an address on it');
  });
});

describe('a mismatch inside the scanner ends as scan-failed, never as clean', () => {
  const MAINNET_ADDRESS = 'bc1qtutkcfr563dssq9zm7t2fpfwmkt9cf9vfx8kpz';
  function regtestScannerSeeingMainnet() {
    globalThis.fetch = jest.fn((input: string | URL | Request) => {
      const body = String(input).startsWith('https://cat21ord.test') ? CLEAN.cat21Ord : { ...CLEAN.ord, address: MAINNET_ADDRESS };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    }) as unknown as typeof fetch;
    return new UtxoContentScanner({
      mempoolApiUrl: '', cat21ApiUrl: '', ordApiUrl: 'https://ord.test', cat21OrdApiUrl: 'https://cat21ord.test',
      contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
    });
  }

  it('the scan state is scan-failed, naming the mismatch', async () => {
    const state = await firstValueFrom(regtestScannerSeeingMainnet().scan(OUTPOINT));
    expect(state).toEqual({ kind: 'scan-failed', message: `classifyUtxoContent: the content scan is set for regtest, but ${MAINNET_ADDRESS} is not an address on it` });
  });

  it('the port rejects, so selectFunding marks the coin failed and blocks it with unknown-content', async () => {
    const scanner = regtestScannerSeeingMainnet();
    await expect(scanner.classify(OUTPOINT)).rejects.toThrow('content of');
    const [txid, vout] = OUTPOINT.split(':');
    const rec = await selectFunding([{ txid, vout: Number(vout), value: 100_000 }], 10_000, scanner, undefined, 'separate-payment-address');
    expect(rec.status).toBe('expert-required');
    expect(rec.recommended?.bucket).toBe('failed');
  });
});

describe('an output without an address (P2PK, bare multisig, non-standard script)', () => {
  // ord sends no address for these (`api::Output.address` is an Option). The
  // classifier has nothing to read the network from, so it neither throws nor
  // pretends a check ran: it classifies under the configured setting, which
  // is itself still validated, and never calls the output clean.
  const { address: _a, ...ordNoAddress } = CLEAN.ord as typeof CLEAN.ord & { address?: string };
  const { address: _b, ...cat21NoAddress } = CLEAN.cat21Ord as typeof CLEAN.cat21Ord & { address?: string | null };

  it('is classified under the setting (the 3D palindrome with on, none with off) and is never clean: its network cannot be checked', async () => {
    const on = await classifyUtxoContent(ordNoAddress, { ...cat21NoAddress, address: null }, { network: Network.Mainnet });
    expect(on.rareSats.map((r) => r.kind)).toEqual(['palindrome-3d']);
    const off = await classifyUtxoContent(ordNoAddress, cat21NoAddress, { network: Network.Regtest, rarePalindromes: 'off' });
    expect({ rareSats: off.rareSats, networkChecked: off.networkChecked, clean: off.clean }).toEqual({ rareSats: [], networkChecked: false, clean: false });
    expect(scanOutcome(off, 'x:0')).toEqual({ kind: 'unknown', message: 'the indexes gave no address for x:0, so its network cannot be checked and its content is unknown' });
  });

  it('one answer with an address and one without is not clean either', async () => {
    const c = await classifyUtxoContent(CLEAN.ord, cat21NoAddress, { network: Network.Regtest, rarePalindromes: 'off' });
    expect({ networkChecked: c.networkChecked, clean: c.clean }).toEqual({ networkChecked: false, clean: false });
  });

  it('a setting the type forbids still throws', async () => {
    await expect(classifyUtxoContent(ordNoAddress, cat21NoAddress, { network: Network.Mainnet, rarePalindromes: 'off' } as unknown as ContentScanSetting))
      .rejects.toThrow('cannot be turned off on mainnet');
  });
});
