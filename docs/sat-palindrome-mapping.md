# Rare palindrome sats: mapping

Binding mapping for which palindrome sats the content scan counts as rare sats. The code is `src/cat21-mint/sat-palindrome.ts` (`PALINDROME_KINDS` is this table); its spec runs the code against an independent sat-by-sat reading of these definitions. Changes only with the maintainer's yes.

## Scope

The scan checks exactly four asset classes: cats, inscriptions, runes and rare sats. Rare sats are the block starts ord ranks uncommon to mythic, plus the five palindrome forms below, by the maintainer's decision: a palindrome warning means the coin carries something valuable. Where the check runs (below), a coin holding one is never clean, and the notice names each one with its sat number and form, linked to its sat page.

## When the check runs

The setting is `contentScan` (`src/cat21-mint/content-scan-setting.ts`), configured next to the ord endpoints in `Cat21SdkConfig` and `ClassifyOutpointOptions`, never through an environment variable. On mainnet the check is always on: the type admits no 'off', and an 'off' that arrives anyway throws. On testnet3, testnet4, signet and regtest the caller states 'on' or 'off', with no default. Regtest sat numbers are short, so the five forms sit close together there (a 0.001 BTC regtest coin can hold one); most regtest runs keep the check off so a funded coin stays clean, and the runs that test the warning turn it on and use those sats as real data.

Not counted, by the same decision: an ordinary decimal palindrome (ord's `palindrome` charm alone), a name palindrome (the sat's ord name read both ways), and every other sattribute (vintage, Nakamoto, pizza, alpha, omega, Fibonacci, ord's other charms).

## The five forms

| Kind in code | Xverse name | Xverse definition (verbatim) | Reading the code implements |
|---|---|---|---|
| `palindrome-1d` | 1D Palindrome | "Satoshis, which have their ID composed of only one digit" | every digit of the sat number is the same digit; the numbers 0 to 9 count |
| `palindrome-2d` | 2D Palindrome | "Satoshis with palindromic ID, composed of only two digits" | a decimal palindrome with exactly two distinct digits |
| `palindrome-3d` | 3D Palindrome | "Satoshis with palindromic ID, composed of only three digits" | a decimal palindrome with exactly three distinct digits |
| `perfect-palinception` | Perfect Palinception | "A satoshi ID is a palindrome made entirely of the same repeated subsequence, made of at least two distinct digits." | the sat number is one block of digits repeated at least twice, the block holding at least two distinct digits; the number is a palindrome |
| `paliblock` | Paliblock Palindrome | "A Palindrome in a palindromic block" | the sat number is a decimal palindrome and so is the height of the block it was mined in |

Source: Xverse support, "What sattributes does Xverse support?" (support.xverse.app/hc/en-us/articles/23269898917389). "Palindrome" is ord's test throughout (`Sat::palindrome`, ordinals crate `src/sat.rs`, checked at cat21-ord `c8aca1d760c4af80f46cbd5c64eb542e9f76d52f`: 0 and 11 are palindromes, 10 is not); it is applied to the block height the same way.

## Ambiguities and the narrower reading taken

- 1D, 2D, 3D: "only one / two / three digits" is read as EXACTLY that many distinct digits, so the three are disjoint. A 1D number is not also reported as 2D or 3D.
- 1D: Xverse does not say "palindromic" for 1D; a number of one repeated digit is a palindrome anyway, so nothing depends on it.
- Perfect palinception: whether the repeated "subsequence" must itself be a palindrome. If a block repeated at least twice forms a palindrome, the block is its own reverse, so the block is a palindrome either way and nothing depends on the reading. "At least two distinct digits" is read as a property of the block. The block repeats at least twice; a single repetition is the number itself and does not count.
- Paliblock: the block is the one the sat was mined in (its coinbase block), as ord's sat page states it.
- A sat that is several forms at once (a 2D palindrome that is also a perfect palinception, a paliblock that is also 3D) is reported once per form.

## Density

Counted with the code itself over every sat mined up to block 930,000 (19,968,750 BTC) on 2026-12-18:

| Range | 1D | 2D | 3D | Perfect palinception | Paliblock | Distinct sats |
|---|---|---|---|---|---|---|
| blocks 840,000 to 930,000 (281,250 BTC) | 0 | 16 | 1,546 | 29 | 280 | 1,857 |
| all blocks to 930,000 | 137 | 30,854 | 1,243,019 | 13,065 | 1,739,964 | 2,883,868 |

In the sats mined since block 840,000 that is one rare palindrome sat per about 151 BTC. Earlier sats have shorter numbers, so palindromes, and with them all five forms, sit much closer together there: across all mined sats it is one per about 6.9 BTC.

## How a coin is searched

A coin's `sat_ranges` can span 10^8 sats or more per range, so nothing walks a range sat by sat. Every rare form is a decimal palindrome, and the first half of its digits fixes a palindrome, so the search tries only the halves between a range's bounds and reads the forms off each palindrome it gets. `src/testing/palindrome-reference.ts` finds the same sats form by form, and the spec compares the two on random coins. The check runs in slices of a few milliseconds (`src/cat21-mint/time-slices.ts`), so it never holds up the page. Every range is read. The first `RARE_SAT_MAX_LISTED` rare sats are listed; a coin with more carries `moreRareSats`, is known to carry assets and is never spent without an explicit pick.
