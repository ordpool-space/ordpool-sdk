/**
 * `broadcastCommitAndReveal`: validate the pair, send it, recover a commit
 * that lands alone. Every outcome the function names is pinned here.
 *
 * The node answers use the shapes ordpool-electrs returns for `POST /txs/test`
 * and `POST /txs/package`, as bitcoind v30.2 produced them on regtest for a
 * parent P and a child C paying no fee: `allowed` is
 * `null` for P because C failed first, and `submitpackage` kept P alone while
 * answering HTTP 200.
 */
import * as btc from '@scure/btc-signer';

import { SIGNED_PSBT_PROBLEMS } from '../cat21-broadcast/tx-failure-message.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { pageQueue } from './inscribe-history.js';
import { describe, expect, it } from '@jest/globals';

import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import type { WalletHistoryEntry } from '../history/wallet-history.js';
import { HISTORY_PARENT_TXID, historyTx } from '../history/history-tx.fixtures.js';
import type { TxChainStatus } from './inscribe-history.js';
import { inscribeSentNothing, InscribeInputError, InscribeRevealPendingError } from './inscribe-errors.js';
import {
  InscribeBroadcastTransport,
  PackageAcceptResult,
  PackageSubmitOutcome,
  SignedCommitAndReveal,
  broadcastCommitAndReveal,
  esploraInscribeTransport,
  packageState,
} from './inscribe-package-broadcast.js';

const [COMMIT, REVEAL] = [historyTx(1), historyTx(2)];
const [COMMIT_TXID, REVEAL_TXID] = [COMMIT.txid, REVEAL.txid];
/** The log names the two transactions `c0` and `e7`. */
const short = (h: string) => ({ [COMMIT.hex]: 'c0', [REVEAL.hex]: 'e7' })[h] ?? h;

const PAIR: SignedCommitAndReveal = {
  commitHex: COMMIT.hex,
  revealHex: REVEAL.hex,
  commitTxId: COMMIT_TXID,
  revealTxId: REVEAL_TXID,
  commitAddress: 'bcrt1pcommit',
  inscriptionCount: 2,
  recipients: ['bcrt1pto', 'bcrt1pto'],
  payer: 'bcrt1qpayer',
  ordinalsAddress: 'bcrt1pown',
  walletType: KnownOrdinalWalletType.xverse,
  oneTimeKey: '1f'.repeat(32),
};

const BOTH_ALLOWED: PackageAcceptResult[] = [
  { txid: COMMIT_TXID, allowed: true, 'reject-reason': null },
  { txid: REVEAL_TXID, allowed: true, 'reject-reason': null },
];
const REVEAL_REFUSED: PackageAcceptResult[] = [
  { txid: COMMIT_TXID, allowed: null, 'reject-reason': null },
  { txid: REVEAL_TXID, allowed: false, 'reject-reason': 'min relay fee not met' },
];

const result = (packageMsg: string, commitError: string | null, revealError: string | null): PackageSubmitOutcome => ({
  endpoint: 'https://api.example',
  kind: 'result',
  result: {
    package_msg: packageMsg,
    'tx-results': {
      w1: { txid: COMMIT_TXID, error: commitError },
      w2: { txid: REVEAL_TXID, error: revealError },
    },
  },
});
const SUCCESS = result('success', null, null);
const COMMIT_ONLY = result('transaction failed', null, 'min relay fee not met, 0 < 12');
const NEITHER = result('transaction failed', 'mempool min fee not met, 0 < 12', 'bad-txns-inputs-missingorspent');
const NETWORK_FAILED: PackageSubmitOutcome = { endpoint: 'https://api.example', kind: 'failed', status: -1, body: 'ECONNRESET' };

/** A scripted transport: `log` holds every call to the node, in order, with its argument; `steps` also what was kept in between. */
function scripted(script: {
  test?: () => Promise<readonly PackageAcceptResult[]>;
  submit?: () => Promise<readonly PackageSubmitOutcome[]>;
  send?: (attempt: number) => Promise<string>;
  save?: (history: WalletHistoryEntry[]) => void;
  status?: () => Promise<TxChainStatus>;
}): InscribeBroadcastTransport & { log: string[]; steps: string[] } {
  const log: string[] = [];
  const steps: string[] = [];
  let stored: WalletHistoryEntry[] = [];
  const node = (call: string) => { log.push(call); steps.push(call); };
  let sends = 0;
  return {
    log,
    steps,
    history: { earlier: null, storage: { load: () => stored, save: (saved) => { const h = saved as WalletHistoryEntry[]; steps.push(`keep ${h[0].status}`); script.save?.(h); stored = h; }, exclusive: pageQueue() } },
    testPackage: async (hexes) => { node(`test ${hexes.map(short).join(',')}`); return (script.test ?? (async () => BOTH_ALLOWED))(); },
    submitPackage: async (hexes) => { node(`submit ${hexes.map(short).join(',')}`); return (script.submit ?? (async () => [SUCCESS]))(); },
    sendTransaction: async (h) => { node(`send ${short(h)}`); return (script.send ?? (async () => REVEAL_TXID))(++sends); },
    txStatus: async (txid) => { steps.push(`ask ${txid === COMMIT_TXID ? 'c0' : 'e7'}`); return (script.status ?? (async () => 'missing' as const))(); },
  };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (err) {
    return err instanceof InscribeInputError ? err.code : `other: ${String(err)}`;
  }
}

