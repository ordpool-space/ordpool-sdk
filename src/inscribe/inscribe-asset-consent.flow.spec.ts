/**
 * @test-kind unit
 * Real:   readActionInputs, readInscribeLeaving, inscribeAndBroadcast (build
 *         and the check before signing), simulateInscribe and executeInscribe
 * Faked:  the content scan and the cat coin read (ContentScanPort,
 *         CatUtxoContentPort), the wallet's signature (a prompt spy), the
 *         broadcast transport
 * Proves: what leaves with the coin holding the chosen sat is read with
 *         positions (a failed or behind read is unchecked, an asset without a
 *         position is refused outright, an inscription on the chosen sat is a
 *         reinscription); the engine signs nothing for an unread or
 *         unconfirmed coin; the core previews the request and executes only
 *         with its token; an agent is told to try an unread coin again only
 *         when every coin of the request is one nobody could read just now.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';

import { shortenIdentifier } from '../format/short-id.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { normalizeInscriptionId, parseCatId, type CatUtxoContent, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import type { ContentScanPort, UtxoAssetDetail } from '../cat21-core/ports.js';
import { afterSomethingFound } from '../cat21-core/unanswered-read.js';
import { executeInscribe, simulateInscribe, type InscribeCoreParams } from '../cat21-core/inscribe.core.js';
import { consentRequestsOf, readActionInputs } from './inscribe-asset-consent.js';
import { inscribeAndBroadcast } from './inscribe-orchestrator.js';
import { InscribeInputError } from './inscribe-errors.js';
import { keepNumbersOnOneLine as nb } from '../format/mempool-format.js';

const NETWORK = Network.Mainnet;
const scure = toScureNetwork(NETWORK);
const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const paymentAddress = btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scure, true).address!;
const OWNER_PRIV = new Uint8Array(32).fill(0xef);
const owner = btc.p2tr(schnorr.getPublicKey(OWNER_PRIV), undefined, scure, true);
/** Someone else's address (the generator point's x-only key). */
const FOREIGN = btc.p2tr(hex.decode('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), undefined, scure).address!;

const SAT_TXID = 'e'.repeat(64);
const OUTPOINT = `${SAT_TXID}:0`;
const CHOSEN = 5_000;
const INSC = normalizeInscriptionId(`${'c'.repeat(64)}i0`);
const OTHER = normalizeInscriptionId(`${'b'.repeat(64)}i0`);
const satpoint = (offset: number) => `${SAT_TXID}:0:${offset}`;

const NOTHING: UtxoAssetDetail = {
  inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
};
const scanSaying = (detail: Partial<UtxoAssetDetail> | 'clean' | Error): ContentScanPort => ({
  classify: async (outpoint) => {
    if (outpoint !== OUTPOINT || detail === 'clean') return 'clean';
    if (detail instanceof Error) throw detail;
    return { verdict: 'has-assets', assets: { ...NOTHING, ...detail } };
  },
});
const readSaying = (content: Partial<CatUtxoContent> | Error): CatUtxoContentPort => ({
  inspectCatUtxo: async () => {
    if (content instanceof Error) throw content;
    return { indexed: true, assets: [], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false, ...content };
  },
});
const inscriptionAt = (id: string, offset: number) => ({ kind: 'inscription' as const, inscriptionId: normalizeInscriptionId(id), number: 7, satpoint: satpoint(offset), sat: 1_000_000 + offset });
const satSourceExpected = { role: 'sat-source' as const, txid: SAT_TXID, vout: 0, offset: CHOSEN };

describe('readActionInputs reads what leaves with positions', () => {
  it('a clean coin leaves nothing and is not read', async () => {
    const read = jest.fn(async () => { throw new Error('not read'); });
    await expect(readActionInputs(scanSaying('clean'), { inspectCatUtxo: read }, [satSourceExpected])).resolves.toEqual({ leavings: [], chosenRareSat: null });
    expect(read).not.toHaveBeenCalled();
  });

  it('an inscription elsewhere on the coin is placed at its offset', async () => {
    const { leavings: [l] } = await readActionInputs(scanSaying({ inscriptionIds: [OTHER] }), readSaying({ assets: [inscriptionAt(OTHER, 9_000)] }), [satSourceExpected]);
    expect({ placed: l.placed, unchecked: l.unchecked }).toEqual({
      placed: [{ kind: 'inscription', id: OTHER, link: { kind: 'inscription', ref: OTHER }, text: `Inscription ${OTHER}`, offset: 9_000n, onChosenSat: false }], unchecked: false,
    });
  });

  it('an inscription on the chosen sat is a reinscription', async () => {
    const { leavings: [l] } = await readActionInputs(scanSaying({ inscriptionIds: [INSC] }), readSaying({ assets: [inscriptionAt(INSC, CHOSEN)] }), [satSourceExpected]);
    expect(l.placed).toEqual([{ kind: 'inscription', id: INSC, link: { kind: 'inscription', ref: INSC }, text: `Inscription ${INSC}`, offset: BigInt(CHOSEN), onChosenSat: true }]);
  });

  it('a cat on the chosen sat is on the landing sat too, as a cat', async () => {
    const catId = parseCatId('a'.repeat(64));
    const { leavings: [l] } = await readActionInputs(
      scanSaying({ catIds: [catId], cats: [{ catId, number: 0, sat: null }] }),
      readSaying({ assets: [{ kind: 'cat', catId, number: 0, satpoint: satpoint(CHOSEN), sat: null }] }),
      [satSourceExpected],
    );
    expect(l.placed).toEqual([{ kind: 'cat', id: catId, link: { kind: 'cat', ref: '0' }, text: 'Cat #0', offset: BigInt(CHOSEN), onChosenSat: true }]);
  });

  it.each<[string, ContentScanPort, CatUtxoContentPort]>([
    ['a scan that failed', scanSaying(new Error('ord down')), readSaying({})],
    ['a read that failed', scanSaying({ inscriptionIds: [OTHER] }), readSaying(new Error('ord down'))],
    ['an index behind', scanSaying({ inscriptionIds: [OTHER] }), readSaying({ indexed: false })],
    ['a named inscription the read misses', scanSaying({ inscriptionIds: [OTHER] }), readSaying({ assets: [] })],
    ['a partial scan', scanSaying({ inscriptionIds: [OTHER], incomplete: true }), readSaying({ assets: [inscriptionAt(OTHER, 9_000)] })],
  ])('%s: the whole coin is unchecked', async (_name, scan, read) => {
    const { leavings: [l] } = await readActionInputs(scan, read, [satSourceExpected]);
    expect(l.unchecked).toBe(true);
  });

  it('an asset the index cannot place is refused outright, no confirmation lifts it', async () => {
    const unplaced = { ...inscriptionAt(OTHER, 0), satpoint: null };
    await expect(readActionInputs(scanSaying({ inscriptionIds: [OTHER] }), readSaying({ assets: [unplaced] }), [satSourceExpected]))
      .rejects.toMatchObject({ code: 'action-input-carries-assets', details: { role: 'sat-source', outpoint: OUTPOINT } });
  });

  it('a parent keeps its own rule: missing, it is refused', async () => {
    await expect(readActionInputs(scanSaying('clean'), readSaying({}), [{ role: 'parent', txid: SAT_TXID, vout: 0, offset: -1, parentInscriptionId: INSC }]))
      .rejects.toMatchObject({ code: 'parent-not-found' });
  });
});

const source = () => ({
  txid: SAT_TXID, vout: 0, value: 20_000, scriptPubKey: owner.script,
  tapInternalKey: schnorr.getPublicKey(OWNER_PRIV), address: owner.address!, offset: CHOSEN,
});
const engineArgs = () => ({
  walletType: KnownOrdinalWalletType.xpub,
  paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 100_000, status: { confirmed: true } },
  paymentPublicKey: secp256k1.getPublicKey(PAYMENT_PRIV, true),
  paymentAddress,
  recipientAddress: FOREIGN,
  body: new TextEncoder().encode('onto a chosen sat'),
  contentType: 'text/plain',
  postageSats: 600,
  satSource: source(),
  feeRatePerVbyte: 3,
  network: NETWORK,
  transport: recordingInscribeTransport(),
});
const signingPrompt = () => jest.fn((unsigned: { base64: string }) => {
  const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
  psbt.signIdx(OWNER_PRIV, 0);
  psbt.signIdx(PAYMENT_PRIV, 1);
  psbt.finalize();
  return of(base64.encode(psbt.toPSBT(0)));
});

describe('the engine signs nothing for an unread or unconfirmed action input', () => {
  it('a sat source without actionInputs: refused before the wallet is asked', async () => {
    const prompt = signingPrompt();
    // The type requires actionInputs; a caller that bypasses it still gets the runtime refusal.
    const unread = { ...engineArgs(), promptForSignedPsbt: prompt } as unknown as Parameters<typeof inscribeAndBroadcast>[0];
    await expect(firstValueFrom(inscribeAndBroadcast(unread)))
      .rejects.toMatchObject({ code: 'action-input-unchecked' });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('something leaving, not confirmed: refused with the request, before the wallet is asked; confirmed, it signs', async () => {
    const { leavings } = await readActionInputs(scanSaying({ inscriptionIds: [OTHER] }), readSaying({ assets: [inscriptionAt(OTHER, CHOSEN + 10)] }), [satSourceExpected]);
    const prompt = signingPrompt();
    let thrown: unknown;
    try {
      await firstValueFrom(inscribeAndBroadcast({ ...engineArgs(), ordinalsAddress: 'bc1pown', actionInputs: { leavings }, promptForSignedPsbt: prompt }));
    } catch (err) {
      thrown = err;
    }
    expect(prompt).not.toHaveBeenCalled();
    const [request] = consentRequestsOf(thrown as InscribeInputError);
    expect(request.statements).toEqual([nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the recipient (${FOREIGN}).`)]);

    await firstValueFrom(inscribeAndBroadcast({ ...engineArgs(), ordinalsAddress: 'bc1pown', actionInputs: { leavings, assetConsents: [{ token: request.token }] }, promptForSignedPsbt: prompt }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

describe('the core previews the request and executes only with its token', () => {
  const params = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => {
    const { transport: _t, paymentOutput: _p, ...rest } = engineArgs();
    return { ...rest, ...over };
  };
  const ports = {
    utxos: { spendableUtxos: async () => [{ txid: 'd'.repeat(64), vout: 0, value: 100_000 }] },
    scan: scanSaying({ inscriptionIds: [OTHER] }),
    catUtxoContent: readSaying({ assets: [inscriptionAt(OTHER, CHOSEN + 10)] }),
  };

  it('simulate refuses with the request; with its token it is ready and carries the request', async () => {
    const err = await simulateInscribe(params(), ports).then(() => null, (e: unknown) => e);
    const [request] = consentRequestsOf(err as InscribeInputError);
    expect({ code: (err as InscribeInputError).code, statements: request.statements })
      .toEqual({ code: 'action-input-carries-assets', statements: [nb(`I know that Inscription ${shortenIdentifier(OTHER)} goes to the recipient (${FOREIGN}).`)] });
    const sim = await simulateInscribe(params({ assetConsents: [{ token: request.token }] }), ports);
    expect({ status: sim.status, requests: sim.assetConsentRequests }).toEqual({ status: 'ready', requests: [request] });
  });

  const NEEDED = 'This needs a confirmation by the person who owns the wallet, so nothing was signed. Do not send this again on your own. What has to be confirmed: ';
  const AGAIN = 'The contents of a coin could not be read just now, so nothing was signed. Try the same request again later. If the coin still cannot be read then, stop: only the person who owns the wallet can decide. What they would have to confirm: ';
  const FUNDING = { txid: 'd'.repeat(64), vout: 0, value: 100_000 };
  const down = new Error('ord down');
  it.each<[string, Error, Error | string, string]>([
    ['neither can be read', down, down, AGAIN],
    ['the chosen sat\'s coin cannot be read, the paying one carries an inscription', down, OTHER, NEEDED],
    ['neither can be read, but something was found on the first', afterSomethingFound(new Error('ord down')) as Error, down, NEEDED],
  ])('an agent, two coins to confirm: %s', async (_name, onSource, onFunding, sentence) => {
    // Its last sat goes to the miner.
    const placed = { ...inscriptionAt(OTHER, 0), satpoint: `${FUNDING.txid}:0:${FUNDING.value - 1}` };
    const err = await simulateInscribe(params({ selectedFundingUtxo: { ...FUNDING, bucket: 'failed' } }), {
      ...ports,
      scan: { classify: async (outpoint) => { throw outpoint === OUTPOINT ? onSource : down; } },
      catUtxoContent: { inspectCatUtxo: async () => {
        if (onFunding instanceof Error) throw onFunding;
        return { indexed: true, assets: [placed], runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, spent: false };
      } },
    }).then(() => null, (e: unknown) => e);
    const statements = consentRequestsOf(err as InscribeInputError).flatMap((r) => r.statements);
    expect([statements.length, (err as InscribeInputError).agentMessage]).toEqual([2, `${sentence}${statements.join(' ').replace(shortenIdentifier(OTHER), OTHER)}`]);
  });

  it('execute with the token reaches the wallet; without it, it does not', async () => {
    const err = await simulateInscribe(params(), ports).then(() => null, (e: unknown) => e);
    const [request] = consentRequestsOf(err as InscribeInputError);
    const promptless = jest.fn(async (u: { base64: string }) => {
      const psbt = btc.Transaction.fromPSBT(base64.decode(u.base64));
      psbt.signIdx(OWNER_PRIV, 0);
      psbt.signIdx(PAYMENT_PRIV, 1);
      psbt.finalize();
      return base64.encode(psbt.toPSBT(0));
    });
    await expect(executeInscribe({ ...params(), ordinalsAddress: 'bc1pown' }, { ...ports, transport: recordingInscribeTransport(), promptForSignedPsbt: promptless }, { assetSpend: 'refuse' }))
      .rejects.toMatchObject({ code: 'action-input-carries-assets' });
    expect(promptless).not.toHaveBeenCalled();
    await executeInscribe({ ...params({ assetConsents: [{ token: request.token }] }), ordinalsAddress: 'bc1pown' }, { ...ports, transport: recordingInscribeTransport(), promptForSignedPsbt: promptless }, { assetSpend: 'refuse' });
    expect(promptless).toHaveBeenCalledTimes(1);
  });

  it('a cat on the chosen sat\'s coin elsewhere, to the wallet\'s own address: nothing leaves, nothing to confirm', async () => {
    const cat = { kind: 'cat' as const, catId: parseCatId('a'.repeat(64)), number: 3, satpoint: satpoint(CHOSEN + 10), sat: 1 };
    const sim = await simulateInscribe(params({ recipientAddress: owner.address! }), {
      ...ports,
      scan: scanSaying({ catIds: [cat.catId], cats: [{ catId: cat.catId, number: 3, sat: null }] }),
      catUtxoContent: readSaying({ assets: [cat] }),
    });
    expect({ status: sim.status, requests: sim.assetConsentRequests }).toEqual({ status: 'ready', requests: [] });
  });
});
