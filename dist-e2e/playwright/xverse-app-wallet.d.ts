import type { BrowserContext } from '@playwright/test';
/**
 * A replica of the provider Xverse puts on a page, for the part no test
 * browser can run: the in-app browser of Xverse's phone app. It signs for real
 * with regtest keys, on regtest only.
 *
 * What it answers follows the rows PHONE-01 to PHONE-06 of
 * `docs/wallet-providers-mapping.md`; `XVERSE_ANSWERS` (`xverse-answers.ts`)
 * holds the same answers for the replica and for the real extension. A request
 * no row covers ends the test instead of getting an invented answer.
 *
 * What it cannot show: whether the real app accepts the link, and whether the
 * app's own browser answers like the extension.
 */
/** What a person can be asked in a wallet window. */
export type XverseAppPrompt = 'connect' | 'transaction' | 'message';
/** One call the page made, as it arrived; a legacy call's token is shown decoded. */
export interface XverseAppRequest {
    method: string;
    params: unknown;
}
export interface XverseAppWalletOptions {
    /** 32 bytes; default: a fresh key. Test keys only. */
    paymentKey?: Uint8Array;
    /** 32 bytes; default: a fresh key. Test keys only. */
    ordinalsKey?: Uint8Array;
    /** Told of a request no mapping row covers. Default: thrown outside the page's call, which fails the running Playwright test. */
    onUnsupported?: (error: Error) => void;
}
export interface XverseAppAddress {
    address: string;
    publicKey: string;
    purpose: 'payment' | 'ordinals';
    addressType: 'p2wpkh' | 'p2tr';
    walletType: 'software';
}
/** How a provider call ends: legacy calls reject with a bare string, `request` always resolves. */
export type XverseAppOutcome = {
    resolve: unknown;
} | {
    reject: unknown;
};
export interface XverseAppWallet {
    /** The current account; they change with `changeAccount()`. */
    readonly paymentAddress: string;
    readonly paymentPublicKey: string;
    readonly ordinalsAddress: string;
    /** x-only, 32 bytes. */
    readonly ordinalsPublicKey: string;
    readonly requests: readonly XverseAppRequest[];
    /** The person declines the next prompt of this kind; every other prompt is approved. */
    decline(prompt: XverseAppPrompt): void;
    /** Moves to a new account with fresh keys and tells every open page (`accountChange`). */
    changeAccount(): Promise<void>;
    /** Puts the provider on every page of `context`. Call it before the first `goto`. */
    install(context: BrowserContext): Promise<void>;
    /** One provider call, without a browser. */
    answer(method: string, args: readonly unknown[]): XverseAppOutcome;
}
export declare function createXverseAppWallet(options?: XverseAppWalletOptions): XverseAppWallet;
//# sourceMappingURL=xverse-app-wallet.d.ts.map