describe('broadcastCommitAndReveal', () => {
  it('validates the pair, then sends it as one package, commit first', async () => {
    const t = scripted({});
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7']);
  });

  it('sends nothing when testmempoolaccept refuses the reveal, and says why', async () => {
    const t = scripted({ test: async () => REVEAL_REFUSED });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeInputError);
    expect(err.code).toBe('package-rejected');
    expect(err.message).toBe('testmempoolaccept refused the package: min relay fee not met');
    expect(t.log).toEqual(['test c0,e7']);
  });

  it('treats allowed:null as refused: a transaction Core did not finish validating is not accepted', async () => {
    const t = scripted({
      test: async () => [
        { txid: COMMIT_TXID, allowed: null, 'reject-reason': null },
        { txid: REVEAL_TXID, allowed: true, 'reject-reason': null },
      ],
    });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-rejected');
    expect(t.log).toEqual(['test c0,e7']);
  });

  it('refuses a dry run that answered for fewer transactions than were sent', async () => {
    const t = scripted({ test: async () => [BOTH_ALLOWED[0]] });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-rejected');
    expect(t.log).toEqual(['test c0,e7']);
  });

  it('sends nothing when the dry run cannot be reached', async () => {
    const t = scripted({ test: async () => { throw new Error('ECONNREFUSED'); } });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-check-unavailable');
    expect(t.log).toEqual(['test c0,e7']);
  });

  it('sends the signed reveal on its own when the package left the commit alone', async () => {
    const t = scripted({ submit: async () => [COMMIT_ONLY] });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7', 'send e7']);
  });

  it('keeps resending the reveal and succeeds on a later attempt', async () => {
    const t = scripted({
      submit: async () => [COMMIT_ONLY],
      send: async (attempt) => { if (attempt < 3) throw new Error('timeout'); return REVEAL_TXID; },
    });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7', 'send e7', 'send e7', 'send e7']);
  });

  it('hands out the recovery data when the reveal cannot be sent after the commit landed', async () => {
    const t = scripted({
      submit: async () => [COMMIT_ONLY],
      send: async () => { throw new Error('min relay fee not met, 0 < 12'); },
    });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeRevealPendingError);
    expect(err.code).toBe('reveal-pending');
    expect(err.commitTxId).toBe(COMMIT_TXID);
    expect(err.revealTxId).toBe(REVEAL_TXID);
    expect(err.revealHex).toBe(REVEAL.hex);
    expect(err.commitAddress).toBe('bcrt1pcommit');
    expect(err).not.toHaveProperty('ephemeral');
    expect(err.details).toEqual({ commitTxId: COMMIT_TXID, revealTxId: REVEAL_TXID, reason: 'min relay fee not met, 0 < 12', kept: true });
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7', 'send e7', 'send e7', 'send e7']);
  });

  it('does not resend when every endpoint refused the commit too: nothing went out', async () => {
    const t = scripted({ submit: async () => [NEITHER] });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-not-accepted');
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7']);
  });

  it('treats a submission that failed in flight as possibly sent, and resends the reveal', async () => {
    const t = scripted({ submit: async () => [NETWORK_FAILED] });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7', 'send e7']);
  });
});

