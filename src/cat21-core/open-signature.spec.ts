/**
 * @test-kind unit
 * Real:   OpenSignature, run and run$
 * Faked:  the connected wallet, and the work: a signature and a request the test answers by hand
 * Proves: run and run$ keep the same promises about a wallet that leaves or refuses, a request that is given up and the
 *         way back that ends with sending; a page that unsubscribes stops an unsent request and never a sent one
 */
import { describe, expect, it } from '@jest/globals';
import { concatMap, firstValueFrom, map, Observable, Subject, tap, throwError } from 'rxjs';

import type { WalletIdentityFields } from '../wallet/wallet-identity.js';
import { WalletRequestError } from '../wallet/wallet-error.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { OpenSignature, REQUEST_LEFT_OPEN, WalletLeftError, type BeforeSending } from './open-signature.js';

const WALLET: WalletIdentityFields = { type: 'xverse', ordinalsAddress: 'bc1p-a', paymentAddress: 'bc1q-a' } as WalletIdentityFields;
const OTHER: WalletIdentityFields = { ...WALLET, ordinalsAddress: 'bc1p-b' };

type Work = (beforeSending: BeforeSending, beforeNextRequest: () => void) => Observable<string>;
/** Both ways to start the same work; the outcome as text. */
const WAYS: Array<[string, (o: OpenSignature, work: Work, wallet?: WalletIdentityFields) => Promise<string>]> = [
  ['run', (o, work, wallet = WALLET) => o.run(wallet, (before, next) => firstValueFrom(work(before, next)))],
  ['run$', (o, work, wallet = WALLET) => firstValueFrom(o.run$(wallet, work))],
];

function setup() {
  const page = { wallet: WALLET as WalletIdentityFields | null };
  const o = new OpenSignature(() => page.wallet, 'published');
  const signature = new Subject<string>();
  const answer = new Subject<string>();
  const log: string[] = [];
  /** Signs, then sends: both wait for the test. */
  const work: Work = (beforeSending) => {
    log.push('asked');
    return signature.pipe(
      tap(() => { beforeSending(); log.push('sent'); }),
      concatMap((signed) => answer.pipe(map((a) => `${signed} ${a}`))),
      tap((result) => log.push(`result ${result}`)),
    );
  };
  const isOpen = () => !('state' in o.hold({ state: 'x' }));
  return { page, o, signature, answer, log, work, isOpen };
}
const outcomeOf = (p: Promise<string>) => p.then((value) => ({ value }), (err: unknown) => ({ left: err instanceof WalletLeftError, message: (err as Error).message }));
const LEFT = { left: true, message: new WalletLeftError('published').message };

