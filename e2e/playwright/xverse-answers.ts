import type { Page } from '@playwright/test';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { Network, toScureNetwork } from '../../src/network';
import { verifyBip322Signature } from '../../src/wallet/verify-bip322-signature';
import type { XverseAppPrompt } from './xverse-app-wallet';

/**
 * What Xverse's provider answers, in the order `readXverseAnswers` asks.
 * One table for the real extension (`specs/xverse-answers.spec.ts`) and the
 * replica of the phone app (`e2e/pages/xverse-app.spec.ts`): where the two
 * disagree, the extension is right. Rows PHONE-01 to PHONE-04 of
 * `docs/wallet-providers-mapping.md`.
 */
export const XVERSE_ANSWERS = {
  connectDeclined: { rejected: 'cancel' },
  connect: {
    addresses: [
      { purpose: 'ordinals', addressType: 'p2tr', walletType: 'software', publicKeyBytes: 32, prefix: 'bcrt1p' },
      { purpose: 'payment', addressType: 'p2wpkh', walletType: 'software', publicKeyBytes: 33, prefix: 'bcrt1q' },
    ],
  },
  signTransactionDeclined: { rejected: 'cancel' },
  signTransaction: { fields: ['psbtBase64', 'txId'], txId: '', inputs: ['signed by the payment key, sighash 1', 'untouched'] },
  signPsbtDeclined: { envelope: ['error', 'id', 'jsonrpc'], error: { code: -32000, message: 'User rejected request to sign Psbt' } },
  signPsbt: { envelope: ['id', 'jsonrpc', 'result'], fields: ['psbt', 'txid'], txid: '', inputs: ['taproot signature of 64 bytes', 'untouched'] },
  signMessageDeclined: { envelope: ['error', 'id', 'jsonrpc'], error: { code: -32000, message: 'User rejected the request.' } },
  signMessage: {
    envelope: ['id', 'jsonrpc', 'result'], fields: ['address', 'messageHash', 'protocol', 'signature'],
    protocol: 'BIP322', addressIsOurs: true, messageHashBytes: 32, verified: true,
  },
  addListener: 'returns a function',
} as const;

type Outcome = { resolved: unknown } | { rejected: unknown };
interface Coin { txid: string; vout: number; value: number }

/** Starts `ask`, then lets the person approve or decline the window it opens. */
export type XversePerson = (ask: () => Promise<Outcome>, prompt: XverseAppPrompt, decision: 'approve' | 'decline') => Promise<Outcome>;

/** One call on the provider itself, past sats-connect. */
function call(page: Page, method: string, args: unknown[]): Promise<Outcome> {
  return page.evaluate(async ([name, params]) => {
    const provider = (window as unknown as { XverseProviders: { BitcoinProvider: Record<string, (...a: unknown[]) => Promise<unknown>> } }).XverseProviders.BitcoinProvider;
    return provider[name](...params).then(
      (resolved) => ({ resolved }),
      (reason: unknown) => ({ rejected: reason instanceof Error ? { error: reason.message } : reason }),
    );
  }, [method, args] as const);
}