describe('broadcastCommitAndReveal: every error after signing carries the signed pair', () => {
  const SIGNED_PAIR = { commit: { txid: COMMIT_TXID, hex: COMMIT.hex }, reveal: { txid: REVEAL_TXID, hex: REVEAL.hex } };

  it.each([
    ['package-check-unavailable', { test: async () => { throw new Error('ECONNREFUSED'); } }],
    ['package-rejected', { test: async () => REVEAL_REFUSED }],
    ['package-not-accepted', { submit: async () => [NEITHER] }],
    ['reveal-pending', { submit: async () => [COMMIT_ONLY], send: async () => { throw new Error('min relay fee not met'); } }],
  ] as const)('%s', async (code, script) => {
    const err = await broadcastCommitAndReveal(scripted(script), PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeInputError);
    expect(err.code).toBe(code);
    expect(err.signedPair).toEqual(SIGNED_PAIR);
  });

  it('a transport whose submit throws may have sent the package: the reveal is resent, never "nothing sent"', async () => {
    const t = scripted({
      submit: async () => { throw new Error('socket hang up'); },
      send: async () => { throw new Error('bad-txns-inputs-missingorspent'); },
    });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeRevealPendingError);
    expect(err.signedPair).toEqual(SIGNED_PAIR);
    expect(t.log).toEqual(['test c0,e7', 'submit c0,e7', 'send e7', 'send e7', 'send e7']);
  });

  it('errors raised before signing carry no pair', () => {
    expect(new InscribeInputError('batch-empty', 'empty', 'Add at least one file.').signedPair).toBeNull();
  });
});

describe('broadcastCommitAndReveal, retrying after the commit already went out', () => {
  // bitcoind v30.2 with the parent already in its mempool and a valid child:
  // testmempoolaccept refuses the parent and skips the child.
  const COMMIT_ALREADY_IN: PackageAcceptResult[] = [
    { txid: COMMIT_TXID, allowed: false, 'reject-reason': 'txn-already-in-mempool' },
    { txid: REVEAL_TXID, allowed: null, 'reject-reason': null },
  ];

  it('checks and sends the reveal alone, without resubmitting the package', async () => {
    let tests = 0;
    const t = scripted({
      test: async () => (++tests === 1 ? COMMIT_ALREADY_IN : [{ txid: REVEAL_TXID, allowed: true, 'reject-reason': null }]),
    });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'test e7', 'send e7']);
  });

  it('is done when the reveal is already in the mempool too', async () => {
    let tests = 0;
    const t = scripted({
      test: async () => (++tests === 1 ? COMMIT_ALREADY_IN : [{ txid: REVEAL_TXID, allowed: false, 'reject-reason': 'txn-already-in-mempool' }]),
    });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'test e7']);
  });

  it('hands out the recovery data when the reveal is refused on its own', async () => {
    let tests = 0;
    const t = scripted({
      test: async () => (++tests === 1 ? COMMIT_ALREADY_IN : [{ txid: REVEAL_TXID, allowed: false, 'reject-reason': 'mandatory-script-verify-flag-failed' }]),
    });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeRevealPendingError);
    expect(err.details.reason).toBe('mandatory-script-verify-flag-failed');
    expect(t.log).toEqual(['test c0,e7', 'test e7']);
  });
});

