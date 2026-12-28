# CLAUDE.md

`ordpool-sdk` is the domain library for the ordpool family: one layer above
[`ordpool-parser`](https://github.com/ordpool-space/ordpool-parser), which
extracts artifacts from raw transactions. The SDK does what needs a network or
holds side-effecting logic: PSBT builders, the bid validator, the funding
policy, REST wrappers, per-wallet signers.

MIT, framework-agnostic (RxJS backs the stateful clients' reactivity; RxJS is
not a framework), Node and browser. No npm publish: consumers pin a git sha.
Family-wide rules live in [`/Work/ordpool/CLAUDE.md`](../../CLAUDE.md); this
file is what is local to the SDK.

## Entry points

| Entry point | Barrel | Output | For |
|---|---|---|---|
| `ordpool-sdk` | `src/index.ts` | `dist/index.js` + `dist/index.d.ts` | cat21.space, cubes, ordpool frontends |
| `ordpool-sdk/core` | `src/core.ts` | `dist/core.js` + `dist/core.d.ts` | cat21-wallet |
| `/cat21-validation`, `/cat21-session`, `/network`, `/funding-view`, `/testing` | per-domain barrels | `dist/**` ESM + `dist-cjs/**` behind `require` | cat21-indexer's backend, any server, CommonJS test runners |
| `/cat21-fee`, `/cat21-protocol`, `/cat21-script`, `/cat21-share`, `/family`, `/format`, `/inscribe-fee`, `/inscribe-validation`, `/rune` | per-domain barrels | `dist/**` ESM only | bundler consumers |
| `/e2e`, `/e2e/stack` | `e2e/` barrels | committed `dist-e2e/**` | consumers' Playwright suites |

One ESM build (`tsconfig.lib.json`, `src/**/*.ts`), plus a CommonJS emit for the `require` subpaths (`tsconfig.server-cjs.json`) and the committed `dist-e2e/` (`tsconfig.e2e.json`). The `exports` map in `package.json` is the full list. The barrels alone decide what each entry exposes, so a compiled file that is not re-exported is unreachable there.

```ts
import { Cat21Service, buildCat21TransferPsbt } from 'ordpool-sdk';   // bundler
import { buildCat21TransferPsbt } from 'ordpool-sdk/core';            // cat21-wallet
```

The stateful, `Observable`-returning classes (`WalletService`, `Cat21Service`,
`Cat21ApiService`, `UtxoContentScanner`) take plain config types in the
constructor (`Cat21SdkConfig`, `StorageLike`, `Network`), no DI container, and
live at the MAIN entry only. `/core` is the same set minus those; the wallet
composes the pure helpers plus the `executeMint` / `executeTransfer` functional
flows.

## RULE: The source-to-code mappings are binding

- These mappings are binding. Code follows them. Deviations and changes only with the maintainer's explicit yes. Read the mapping before any change in its area.
- [`docs/core-policy-mapping.md`](../docs/core-policy-mapping.md): Bitcoin Core v30.2 policy and fee rules (dust, relay fee, fee rounding, RBF, sequences).
- [`docs/ord-wallet-parity-mapping.md`](../docs/ord-wallet-parity-mapping.md): ord's wallet (send, offer create and accept, inscribe, coin selection) against our builders.
- [`docs/wallet-providers-mapping.md`](../docs/wallet-providers-mapping.md): each wallet's provider API against our connectors and signers.
- [`docs/ord-envelope-mapping.md`](../docs/ord-envelope-mapping.md): ord's inscription envelope against our encoder.
- Each doc has a code table under `src/mapping/<area>.mapping.ts`. `src/mapping/mapping-docs.spec.ts` fails CI when the doc and the table disagree or a referenced test is missing; the `*.contract.spec.ts` files push the rows through the production code. Change doc, table and test together.

## RULE: `/core` is not a server entry

- `/core` reaches the wallet connectors, so it drags `sats-connect`, axios, base58-js and bowser. `sats-connect` is a PEER dep, so a backend that never installs it fails to RESOLVE, and the error names sats-connect rather than the mistake.
- Server-facing code takes `/cat21-validation`, `/cat21-session` or `/network` (`/funding-view` and `/testing` follow the same pattern for test runners). Those carry no connector graph (a spec walks the BUILT graph and reds if one creeps in) and ship a CommonJS emit behind their `require` condition, because a jest CJS runtime with `node_modules` untransformed cannot load ESM even where Node can.
- Never widen those barrels with anything reaching `src/wallet/`'s connectors. `verifyBip322Signature` lives under `src/wallet/` and is fine: it imports only `@scure` and `@noble`.

## RULE: ESM, and every relative specifier carries an explicit `.js`

- tsc does not rewrite specifiers, so an extensionless `./foo` stays `./foo` in the emit and Node rejects it. A new import without the extension breaks Node resolution while every test still passes.
- A CommonJS consumer is fine and this trap must not be re-derived: Node 22.12+ requires ESM with no top-level await, this package has none, `cat21-indexer`'s backend declares `node >= 24`. Verified by requiring `/core` and `/inscribe-fee` from a package with no `type` field.
- Never build the whole package as CommonJS: it grows every frontend bundle and breaks ordpool's production budget. The CommonJS emit covers only the `require` subpaths.

## RULE: `signingMap` is banned, every Bitcoin operation ships as a typed triple

<!-- long-rule: the three layers and the four signer methods are the interface, not an illustration -->

1. **Builder** (internal): a pure function producing the PSBT bytes and owning the input layout. `cat21-mint/cat21-mint.helper.ts`, `cat21-transfer/cat21-transfer.helper.ts`, `cat21-bid/cat21-bid.helper.ts`, `inscribe/inscription-commit.helper.ts`.
2. **Signer method** (internal, on every `WalletSigner`): operation-named, HARDCODED topology. No `signingMap: ReadonlyArray<PsbtSigningTarget>`, no `sigHash` override; topology is the method name.
   - `signSingleFundingInput`: 1 input at paymentAddress, SIGHASH_ALL (mint, inscribe-commit, future RBF / CPFP).
   - `signTransfer`: input 0 = ordinalsAddress, 1..N = paymentAddress, all SIGHASH_ALL. The caller states `fundingInputCount`; positions are derived.
   - `signBidAccept`: input 0 = ordinalsAddress, nothing else touched. Buyer inputs come pre-signed.
   - `signBidCreatePsbt`: inputs 1..N = paymentAddress, returns partial-sig bytes, no broadcast.
3. **Orchestrator** (PUBLIC): the only Bitcoin-operation surface a consumer sees. `Cat21Service.createCat21Transaction`, `Cat21TransferOrchestrator.transfer`, `Cat21CreateBidOrchestrator.createBid`, `Cat21AcceptBidOrchestrator.acceptBid`, `inscribeAndBroadcast`.

`WalletSigner` and the per-method arg types (`SignSingleFundingInputArgs`,
`SignTransferArgs`, `SignBidAcceptArgs`, `SignBidCreatePsbtArgs`) are NOT
exported through `core.ts` or `index.ts`; the `exports` map blocks the deep
import. `signAndBroadcast` / `signMultiInputAndBroadcast` / `signPsbtOnly`
remain on each signer for `operationNamedDefaults` delegation and are
unreachable for the same reason. Adding an operation
means builder, sibling signer method, orchestrator, then per-signer specs
pinning the wire-tx bytes plus an orchestrator spec for build to broadcast.

Why: a caller-supplied signing list can omit an input; the wallet signs only what is listed, an auto-finalizing wallet emits a partially finalized PSBT, and broadcast fails at electrs with `mandatory-script-verify-flag-failed` AFTER the user clicked Sign.

## RULE: An inscribe sends its commit and reveal only as a validated pair

- Every orchestrator collects ALL wallet signatures first (the signers' `broadcast` callback only keeps the bytes, `holdSigned` in `inscribe/inscribe-signed-pair.ts`). Parent and satpoint batches included: cancelling the second prompt leaves nothing on the network.
- Then `broadcastCommitAndReveal` (`inscribe/inscribe-package-broadcast.ts`): `testmempoolaccept` over the pair, and only if both are `allowed: true` (null is a refusal), `submitpackage`. A commit refused as `txn-already-in-mempool` means an earlier attempt got it out: check and send the reveal alone.
- `submitpackage` is NOT atomic: Core keeps every transaction that passes on its own, and electrs answers HTTP 200 with `package_msg: "transaction failed"`. Success is `package_msg === "success"`, never the status.
- A commit that may be out without its reveal: resend the signed reveal, then throw `InscribeRevealPendingError` carrying the signed reveal. The one-time key is stored with the signed pair in the wallet history before the commit leaves, so the amount can be fetched back with another second transaction; it is deleted once the inscription or the refund has six confirmations. No error, log, snapshot, request or copyable text carries it; besides the history, only the pure builders return it.
- `transport` is a required argument. There is no sequential fallback: sending the commit alone is how funds get stuck.

Ref: `e2e/regtest/inscribe-package-broadcast.spec.ts` against bitcoind v30.2: without the dry run, a refused reveal leaves the commit in the mempool alone (mutation-checked).

## RULE: A cat UTXO's size is set once at mint and preserved afterwards

<!-- long-rule: one row per operation, and each row is a different money path -->

| Operation | Output 0 | Fee from | Change |
|---|---|---|---|
| Mint | `CAT21_POSTAGE_SATS` = 546, a fresh cat we create | the funding input | `funding - 546 - fee`, dust-absorb |
| Transfer | `catUtxo.value`, the WHOLE incoming UTXO | separate funding inputs, never the cat | `funding - fee`, dust-absorb |
| Bid | `sellerInput.value`, the WHOLE seller UTXO (ord parity) | buyer funding | `buyerFunding - (price + V + fee)`, dust-absorb. Output 1 = `price + sellerInput.value` |

- 546 is a conservative cross-address dust floor (taproot 330, segwit 294, p2sh 540). An external tx can mint a cat at any size.
- Dust-absorb everywhere: change at or above its address's dust floor comes back, sub-dust change becomes a miner tip, tracked as `finalFeeSats`.
- The accept-side validator nets `output1 - sellerInputValue` and enforces only the price floor. It does NOT pin output 0 to 546: stock ord sets it to the inscription's real postage (`cat21-ord/tests/wallet/offer/create.rs` inscribes 9000 sats and asserts `output[0].value == 9000`), so pinning 546 rejects every valid ord-built bid.
- 546 is never a DETECTION rule. Cat membership comes from the cat index (cat21-ord `/address` gives `cat_numbers`, via `catsAtAddress` / `addressHoldsCat`), spendability from `classifyOutpoint` / `makeWatchOnlyProbe`, never from a size heuristic. `CAT21_POSTAGE_SATS` (`src/cat21-protocol/cat21-postage.ts`) is used only by the mint and as a dust-floor fallback.
- FIFO is load-bearing: the cat must be at input 0 and output 0 must be its landing output, or it lands elsewhere silently. The builders enforce both.

Code: `cat21-mint/cat21-mint.helper.ts`, `cat21-transfer/cat21-transfer.helper.ts`, `cat21-bid/cat21-bid.helper.ts`. Proven at 546/3000/9000/30000 in `e2e/regtest/bid-ord-parity-sizes.spec.ts`.

## RULE: Transfer preserves by default, GROW and SHRINK are opt-ins

- `buildCat21TransferPsbt` takes an optional `targetPostageSats`. Omitted means preserve. Set means output 0 = target: GROW above, SHRINK below. Conservation: `change = catUtxo.value + funding - catOutputSats - fee`.
- Output 0 must clear the recipient's dust floor (the builder throws), PRESERVE included: a sub-dust cat is moved only with a GROW target.
- GROW rescues a sub-dust cat mined out-of-band (direct-to-miner, bypassing relay's dust rule) and lets a cold wallet self-provision. Bitcoin has no dust rule on INPUTS, only on relayed outputs.
- SHRINK self-funds the fee from the cat's own surplus, so funding may be empty when `catUtxo.value - target >= fee`. Structural parity with `ord wallet send --postage`; a byte-compare is a follow-up.
- ord's `wallet send` preserves up to `MAX_POSTAGE` 20,000 and trims larger ones to `TARGET_POSTAGE` 10,000, erroring `NotEnoughCardinalUtxos` on a normal send (`cat21-ord/src/wallet/transaction_builder.rs`, `Target::Postage`, `strip_value`; `TARGET_POSTAGE` in `cat21-ord/src/lib.rs`). We preserve above 20k too, which is stricter.
- `Cat21TransferOrchestrator` takes `targetPostageSats` (setter on the snapshot) and passes it to the build. Not done: cat21.space's UI offers no grow/shrink control.

## RULE: Adopt ord's coin selection, do not invent one

- `cat21-fee/ord-coin-select.ts` ports ord's `transaction_builder.rs`: `selectCardinalUtxo` (ord's `select_cardinal_utxo`, best-fit, verified against all six `select_cardinal_utxo_prefer_under` vectors), `estimateTaprootVbytes` / `estimateFeeSats`, `selectOrdParityFunding` (ord's `build_transaction` pipeline, verified against `build_transaction_with_custom_postage`).
- Transfer and create-bid auto-pick the SMALLEST covering UTXO. `pickLargestFundingUtxoThatCovers` is an opt-in preserve-largest-balance strategy.
- Fee estimation in production stays `computePsbtVsize` (accurate per input type). ord's taproot-only model is for the byte-parity proofs, not a blanket change for non-taproot wallets.
- Byte-parity proven against live ord except `nLockTime=21` and the change address: `e2e/regtest/transfer-ord-parity.spec.ts` (vs `ord wallet send --dry-run --postage <target>`, same inputs, sequences, output 0 and the exact change value) and `e2e/regtest/inscribe-ord-parity-roundtrip.spec.ts` (vs `ord wallet inscribe`, plain and metaprotocol, and stock ord blesses our inscription).
- Not applicable: mint has no ord equivalent (`selectFunding` in `cat21-core/select-funding.ts` selects for content-safety, not value); ord's offer create uses Core's `fundrawtransaction`, so it keeps a structural test.
- Remaining: wire the multi-input `selectOrdParityFunding` for the rare case where no single UTXO covers.

## RULE: CAT-21 mint sequence is per-wallet

| Wallet | Sequence | RBF |
|---|---|---|
| `cat21wallet` | `0xfffffffd` (`CAT21_WALLET_INPUT_SEQUENCE`) | YES. Our wallet preserves `nLockTime=21` on any replacement (cat21-wallet HARD RULE #1), so a fee bump is safe and useful. |
| everyone else | `0xfffffffe` (`CAT21_OTHER_WALLET_MINT_INPUT_SEQUENCE`) | NO. A third-party "accelerate" UI rebuilds the tx without `nLockTime=21`, so the replacement is not a mint and no cat is ever produced. |

- Anchored at PSBT-build time, not signer time: the sequence is part of the bytes the wallet signs over.
- `21` is data, not a time-lock. Block 21 was mined in 2009, so `0xfffffffe` and `0xffffffff` mint identically. We pin `0xfffffffe` because it is the only non-RBF value that is behaviourally well-formed.
- The real protection is RBF signaling: an acceleration UI fires only on sequence at or below `0xfffffffd`.
- Enforced in exactly one place: `src/cat21-protocol/cat21-sequence.ts` `resolveCat21MintInputSequence()`, called from `buildCat21MintPsbt`. Never duplicate the branch. `cat21-sequence.spec.ts` pins the values.
- See also `cat21-wallet/CLAUDE.md` HARD RULE #1 (the wallet half of the contract) and `INTEGRATION-ORDPOOL-SDK.md` in that repo (provider discovery).

## RULE: Never derive a payment address from an on-chain lookup

- A seller's PAYMENT address is knowable only from their own wallet. Never from an ownership lookup, an ord `/output/*`, an electrs `/address/*/utxo`, or any chain source: those return the ORDINALS address.
- Ask permalink: the seller's device reads `wallet.paymentAddress` and puts it in `payTo=`. The buyer's device parses `sellerPaymentAddress` via `parseBidQueryParams`; missing means an EMPTY field with a prompt, never an auto-fill.
- Transfer recipients are user-supplied. Buyer receive address is `wallet.ordinalsAddress` (cats land at ordinals). Seller change is `wallet.paymentAddress`.
- If you write `setSellerPaymentAddress(ord.address)` or `payTo: catOwner`, trace where the value came from. Brand the types (`OrdinalsAddress` vs `PaymentAddress`) and the compiler catches the miscast.

Why: the bid's payment output lands at the wrong address, the seller's validator returns `payment-output-wrong-address`, the Sign button never enables, and the trade fails silently. Where the two addresses coincide it contaminates the seller's ordinal-safety accounting instead.
Ref: `src/cat21-share/permalink.helper.ts` carries the correct flow.

## RULE: Bids and asks are public, share them anywhere

- Bare base64 of the unsigned-by-buyer PSBT. Query param, fragment, textarea, QR, gist, IPFS: equivalent.
- Consumers MAY add discovery aids. They MUST NOT design around a leak threat model, and MUST NOT frame a channel choice as "for privacy".
- Sniping-proofness is structural: once the seller's signature lands, SIGHASH_ALL commits every byte (`buildCat21BidPsbt`). No partial-PSBT splicing.

Why: a bid encodes only what lands on-chain the moment it is accepted, and an ask only states a price that a buyer still has to fund with their own inputs.

## RULE: Ship every signer we have code for

- `walletSigners` (`src/wallet/signers/index.ts`) contains every signer file in the directory. No second gate on top of detect-by-signature.
- Detect-by-signature already gates visibility: no `window.<wallet>`, no picker entry, no call. Withholding a signer prevents user feedback, not bugs.
- Phantom ships even though the v26.x desktop binary keeps btc.js dormant (mobile in-app browser has `window.phantom.bitcoin`). Alby ships even without an Alby Hub in CI.
- Pipeline B gaps are known-caveats in the signer's docstring, never registry exclusions.

Ref: `/Work/ordpool/WALLETS.md` holds the definitions, iteration ladder and bootstrap procedure. Read it before starting a new wallet.

## RULE: CI is the test, no manual smoke

- The maintainer will not install wallets and fund them with real BTC per release. CI runs the whole flow against regtest (`e2e/docker-compose.regtest.yml`: bitcoind, electrs, cat21-ord, stock ord and the ordpool backend; headed Chromium with the real `.crx` under xvfb).
- CI is a verification tool, not a release gate. Pipeline B evidence shapes documentation and skip-comments; it does not decide what ships in the public API.

## RULE: Rebuild and commit `dist-e2e/` when its source changes

- `dist/` is gitignored and built by the `prepare` hook from the pinned sha at consumer-install time. A normal source change has no build step: edit `src/`, `npm test`, commit, push to `main`.
- `dist-e2e/` IS committed, because its barrel imports the Playwright onboarding helpers and `@playwright/test` is an OPTIONAL peer dep, so a prepare-time build would fail for consumers without Playwright. Change anything the `/e2e` barrel emits, run `npm run build:e2e`, commit the regenerated output in the SAME commit. CI runs the build plus `git diff --exit-code dist-e2e/`.
- Shipping to a consumer: pin the FULL 40-character sha, change it and any `@scure/btc-signer` peer range in the same commit, re-resolve (`npm install --package-lock-only ordpool-sdk@github:ordpool-space/ordpool-sdk#<full-sha>`, or the pnpm equivalent in cat21-wallet), verify with `npm ls`, commit `package.json` and the lockfile together. CI caches by lockfile hash, so a stale lockfile masks the bump. Root rule: "Pinning a sha pins neither what it runs against nor, sometimes, itself".

## RULE: There is NO staleness guard for a linked consumer

- cat21-wallet imports the COMPILED bytes. Editing SDK source without rebuilding makes a linked wallet run stale bytes, silently, and nothing catches it.
- A sha-pinned consumer cannot hit this (`prepare` builds from that sha). It bites `npm link` development. The whole mitigation is `npm run build:main` between iterations.
- Do not write a guard into this file that does not exist. A doc inventing a safety net is worse than one admitting the gap.

## RULE: A spec never asserts against the constant the code under test builds from

- `CAT21_POSTAGE_SATS` stays a hardcoded `546` in assertions. The SDK builds that output from its own constant, so importing it compares the value against itself and a postage change leaves the specs green.
- A value the spec merely USES (a path, a URL, a fixture input) should be one imported constant: `TEST_MNEMONIC` and `PASSWORD_BY_WALLET` (`e2e/playwright/wallet-test-vectors.ts`), `HARNESS_URL` (`e2e/regtest/regtest-helpers.ts`). Open: `RESULTS_DIR` (must equal `outputDir` in `e2e/playwright/playwright.config.ts`) and `EXT_PATH` are still declared per spec; extract them into a shared helper.
- A shared constant owned by a TEST module is not the thing this forbids; the helper is not the code under test.
- The Leather-family password split is deliberate: leather and cat21wallet need the strong one for a zxcvbn meter.

Why: a value the spec asserts must not come from the code under test, or both sides move together and the assertion cannot fail.

## RULE: Keep useful comments

- JSDoc and "why" inline comments stay. Trim the text inside (no bombast, no before-after history); never delete the block.
- Wallet quirks, coin-selection rationale and signing-flow edge cases are exactly what a future reader cannot reconstruct from code.
- Full decision tree in the HQ rule "Keep JSDoc and 'why' comments in every cleanup pass".

## Where code belongs

| Where | Pattern |
|---|---|
| `ordpool-parser` | pure, zero runtime deps, no I/O. Could run unchanged in a Cloudflare Worker |
| `ordpool-sdk` | domain code with a sane dependency footprint, or networked / stateful logic |
| `ordpool/frontend`, `ordpool/backend` | anything importing a frontend framework, mempool framework or upstream internals |

The SDK declares `ordpool-parser` as a runtime dependency via the same `github:`
shorthand the org uses. Never copy parser code into the SDK.

## Conventions

- TypeScript strict, no `any`. `Uint8Array`, never Node `Buffer` outside tests. `ArrayBuffer.isView(x)` rather than `instanceof` for binary type guards. `TextEncoder` / `TextDecoder`. `fetch` + `AbortController`, never axios.
- Pure functions preferred; compose side effects at the entry point.
- One directory per domain area under `src/`, service-named files where a module is a service (`wallet.service.ts`, `wallet.service.helper.ts`, `utxo-content-scanner.service.ts`), and specs co-located beside the code they test.
- `src/index.ts` is the single export point for the main entry. Anything not re-exported is internal.
- Tests: jest in `node` and `jsdom`. Regtest first; where regtest cannot produce the data, a captured real response with source and date, never a synthetic fixture. Exact assertions (`toBe(9925)`, not `toBeGreaterThan(0)`).
- Two wallet pipelines: A pins OUR adapter against a mocked wallet API (`src/wallet/signers/*.signer.ts`, `*.signer.browser.spec.ts`, `src/wallet/connectors/`, runs in `npm test`); B pins the REAL wallet's contract using the published `.crx` headed under xvfb (`e2e/playwright/specs/<wallet>-*.spec.ts`, CI only, never on a dev machine). Playwright rules: `~/Work/ordpool/E2E_BEST_PRACTICES.md`.

## Commands

```bash
npm test                # node + browser suites
npm run test:node
npm run test:browser
npm run build           # dist/ + dist-e2e/
npm run build:main      # dist/ only (what the prepare hook runs)
npm run build:e2e       # dist-e2e/ only
npm run clean
npm run create-link     # build + npm link, for local dev consumers
```