/** The unsigned token sats-connect's legacy calls carry (`createUnsecuredToken`). */
function token(payload: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ typ: 'JWT', alg: 'none' })}.${part(payload)}.`;
}

/** What the wallet did to each input. */
function inputStates(psbt: string, paymentKey: string): string[] {
  const tx = btc.Transaction.fromPSBT(base64.decode(psbt));
  return Array.from({ length: tx.inputsLength }, (_, i) => {
    const input = tx.getInput(i);
    if (input.finalScriptWitness) return 'finalized';
    if (input.tapKeySig) return `taproot signature of ${input.tapKeySig.length} bytes`;
    const [signature] = input.partialSig ?? [];
    if (!signature) return 'untouched';
    return `signed by ${hex.encode(signature[0]) === paymentKey ? 'the payment key' : 'another key'}, sighash ${signature[1].at(-1)}`;
  });
}

const fields = (value: unknown) => Object.keys(value as object).sort();
const outcomeOf = (outcome: Outcome) => ('rejected' in outcome ? outcome : { envelope: fields(outcome.resolved), error: (outcome.resolved as { error?: unknown }).error });

/**
 * Asks the provider on `page` everything `XVERSE_ANSWERS` lists and returns
 * what came back in the table's form. `coinsFor` hands over one coin on each
 * address, both listed in every transaction; each request names one of them, so
 * the other shows whether the wallet keeps its hands off it.
 */
export async function readXverseAnswers(
  page: Page,
  person: XversePerson,
  coinsFor: (addresses: { payment: string; ordinals: string }) => Promise<{ payment: Coin; ordinals: Coin }>,
): Promise<Record<keyof typeof XVERSE_ANSWERS, unknown>> {
  const network = { type: 'Regtest' };
  const connect = () => call(page, 'connect', [token({ purposes: ['ordinals', 'payment'], message: 'Contract test', network })]);
  const connectDeclined = await person(connect, 'connect', 'decline');
  const connected = await person(connect, 'connect', 'approve');
  if (!('resolved' in connected)) throw new Error(`connect was refused: ${JSON.stringify(connected)}`);
  const { addresses } = connected.resolved as { addresses: Array<Record<'purpose' | 'addressType' | 'walletType' | 'publicKey' | 'address', string>> };
  const [ordinals, payment] = ['ordinals', 'payment'].map((purpose) => addresses.find((a) => a.purpose === purpose)!);

  const net = toScureNetwork(Network.Regtest);
  const coins = await coinsFor({ payment: payment.address, ordinals: ordinals.address });
  const script = (address: string) => btc.OutScript.encode(btc.Address(net).decode(address));
  const spend = (order: ReadonlyArray<'payment' | 'ordinals'>) => {
    const tx = new btc.Transaction();
    for (const which of order) {
      const own = which === 'payment' ? payment : ordinals;
      tx.addInput({
        txid: coins[which].txid, index: coins[which].vout,
        witnessUtxo: { script: script(own.address), amount: BigInt(coins[which].value) },
        ...(which === 'ordinals' ? { tapInternalKey: hex.decode(own.publicKey) } : {}),
      });
    }
    tx.addOutputAddress(ordinals.address, BigInt(coins.payment.value + coins.ordinals.value - 2_000), net);
    return base64.encode(tx.toPSBT());
  };

  const signTransaction = () => call(page, 'signTransaction', [token({
    network, message: 'Contract test', psbtBase64: spend(['payment', 'ordinals']), broadcast: false,
    inputsToSign: [{ address: payment.address, signingIndexes: [0], sigHash: 1 }],
  })]);
  const signPsbt = () => call(page, 'request', ['signPsbt', { psbt: spend(['ordinals', 'payment']), signInputs: { [ordinals.address]: [0] }, broadcast: false }]);
  const message = 'Contract test';
  const signMessage = () => call(page, 'request', ['signMessage', { address: ordinals.address, message, protocol: 'BIP322' }]);

  const signTransactionDeclined = await person(signTransaction, 'transaction', 'decline');
  const signedTransaction = await person(signTransaction, 'transaction', 'approve');
  const signPsbtDeclined = await person(signPsbt, 'transaction', 'decline');
  const signedPsbt = await person(signPsbt, 'transaction', 'approve');
  const signMessageDeclined = await person(signMessage, 'message', 'decline');
  const signedMessage = await person(signMessage, 'message', 'approve');

  /** The answer's own part, or the refusal as it came. */
  const told = (outcome: Outcome, read: (resolved: never) => unknown) => ('resolved' in outcome ? read(outcome.resolved as never) : outcome);
  return {
    connectDeclined,
    connect: { addresses: addresses
      .map(({ purpose, addressType, walletType, publicKey, address }) => ({ purpose, addressType, walletType, publicKeyBytes: publicKey.length / 2, prefix: address.slice(0, 6) }))
      .sort((a, b) => a.purpose.localeCompare(b.purpose)) },
    signTransactionDeclined,
    signTransaction: told(signedTransaction, (r: { psbtBase64: string; txId: string }) => ({ fields: fields(r), txId: r.txId, inputs: inputStates(r.psbtBase64, payment.publicKey) })),
    signPsbtDeclined: outcomeOf(signPsbtDeclined),
    signPsbt: told(signedPsbt, (r: { result?: { psbt: string; txid: string } }) => (r.result
      ? { envelope: fields(r), fields: fields(r.result), txid: r.result.txid, inputs: inputStates(r.result.psbt, payment.publicKey) } : r)),
    signMessageDeclined: outcomeOf(signMessageDeclined),
    signMessage: told(signedMessage, (r: { result?: { address: string; messageHash: string; signature: string; protocol: string } }) => (r.result
      ? {
        envelope: fields(r), fields: fields(r.result), protocol: r.result.protocol, addressIsOurs: r.result.address === ordinals.address,
        messageHashBytes: r.result.messageHash.length / 2,
        verified: verifyBip322Signature({ address: ordinals.address, message, signatureBase64: r.result.signature }).ok,
      } : r)),
    addListener: await page.evaluate(() => {
      const provider = (window as unknown as { XverseProviders: { BitcoinProvider: { addListener: (info: object) => unknown } } }).XverseProviders.BitcoinProvider;
      return `returns a ${typeof provider.addListener({ eventName: 'accountChange', cb: () => undefined })}`;
    }),
  };
}