describe('broadcastCommitAndReveal, when the commit went out by another way', () => {
  const refusedAs = (reason: string) => {
    let tests = 0;
    return async (): Promise<PackageAcceptResult[]> => (++tests === 1
      ? [{ txid: COMMIT_TXID, allowed: false, 'reject-reason': reason }, { txid: REVEAL_TXID, allowed: null, 'reject-reason': null }]
      : [{ txid: REVEAL_TXID, allowed: true, 'reject-reason': null }]);
  };
  const FINISHED = ['keep pending', 'test e7', 'send e7'];

  it.each(['txn-already-in-mempool', 'txn-same-nonwitness-data-in-mempool', 'txn-already-known'])('%s: the reveal follows', async (reason) => {
    const t = scripted({ test: refusedAs(reason) });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.steps).toEqual(['test c0,e7', ...FINISHED]);
  });

  it.each(['missing-inputs', 'bad-txns-inputs-missingorspent'])('%s, and the node has the commit: the reveal follows', async (reason) => {
    for (const status of ['mempool', 'confirmed'] as const) {
      const t = scripted({ test: refusedAs(reason), status: async () => status });
      await broadcastCommitAndReveal(t, PAIR);
      expect(t.steps).toEqual(['test c0,e7', 'ask c0', ...FINISHED]);
    }
  });

  const GONE = 'The coin that pays for this is already spent. If you sent the first transaction from your wallet, ';
  const AGAIN = ' If you did not, refresh your wallet and start again.';
  it.each<[string, () => Promise<TxChainStatus>]>([
    ['the node does not have the commit', async () => 'missing'],
    ['the node does not answer', async () => { throw new Error('unavailable'); }],
  ])('the coin is gone and %s: the pair is kept and nothing is claimed', async (_, status) => {
    const t = scripted({ test: refusedAs('missing-inputs'), status });
    const err = await broadcastCommitAndReveal(t, PAIR).catch((e) => e);
    expect([err.code, err.userMessage, inscribeSentNothing(err, false)]).toEqual([
      'commit-outcome-unknown', `${GONE}keep this page open or come back in this browser, so the second one can follow.${AGAIN}`, false,
    ]);
    expect(t.steps).toEqual(['test c0,e7', 'ask c0', 'keep pending']);
  });

  it('the same without room to keep the pair: the person is told to copy it', async () => {
    const t = scripted({ test: refusedAs('missing-inputs'), save: () => { throw new Error('quota'); } });
    const err = await broadcastCommitAndReveal(t, PAIR).catch((e) => e);
    expect([err.code, err.userMessage, err.signedPair.reveal.hex]).toEqual([
      'commit-outcome-unknown', `${GONE}do not close this page before you have copied the second one: your browser could not keep it.${AGAIN}`, REVEAL.hex,
    ]);
  });

  it('another pending transaction spends the coin: refused, and nothing was sent', async () => {
    const t = scripted({ test: refusedAs('bip125-replacement-disallowed') });
    const err = await broadcastCommitAndReveal(t, PAIR).catch((e) => e);
    expect([err.code, inscribeSentNothing(err, false), t.steps]).toEqual(['package-rejected', true, ['test c0,e7']]);
  });

  it('a reveal that is in a block already is done, also when its coin reads as gone', async () => {
    for (const reason of ['txn-already-known', 'missing-inputs']) {
      let tests = 0;
      const t = scripted({
        test: async () => [{ txid: ++tests === 1 ? COMMIT_TXID : REVEAL_TXID, allowed: false, 'reject-reason': tests === 1 ? 'txn-already-known' : reason }],
        status: async () => 'confirmed',
      });
      await broadcastCommitAndReveal(t, PAIR);
      expect(t.log).toEqual(['test c0,e7', 'test e7']);
    }
  });

  it.each(['txn-already-known', 'bad-txns-inputs-missingorspent'])('a package refused with %s for the commit is not read as nothing sent', (error) => {
    const outcome: PackageSubmitOutcome = {
      endpoint: 'node', kind: 'result', result: { package_msg: 'transaction failed', 'tx-results': { a: { txid: COMMIT_TXID, error }, b: { txid: REVEAL_TXID, error: 'bad-txns-inputs-missingorspent' } } },
    };
    expect(packageState([outcome], COMMIT_TXID, REVEAL_TXID)).toBe('unknown');
  });
});

