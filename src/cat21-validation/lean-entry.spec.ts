import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The server-facing subpath must stay free of the wallet-connector graph.
 *
 * `sats-connect` is a PEER dependency, so a backend with no wallet UI does not
 * install it. Importing the broad `/core` barrel for one validator therefore
 * fails at require time with a message that names sats-connect rather than the
 * mistake. This walks the BUILT graph, because the hazard is what the emitted
 * files import, not what the source appears to.
 */
function graphOf(entry: string): { files: number; bare: string[]; paths: string[] } {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const stack = [path.resolve(entry)];
  while (stack.length) {
    const f = stack.pop() as string;
    if (seen.has(f) || !fs.existsSync(f)) continue;
    seen.add(f);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/from\s+'([^']+)'/g)) {
      const spec = m[1];
      if (spec.startsWith('.')) {
        const p = path.normalize(path.join(path.dirname(f), spec));
        stack.push(p.endsWith('.js') ? p : `${p}.js`);
      } else {
        bare.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
      }
    }
  }
  return { files: seen.size, bare: [...bare].sort(), paths: [...seen] };
}

const ROOT = path.resolve(__dirname, '../..');
const DIST = path.join(ROOT, 'dist');

/**
 * Throws unless `dir` was built from the sources as they are now. This spec
 * reads the built files, and `npm test` does not build them: a stale build
 * would let a new import into the wallet graph pass unseen. The stamp is
 * written by `npm run build` (`scripts/build-stamp.mjs`).
 */
function assertBuiltFromCurrentSources(dir: string): void {
  const stamp = path.join(dir, 'build-stamp.json');
  const name = path.relative(ROOT, dir);
  if (!fs.existsSync(stamp)) throw new Error(`${name} has no build stamp: run npm run build`);
  const { sourceHash } = JSON.parse(fs.readFileSync(stamp, 'utf8')) as { sourceHash?: string };
  const current = execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-stamp.mjs'), 'hash']).toString();
  if (sourceHash !== current) throw new Error(`${name} was built from other sources than src/ now holds: run npm run build`);
}

/** What `ordpool-sdk/core` exports beyond `core-without-signers`: each one leads to a connected wallet's signer. */
const SIGNING_FLOWS = [
  'Cat21AcceptBidOrchestrator',
  'Cat21CreateBidOrchestrator',
  'Cat21MintOrchestrator',
  'Cat21TransferOrchestrator',
  'InscribeMintOrchestrator',
  'acceptBid',
  'assertBuiltInscribeConsented',
  'createInscribeTransactionsOf',
  'executeInscribe',
  'inscribeAndBroadcast',
  'inscribeBatchAndBroadcast',
  'inscribeChildAndBroadcast',
  'previewInscribe',
  'simulateInscribe',
];

describe('the build this spec reads is the current one', () => {
  it.each(['dist', 'dist-cjs'])('%s was built from the current sources', (dir) => {
    expect(() => assertBuiltFromCurrentSources(path.join(ROOT, dir))).not.toThrow();
  });
});