describe.each(WAYS)('%s', (_, start) => {
  it('signs, sends and hands on the result, with the request closed again', async () => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, t.work));
    const during = t.isOpen();
    t.signature.next('signed');
    t.answer.next('ok');
    expect([during, await outcome, t.isOpen(), t.log]).toEqual([true, { value: 'signed ok' }, false, ['asked', 'sent', 'result signed ok']]);
  });

  it('a wallet that is not connected any more is not asked', async () => {
    const t = setup();
    t.page.wallet = OTHER;
    expect([await outcomeOf(start(t.o, t.work)), t.log, t.isOpen()]).toEqual([LEFT, [], false]);
  });

  it.each([['disconnected', null], ['switched', OTHER]])('a wallet %s before it signed sends nothing', async (_name, now) => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, t.work));
    t.page.wallet = now;
    t.signature.next('signed');
    expect([await outcome, t.log, t.isOpen()]).toEqual([LEFT, ['asked'], false]);
  });

  it('giving up ends the request, and a late signature sends nothing, also with the wallet back', async () => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, t.work));
    t.page.wallet = OTHER;
    const { requestLeftOpen } = t.o.hold({});
    const gaveUp = t.o.abandon();
    t.page.wallet = WALLET;
    t.signature.next('signed');
    expect([requestLeftOpen, gaveUp, await outcome, t.log, t.isOpen()]).toEqual([REQUEST_LEFT_OPEN.switched, true, LEFT, ['asked'], false]);
  });

  it('no giving up while the wallet is still connected, and none once sending began', async () => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, t.work));
    const connected = t.o.abandon();
    t.signature.next('signed');
    t.page.wallet = null;
    const sending = t.o.abandon();
    t.answer.next('ok');
    expect([connected, sending, await outcome]).toEqual([false, false, { value: 'signed ok' }]);
  });

  it('a failure comes out unchanged and closes the request, also one thrown before anything was asked', async () => {
    const t = setup();
    const refused = await outcomeOf(start(t.o, () => throwError(() => new Error('refused'))));
    const thrown = await outcomeOf(start(t.o, () => { throw new Error('no signer'); }));
    expect([refused, thrown, t.isOpen()]).toEqual([{ left: false, message: 'refused' }, { left: false, message: 'no signer' }, false]);
  });

  describe('the wallet refuses', () => {
    const REFUSALS: Array<[string, Error]> = [
      ['a rejection by its text', new Error('User rejected request')],
      ['a WalletRequestError', new WalletRequestError('Request was cancelled', { code: null, walletMessage: null })],
    ];
    /** What the page hears when `asked` answers with `err` after `change`. */
    const heard = async (err: Error, change: (t: ReturnType<typeof setup>) => void, asked = WALLET) => {
      const t = setup();
      t.page.wallet = asked;
      const outcome = start(t.o, t.work, asked).then(() => null, (e: unknown) => e as Error);
      change(t);
      (t.log.includes('sent') ? t.answer : t.signature).error(err);
      return { err: await outcome, open: t.isOpen() };
    };

    it.each(REFUSALS.flatMap(([what, err]) => [[what, 'disconnected', err, null], [what, 'switched', err, OTHER]] as const))('%s, after it was %s: the wallet left, with the refusal as its cause', async (_what, _how, err, now) => {
      const got = await heard(err, (t) => { t.page.wallet = now; });
      expect([got.err, got.err?.message, got.err?.cause, got.open]).toEqual([expect.any(WalletLeftError), LEFT.message, err, false]);
      expect(got.err?.cause).toBe(err);
    });

    it.each(REFUSALS)('%s, still connected or connected again: the refusal itself', async (_what, err) => {
      expect((await heard(err, () => {})).err).toBe(err);
      expect((await heard(err, (t) => { t.page.wallet = null; t.page.wallet = WALLET; })).err).toBe(err);
    });

    it.each(REFUSALS)('%s, once sending began: the refusal itself', async (_what, err) => {
      expect((await heard(err, (t) => { t.signature.next('signed'); t.page.wallet = null; })).err).toBe(err);
    });

    it.each(REFUSALS)('%s, from a wallet outside the browser that may have sent it: the refusal itself', async (_what, err) => {
      const outside = { ...WALLET, type: KnownOrdinalWalletType.xpub };
      expect((await heard(err, (t) => { t.page.wallet = null; }, outside)).err).toBe(err);
    });

    it('a check of the SDK that fails after the wallet left keeps its own words', async () => {
      const err = new Error('Your wallet returned a different transaction than the one it was asked to sign, so nothing was published.');
      expect((await heard(err, (t) => { t.page.wallet = null; })).err).toBe(err);
    });
  });

  it('a wallet that left is not asked a second time', async () => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, (_before, beforeNextRequest) => t.signature.pipe(tap(() => { beforeNextRequest(); t.log.push('asked again'); }))));
    t.page.wallet = OTHER;
    t.signature.next('first');
    expect([await outcome, t.log, t.isOpen()]).toEqual([LEFT, [], false]);
  });

  it('a retry whose first transaction is out goes on without the wallet', async () => {
    const t = setup();
    const outcome = outcomeOf(start(t.o, (beforeSending) => t.signature.pipe(tap(() => beforeSending(true)))));
    t.page.wallet = null;
    t.signature.next('resent');
    expect(await outcome).toEqual({ value: 'resent' });
  });
});

describe('run$ and its subscription', () => {
  it('starts with the subscription, and once for each', () => {
    const t = setup();
    const request = t.o.run$(WALLET, t.work);
    const before = [t.isOpen(), [...t.log]];
    request.subscribe().unsubscribe();
    request.subscribe().unsubscribe();
    expect([before, t.log]).toEqual([[false, []], ['asked', 'asked']]);
  });

  it('is closed when the page hears the result, so the page can write its snapshot', () => {
    const t = setup();
    const heard: unknown[] = [];
    t.o.run$(WALLET, t.work).subscribe({ next: () => heard.push(t.o.hold({ state: 'success' })), complete: () => heard.push('complete') });
    t.signature.next('signed');
    t.answer.next('ok');
    expect(heard).toEqual([{ state: 'success', requestLeftOpen: null, isSigned: false }, 'complete']);
  });

  it('unsubscribed before sending: the request is closed, the work is let go, and a late signature sends nothing', () => {
    const t = setup();
    let handed: BeforeSending = () => {};
    const sub = t.o.run$(WALLET, (beforeSending, next) => { handed = beforeSending; return t.work(beforeSending, next); }).subscribe();
    sub.unsubscribe();
    t.signature.next('signed');
    expect([t.isOpen(), t.signature.observed, t.log]).toEqual([false, false, ['asked']]);
    // Work that does not listen to its subscription, such as a promise, is stopped here.
    expect(() => handed()).toThrow(WalletLeftError);
  });

  it('given up: the work is let go at once, so nothing in it hears a late signature', () => {
    const t = setup();
    const heard: string[] = [];
    t.o.run$(WALLET, () => t.signature.pipe(tap((signed) => t.log.push(`kept ${signed}`)))).subscribe({ error: (err: Error) => heard.push(err.name) });
    t.page.wallet = null;
    t.o.abandon();
    const observed = t.signature.observed;
    t.signature.next('signed');
    expect([observed, t.log, heard]).toEqual([false, [], ['WalletLeftError']]);
  });

  it('unsubscribed while sending: the request runs to its result, stays open until then, and the page hears nothing', () => {
    const t = setup();
    const heard: string[] = [];
    const sub = t.o.run$(WALLET, t.work).subscribe((r) => heard.push(r));
    t.signature.next('signed');
    sub.unsubscribe();
    const during = [t.answer.observed, t.isOpen()];
    t.answer.next('ok');
    expect([during, t.log, t.isOpen(), heard]).toEqual([[true, true], ['asked', 'sent', 'result signed ok'], false, []]);
  });
});