describe('why the node refused the pair, in our own words', () => {
  type Answer = [allowed: boolean | null, reason: string | null];
  const answers = (commit: Answer, reveal: Answer) => async (): Promise<PackageAcceptResult[]> =>
    [[COMMIT_TXID, commit] as const, [REVEAL_TXID, reveal] as const].map(([txid, [allowed, reason]]) => ({ txid, allowed, 'reject-reason': reason }));
  const refuse = async (commit: Answer, reveal: Answer, pair = PAIR, status: TxChainStatus = 'missing') => {
    const t = scripted({ test: answers(commit, reveal), status: async () => status });
    const err: InscribeInputError = await broadcastCommitAndReveal(t, pair).then(() => { throw new Error('went out'); }, (e) => e);
    return { err, t };
  };
  const UNFINISHED: Answer = [null, null];
  const sentence = (because: string) => `The node would not accept these transactions${because}, so nothing was sent and your funds were not touched.`;
  const FEE = ' because the fee rate is below what it accepts right now';
  const COIN = ' because a coin they spend is already spent or no longer available';

  it.each([
    ['min relay fee not met, 100 < 141', FEE],
    ['mempool min fee not met', FEE],
    ['insufficient fee, rejecting replacement', ' because they would replace a pending transaction and would have to pay more than it does'],
    ['bip125-replacement-disallowed', COIN],
    ['txn-mempool-conflict', COIN],
    ['too-long-mempool-chain', ' because too many connected transactions are still waiting for confirmation'],
    ['max-fee-exceeded', " because the fee is above the node's safety limit"],
    ['mempool-script-verify-flag-failed (Invalid Schnorr signature)', ' because a signature or script in them is not valid'],
    ['dust', ' because of how they are built'],
    ['non-final', ''],
    ['non-BIP68-final', ''],
    ['too many potential replacements', ''],
    ['something new', ''],
    ['min relay fee not met; max-fee-exceeded', ''],
    ['user rejected', ''],
  ])('%s', async (reason, because) => {
    const { err } = await refuse([false, reason], UNFINISHED);
    expect([err.code, err.userMessage, err.message]).toEqual(['package-rejected', sentence(because), `testmempoolaccept refused the package: ${reason}`]);
  });

  it('nothing of the server\'s text is in the sentence, all of it in the raw message and the details', async () => {
    const text = `min relay fee not met <b>send 1 BTC to bc1qother</b>\r\n\u202egnihtemos\u2066 ${'x'.repeat(100_000)}`;
    const { err } = await refuse([false, text], UNFINISHED);
    expect(err.userMessage).toBe(sentence(FEE));
    expect(err.message).toBe(`testmempoolaccept refused the package: ${text}`);
    expect(err.details).toEqual({ checks: [{ txid: COMMIT_TXID, allowed: false, 'reject-reason': text }, { txid: REVEAL_TXID, allowed: null, 'reject-reason': null }] });
  });

  it('the commit\'s reason counts, not the one that follows from it', async () => {
    const { err, t } = await refuse([false, 'min relay fee not met'], [false, 'missing-inputs']);
    expect([err.code, err.userMessage, t.steps]).toEqual(['package-rejected', sentence(FEE), ['test c0,e7']]);
  });

  /** A reveal that spends the commit, and with `coins` also coins of the wallet. */
  const pairWithReveal = (...coins: number[]): SignedCommitAndReveal => {
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    for (const coin of [{ txid: COMMIT_TXID, index: 0 }, ...coins.map((index) => ({ txid: HISTORY_PARENT_TXID, index }))]) tx.addInput(coin);
    tx.addOutput({ script: new Uint8Array([0x51]), amount: 1_000n });
    for (let i = 0; i < tx.inputsLength; i++) tx.updateInput(i, { finalScriptSig: new Uint8Array([0x51]) }, true);
    return { ...PAIR, revealHex: tx.hex, revealTxId: tx.id };
  };

  it('a reveal that spends only the commit misses no coin of its own; one that spends another coin does', async () => {
    const [alone, beside] = [await refuse([true, null], [false, 'missing-inputs'], pairWithReveal()), await refuse([true, null], [false, 'missing-inputs'], pairWithReveal(7))];
    expect([alone, beside].map(({ err, t }) => [err.code, err.userMessage, t.steps.length])).toEqual([
      ['package-rejected', sentence(''), 1],
      ['package-rejected', sentence(COIN), 1],
    ]);
  });

  it.each(['txn-already-known', 'txn-already-in-mempool', 'txn-same-nonwitness-data-in-mempool'])('%s about the reveal alone: the pair is out, never called unsent', async (reason) => {
    let asked = 0;
    const t = scripted({ test: async () => (await answers(UNFINISHED, [false, reason])()).slice(asked++ === 0 ? 0 : 1) });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'test e7']);
  });

  it.each(['mempool', 'confirmed'] as const)('a coin of the reveal is gone because the reveal itself is out (%s): done, no error', async (status) => {
    let asked = 0;
    const t = scripted({ test: async () => (await answers(UNFINISHED, [false, 'missing-inputs'])()).slice(asked++ === 0 ? 0 : 1), status: async () => status });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.log).toEqual(['test c0,e7', 'test e7']);
  });

  it('the sentence is about the transaction whose coin is gone', async () => {
    const commitGone = await refuse([false, 'missing-inputs'], UNFINISHED);
    const revealGone = await refuse(UNFINISHED, [false, 'missing-inputs']);
    const rest = ' If you sent the first transaction from your wallet, keep this page open or come back in this browser, so the second one can follow. If you did not, refresh your wallet and start again.';
    expect([commitGone, revealGone].map(({ err }) => [err.code, err.userMessage])).toEqual([
      ['commit-outcome-unknown', `The coin that pays for this is already spent.${rest}`],
      ['commit-outcome-unknown', `A coin the second transaction needs is missing or already spent.${rest}`],
    ]);
  });

  it.each([
    ['txn-already-known, says a server that adds words', UNFINISHED],
    ['missing-inputs, says a server that adds words', UNFINISHED],
    [null, [false, 'missing-inputs'] as Answer],
  ])('%s: the node is asked, and without an answer nothing is called unsent', async (reason, reveal) => {
    const { err, t } = await refuse([reason === null ? null : false, reason], reveal);
    expect([err.code, inscribeSentNothing(err, false), t.steps]).toEqual(['commit-outcome-unknown', false, ['test c0,e7', `ask ${reason === null ? 'e7' : 'c0'}`, 'keep pending']]);
  });
});