describe('the server-facing subpaths carry no wallet graph', () => {
  beforeAll(() => {
    assertBuiltFromCurrentSources(DIST);
    assertBuiltFromCurrentSources(path.join(ROOT, 'dist-cjs'));
  });

  it.each(['cat21-validation/index.js', 'cat21-session/index.js', 'testing.js'])(
    '%s resolves without sats-connect',
    (entry) => {
      const { bare } = graphOf(path.join(DIST, entry));
      // Every remaining bare import must be a real dependency a server installs,
      // never a peer it has no reason to have.
      expect(bare.filter((d) => d === 'sats-connect')).toEqual([]);
    },
  );

  it('core-without-signers reaches no connector, no signer and no sats-connect package', () => {
    const { bare, paths } = graphOf(path.join(DIST, 'core-without-signers.js'));
    expect({
      packages: bare.filter((d) => d === 'sats-connect' || d === '@sats-connect' || d.startsWith('@sats-connect/')),
      files: paths.map((p) => path.relative(DIST, p)).filter((p) => /^wallet[\\/](signers|connectors)[\\/]/.test(p)),
      // asked-transaction compares two transactions and talks to no wallet.
    }).toEqual({ packages: [], files: [path.join('wallet', 'signers', 'asked-transaction.js')] });
  });

  it('core offers everything of core-without-signers, and beyond it only what asks a connected wallet to sign', async () => {
    const lean = await import(path.join(DIST, 'core-without-signers.js')) as Record<string, unknown>;
    const core = await import(path.join(DIST, 'core.js')) as Record<string, unknown>;
    expect(Object.keys(lean).filter((k) => core[k] !== lean[k])).toEqual([]);
    expect(Object.keys(core).filter((k) => !(k in lean)).sort()).toEqual(SIGNING_FLOWS);
    expect([lean['readBidCatUtxo'], lean['acceptConsentContext'], lean['assertSettleMatchesBid'], lean['validateBid']].map((f) => typeof f))
      .toEqual(Array(4).fill('function'));
  });

  it('funding-view renders the coin cards without the wallet connectors, sats-connect or axios', async () => {
    const { bare, paths } = graphOf(path.join(DIST, 'funding-view/index.js'));
    expect({
      peers: bare.filter((d) => d === 'sats-connect' || d === 'axios'),
      walletFiles: paths.filter((p) => p.includes(`${path.sep}wallet${path.sep}`)).map((p) => path.relative(DIST, p)),
    }).toEqual({ peers: [], walletFiles: [] });

    const m = await import(path.join(DIST, 'funding-view/index.js'));
    expect([m.coinCardView, m.coinAssetLines, m.droppedPickLine, m.fundingNoticeView, m.formatSatAmount, m.shortenIdentifier, m.classifyCandidateFee, m.outpointKey]
      .map((f) => typeof f)).toEqual(Array(8).fill('function'));
    expect([m.COIN_LIST_TITLE, m.COIN_LIST_ARIA_LABEL, m.COIN_CANNOT_BE_PICKED_PREFIX]).toEqual(['Pay from', 'Funding coin', 'Can’t be picked: ']);
    expect([m.LEDGER_LABELS.paidFrom, m.LEDGER_LABELS.newAsset('cube')]).toEqual(['Paid from', 'Your new cube']);
    expect(m.FEE_TIER_LABELS.map((t: { label: string }) => t.label)).toEqual(['No priority', 'Low', 'Medium', 'High']);
  });

  it('funding-view loads through require, as its exports map promises, without sats-connect or axios', () => {
    const CJS = path.resolve(__dirname, '../../dist-cjs');
    const entry = path.join(CJS, 'funding-view/index.js');
    const before = new Set(Object.keys(require.cache));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(entry) as Record<string, unknown>;
    const loaded = Object.keys(require.cache).filter((k) => !before.has(k));
    expect({
      coinCardView: typeof m['coinCardView'],
      fundingNoticeView: typeof m['fundingNoticeView'],
      formatSatAmount: typeof m['formatSatAmount'],
      peers: loaded.filter((k) => /[\\/]node_modules[\\/](sats-connect|axios)[\\/]/.test(k)),
      walletFiles: loaded.filter((k) => k.startsWith(CJS) && k.includes(`${path.sep}wallet${path.sep}`)).map((k) => path.relative(CJS, k)),
    }).toEqual({ coinCardView: 'function', fundingNoticeView: 'function', formatSatAmount: 'function', peers: [], walletFiles: [] });
  });

  it('cat-utxo-content loads through require with no package at all, and carries the coin read and the bid rule', () => {
    const CJS = path.resolve(__dirname, '../../dist-cjs');
    const entry = path.join(CJS, 'cat-utxo-content/index.js');
    const before = new Set(Object.keys(require.cache));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require(entry) as Record<string, unknown>;
    const loaded = Object.keys(require.cache).filter((k) => !before.has(k));
    expect({
      inspectCatUtxoViaOrd: typeof m['inspectCatUtxoViaOrd'],
      bidAcceptRefusal: typeof m['bidAcceptRefusal'],
      compareInscriptionIds: typeof m['compareInscriptionIds'],
      bidCatBundle: typeof m['bidCatBundle'],
      packages: loaded.filter((k) => /[\\/]node_modules[\\/]/.test(k)),
    }).toEqual({ inspectCatUtxoViaOrd: 'function', bidAcceptRefusal: 'function', compareInscriptionIds: 'function', bidCatBundle: 'function', packages: [] });
  });

  it('the package entries share one list of the coins a page has spent, and offer no way to empty it', async () => {
    const own = ['cat21-core/own-spends.js', 'cat21-core/own-spent-coins.js'].map((file) => path.join(DIST, file));
    for (const entry of ['index.js', 'core.js']) {
      expect(graphOf(path.join(DIST, entry)).paths.filter((file) => path.basename(file).startsWith('own-sp')).sort()).toEqual(own);
    }
    const names = await Promise.all(['index.js', 'core.js', 'core-without-signers.js'].map(async (entry) => Object.keys(await import(path.join(DIST, entry)))));
    expect(names.flat().filter((name) => /OwnSpend/.test(name))).toEqual([]);
  });

  it('cat21-validation exposes what a seller backend needs', async () => {
    const m = await import(path.join(DIST, 'cat21-validation/index.js'));
    expect({
      validator: typeof m.validateCat21BidPsbt,
      bip322: typeof m.verifyBip322Signature,
      ceiling: typeof m.MAX_ASK_SATS,
    }).toEqual({ validator: 'function', bip322: 'function', ceiling: 'number' });
  });
});