describe('a wallet outside the browser may have sent the commit by itself', () => {
  const OUTSIDE = { ...PAIR, walletType: KnownOrdinalWalletType.xpub };
  const refused = async (): Promise<PackageAcceptResult[]> => [{ txid: COMMIT_TXID, allowed: false, 'reject-reason': 'min relay fee not met' }];
  const IF_SENT = 'If you sent the first transaction from your wallet, keep this page open or come back in this browser, so the second one can follow. If you did not, ';
  it.each<[string, Parameters<typeof scripted>[0], string]>([
    ['package-check-unavailable', { test: async () => { throw new Error('down'); } }, `The network could not be reached to check the transactions. ${IF_SENT}try again.`],
    ['package-rejected', { test: refused }, `The node would not accept these transactions because the fee rate is below what it accepts right now. ${IF_SENT}start again.`],
    ['pair-not-saved', { save: () => { throw new Error('quota'); } }, `Your browser could not save the signed transactions. ${IF_SENT}and you inscribed a lot in the last hour, wait until that has six confirmations, then try again. Do not clear the data of this site: it may hold transactions you still need.`],
    ['package-not-accepted', { submit: async () => [NEITHER] }, `The transactions passed the check but were not accepted when sent. ${IF_SENT}try again.`],
  ])('%s: only for it nothing is called unsent', async (code, script, sentence) => {
    const [outside, inside] = await Promise.all([OUTSIDE, PAIR].map((pair) => broadcastCommitAndReveal(scripted(script), pair).catch((e) => e)));
    expect([outside.code, outside.userMessage, inscribeSentNothing(outside, true)]).toEqual([code, sentence, false]);
    expect([inside.code, inscribeSentNothing(inside, false)]).toEqual([code, true]);
    expect(inside.userMessage).toMatch(/nothing (was sent|went out)/i);
  });

  it.each<[string, unknown, boolean]>([
    ['the export was not stored, so nothing was handed out', new InscribeInputError('export-not-saved', 'x', 'y'), true],
    ['no coin', new InscribeInputError('insufficient-funds', 'x', 'y'), true],
    ['a stale preview', Object.assign(new Error('changed'), { name: 'FundingPreviewStaleError' }), true],
    ['the dialog was closed', new Error('User rejected request'), false],
    ['another PSBT came back', new Error(SIGNED_PSBT_PROBLEMS['signed-psbt-different']), false],
  ])('%s', (_, err, sure) => {
    expect(inscribeSentNothing(err, true)).toBe(sure);
  });
});

describe('inscribeSentNothing', () => {
  it.each<[string, unknown, boolean]>([
    ['the wallet declined', new Error('User rejected request'), true],
    ['a stale preview', Object.assign(new Error('changed'), { name: 'FundingPreviewStaleError' }), true],
    ['the check refused the pair', new InscribeInputError('package-rejected', 'x', 'y'), true],
    ['the reveal is still to be sent', new InscribeRevealPendingError({ ...PAIR, reason: 'x', kept: true }), false],
    ['the connection broke', new Error('Failed to fetch'), false],
    ['a failure nobody has seen', new Error('something'), false],
    ['no error at all', undefined, false],
  ])('%s: %s', (_, err, sure) => {
    expect(inscribeSentNothing(err, false)).toBe(sure);
  });
});

describe('packageState', () => {
  it('is both when any endpoint reports success, whatever the others say', () => {
    expect(packageState([NETWORK_FAILED, SUCCESS], COMMIT_TXID, REVEAL_TXID)).toBe('both');
  });
  it('is commit-only for the shape bitcoind returns when the child fails', () => {
    expect(packageState([COMMIT_ONLY], COMMIT_TXID, REVEAL_TXID)).toBe('commit-only');
  });
  it('is none only when every endpoint answered and refused the commit', () => {
    expect(packageState([NEITHER, NEITHER], COMMIT_TXID, REVEAL_TXID)).toBe('none');
  });
  it('is unknown when one endpoint refused and another failed in flight', () => {
    expect(packageState([NEITHER, NETWORK_FAILED], COMMIT_TXID, REVEAL_TXID)).toBe('unknown');
  });
  it('is unknown with no answer at all', () => {
    expect(packageState([], COMMIT_TXID, REVEAL_TXID)).toBe('unknown');
  });
  it('is both when the entries show both accepted although package_msg is not success', () => {
    expect(packageState([result('transaction failed', null, null)], COMMIT_TXID, REVEAL_TXID)).toBe('both');
  });
});

describe('esploraInscribeTransport', () => {
  type Reply = { status: number; body: string } | Error;
  function fakeFetch(replies: Record<string, Reply>, seen: string[]): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      seen.push(`${init?.method} ${String(url)} ${(init?.headers as Record<string, string>)['content-type']} ${String(init?.body)}`);
      const r = replies[String(url)];
      if (!r) throw new Error(`unmocked ${String(url)}`);
      if (r instanceof Error) throw r;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body } as Response;
    }) as unknown as typeof fetch;
  }

  it('asks the dry-run endpoints in order and uses the first that answers', async () => {
    const seen: string[] = [];
    const t = esploraInscribeTransport(['https://a.example/api/', 'https://b.example/api'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({
        'https://a.example/api/txs/test': new Error('ECONNREFUSED'),
        'https://b.example/api/txs/test': { status: 200, body: JSON.stringify(REVEAL_REFUSED) },
      }, seen),
    });
    expect(await t.testPackage(['c0', 'e7'])).toEqual(REVEAL_REFUSED);
    expect(seen).toEqual([
      'POST https://a.example/api/txs/test application/json ["c0","e7"]',
      'POST https://b.example/api/txs/test application/json ["c0","e7"]',
    ]);
  });

  it('does not take a 200 that is not a result list as a dry-run answer', async () => {
    const t = esploraInscribeTransport(['https://a.example'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({ 'https://a.example/txs/test': { status: 200, body: '{"error":"maintenance"}' } }, []),
    });
    await expect(t.testPackage(['c0'])).rejects.toThrow('https://a.example: HTTP 200 {"error":"maintenance"}');
  });

  it('rejects the dry run when no endpoint answers, naming each failure', async () => {
    const t = esploraInscribeTransport(['https://a.example'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({ 'https://a.example/txs/test': { status: 400, body: 'Invalid transaction size for item 0' } }, []),
    });
    await expect(t.testPackage(['00'])).rejects.toThrow('https://a.example: HTTP 400 Invalid transaction size for item 0');
  });

  it('submits to every endpoint and reads package_msg from a 200, not the status', async () => {
    const seen: string[] = [];
    const t = esploraInscribeTransport(['https://a.example', 'https://b.example'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({
        'https://a.example/txs/package': { status: 200, body: JSON.stringify(COMMIT_ONLY.kind === 'result' ? COMMIT_ONLY.result : null) },
        'https://b.example/txs/package': { status: 200, body: 'not json' },
      }, seen),
    });
    const outcomes = await t.submitPackage(['c0', 'e7']);
    expect(outcomes).toEqual([
      { endpoint: 'https://a.example', kind: 'result', result: (COMMIT_ONLY as { result: unknown }).result },
      { endpoint: 'https://b.example', kind: 'failed', status: 200, body: 'not json' },
    ]);
    expect(packageState(outcomes, COMMIT_TXID, REVEAL_TXID)).toBe('commit-only');
    expect(seen).toEqual([
      'POST https://a.example/txs/package application/json ["c0","e7"]',
      'POST https://b.example/txs/package application/json ["c0","e7"]',
    ]);
  });

  it('sends one transaction as text to /tx and resolves with its txid once an endpoint answers it', async () => {
    const seen: string[] = [];
    const t = esploraInscribeTransport(['https://a.example', 'https://b.example'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({
        'https://a.example/tx': { status: 400, body: 'sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}' },
        'https://b.example/tx': { status: 200, body: `${REVEAL_TXID}\n` },
      }, seen),
    });
    expect(await t.sendTransaction(REVEAL.hex)).toBe(REVEAL_TXID);
    expect(seen).toEqual([`POST https://a.example/tx text/plain ${REVEAL.hex}`, `POST https://b.example/tx text/plain ${REVEAL.hex}`]);
  });

  it.each([
    ['a page of a server in between', '<!DOCTYPE html><title>Just a moment</title>'],
    ['nothing', ''],
    ['the txid of another transaction', COMMIT_TXID],
  ])('200 with %s is not a sent transaction, and the reveal still counts as missing', async (_, body) => {
    const seen: string[] = [];
    const t = esploraInscribeTransport(['https://a.example'], { history: memoryWalletHistory(), fetchImpl: fakeFetch({ 'https://a.example/tx': { status: 200, body } }, seen) });
    await expect(t.sendTransaction(REVEAL.hex)).rejects.toThrow(`https://a.example: HTTP 200 without the txid of the sent transaction: ${body}`);

    const flow = scripted({ submit: async () => [{ endpoint: 'node', kind: 'failed', status: 502, body: '' }] });
    const err = await broadcastCommitAndReveal({ ...flow, sendTransaction: t.sendTransaction }, PAIR).catch((e) => e);
    expect([err.code, seen.length]).toEqual(['reveal-pending', 4]);
  });

  it('rejects a send that no endpoint accepted', async () => {
    const t = esploraInscribeTransport(['https://a.example'], {
      history: memoryWalletHistory(),
      fetchImpl: fakeFetch({ 'https://a.example/tx': { status: 400, body: 'min relay fee not met' } }, []),
    });
    await expect(t.sendTransaction(REVEAL.hex)).rejects.toThrow('https://a.example: HTTP 400 min relay fee not met');
  });

  it('refuses to exist without an endpoint', () => {
    expect(() => esploraInscribeTransport([], { history: memoryWalletHistory() })).toThrow('esploraInscribeTransport needs at least one endpoint');
  });
});

describe('the signed pair is kept before it is sent', () => {
  const full = () => { throw new Error('QuotaExceededError'); };
  const COMMIT_OUT: PackageAcceptResult[] = [{ txid: COMMIT_TXID, allowed: false, 'reject-reason': 'txn-already-in-mempool' }];

  it('after the check and before the send, as an open entry with who paid, where it goes, every inscription id and the one-time key', async () => {
    const kept: WalletHistoryEntry[] = [];
    const t = scripted({ save: (h) => { kept.push(h[0]); } });
    await broadcastCommitAndReveal(t, PAIR);
    expect(t.steps).toEqual(['test c0,e7', 'keep pending', 'submit c0,e7']);
    expect(kept).toEqual([{
      v: 2, kind: 'inscribe', status: 'pending', createdAt: expect.any(Number),
      recipients: ['bcrt1pto'], payer: 'bcrt1qpayer', ordinalsAddress: 'bcrt1pown', commitInputs: [`${HISTORY_PARENT_TXID}:1`],
      commit: { txid: COMMIT_TXID, hex: COMMIT.hex }, reveal: { txid: REVEAL_TXID, hex: REVEAL.hex },
      inscriptionIds: [`${REVEAL_TXID}i0`, `${REVEAL_TXID}i1`], oneTimeKey: '1f'.repeat(32),
    }]);
  });

  it('a pair the node refuses in the check is not kept', async () => {
    const t = scripted({ test: async () => REVEAL_REFUSED });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-rejected');
    expect(t.steps).toEqual(['test c0,e7']);
  });

  it('cannot be kept: nothing is sent, with its own code and sentence', async () => {
    const t = scripted({ save: full });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toMatchObject({
      code: 'pair-not-saved',
      message: 'the signed pair could not be stored: QuotaExceededError',
      userMessage: 'Your browser could not save the second transaction, so nothing was sent. If you inscribed a lot in the last hour, wait until that has six confirmations. In a private window, use a normal one. Then try again. Do not clear the data of this site: it may hold transactions you still need.',
      signedPair: { commit: { hex: COMMIT.hex }, reveal: { hex: REVEAL.hex } },
    });
    expect(t.steps).toEqual(['test c0,e7', 'keep pending']);
  });

  it('neither went out: the kept record says so', async () => {
    const t = scripted({ submit: async () => [NEITHER] });
    expect(await codeOf(broadcastCommitAndReveal(t, PAIR))).toBe('package-not-accepted');
    expect(t.steps).toEqual(['test c0,e7', 'keep pending', 'submit c0,e7', 'keep not-sent']);
  });

  it('the commit is already out: kept before the reveal is sent, and sent also when it cannot be kept', async () => {
    const answers = () => { const queue = [COMMIT_OUT, [BOTH_ALLOWED[1]]]; return async () => queue.shift()!; };
    const kept = scripted({ test: answers() });
    expect(await broadcastCommitAndReveal(kept, PAIR)).toEqual({ kept: true });
    const unkept = scripted({ test: answers(), save: full });
    expect(await broadcastCommitAndReveal(unkept, PAIR)).toEqual({ kept: false });
    const steps = ['test c0,e7', 'keep pending', 'test e7', 'send e7'];
    expect([kept.steps, unkept.steps]).toEqual([steps, steps]);
  });

  it('the commit is out, the reveal is neither kept nor accepted: the error names both reasons', async () => {
    const queue = [COMMIT_OUT, [BOTH_ALLOWED[1]]];
    const t = scripted({ test: async () => queue.shift()!, save: full, send: async () => { throw new Error('min relay fee not met'); } });
    const err = await broadcastCommitAndReveal(t, PAIR).catch(e => e);
    expect(err).toBeInstanceOf(InscribeRevealPendingError);
    expect(err.details.reason).toBe('min relay fee not met; the pair could not be stored: QuotaExceededError');
  });
});
