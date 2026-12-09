/**
 * @test-kind unit
 * Real:   getMinimumUtxoSize, changeDustFloor, satPaddingRequirement,
 *         assertRevealOutputsClearDust, buildCat21MintPsbt,
 *         buildCat21TransferPsbt, buildCat21BuyOfferPsbt,
 *         buildInscribeCommitPsbt, buildInscribeRevealTx
 * Faked:  nothing
 * Proves: the contract rows of `docs/core-policy-mapping.md` against Bitcoin
 *         Core v30.2 policy. The expected dust floor of every address is
 *         derived here from Core's formula applied to the address's own
 *         scriptPubKey bytes, never from our prefix logic:
 *
 *           GetDustThreshold (src/policy/policy.cpp:26-63), DUST_RELAY_TX_FEE
 *           3000 sat/kvB (src/policy/policy.h:64), GetFee rounds up
 *           (feerate.cpp:24), so the floor is 3 x (txout size + spend size):
 *             txout size  = 8 (value) + 1 (compact size) + script length
 *             spend size  = 32 + 4 + 1 + 107 / 4 + 4 = 67 for a witness
 *                           program (IsWitnessProgram, script.cpp:250-264),
 *                           32 + 4 + 1 + 107 + 4 = 148 otherwise
 *           IsDust is `value < threshold` (policy.cpp:65-68).
 */
import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bech32m, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { buildCat21MintPsbt } from '../cat21-mint/cat21-mint.helper.js';
import { buildCat21BuyOfferPsbt } from '../cat21-offer/cat21-offer.helper.js';
import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import { changeDustFloor, getMinimumUtxoSize } from '../cat21-script/address-format.js';
import { buildCat21TransferPsbt } from '../cat21-transfer/cat21-transfer.helper.js';
import { buildInscribeCommitPsbt } from '../inscribe/inscription-commit.helper.js';
import { buildInscriptionEnvelope } from '../inscribe/inscription-envelope.js';
import {
  assertRevealOutputsClearDust,
  buildInscribeRevealTx,
  deriveRevealPubkeyXonly,
} from '../inscribe/inscription-reveal.helper.js';
import { satPaddingRequirement } from '../inscribe/sat-offset.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

// ---------------------------------------------------------------------------
// Core's dust threshold, computed from scriptPubKey bytes.
// ---------------------------------------------------------------------------

/** `CScript::IsWitnessProgram` (script.cpp:250-264). */
function isWitnessProgram(script: Uint8Array): boolean {
  if (script.length < 4 || script.length > 42) return false;
  const version = script[0];
  if (version !== 0x00 && (version < 0x51 || version > 0x60)) return false;
  return script[1] + 2 === script.length;
}

/** `GetDustThreshold` at the default `DUST_RELAY_TX_FEE` of 3000 sat/kvB. */
function coreDustThreshold(script: Uint8Array): number {
  const txoutSize = 8 + 1 + script.length;
  const spendSize = isWitnessProgram(script)
    ? 32 + 4 + 1 + Math.floor(107 / 4) + 4
    : 32 + 4 + 1 + 107 + 4;
  return (txoutSize + spendSize) * 3;
}

function scriptOf(address: string, network: Network): Uint8Array {
  return btc.OutScript.encode(btc.Address(toScureNetwork(network)).decode(address));
}

/**
 * Our expected floor: Core's threshold, except P2SH, where the SDK keeps 546
 * (deliberate deviation D-11, conservative by 6 sats).
 */
function expectedSdkFloor(type: AddressType, address: string, network: Network): number {
  return type === 'P2SH' ? 546 : coreDustThreshold(scriptOf(address, network));
}

// ---------------------------------------------------------------------------
// Addresses of every type on every network, built by scure from fixed keys.
// ---------------------------------------------------------------------------

type AddressType = 'P2PKH' | 'P2SH' | 'P2WPKH' | 'P2WSH' | 'P2TR';
const ADDRESS_TYPES: readonly AddressType[] = ['P2PKH', 'P2SH', 'P2WPKH', 'P2WSH', 'P2TR'];
const NETWORKS: readonly Network[] = [
  Network.Mainnet, Network.Testnet3, Network.Testnet4, Network.Signet, Network.Regtest,
];

const PUBKEY = secp256k1.getPublicKey(new Uint8Array(32).fill(0x11), true);
const XONLY = deriveRevealPubkeyXonly(new Uint8Array(32).fill(0x22));

/** A second P2WPKH address for the outputs that are not under test, so it never equals a change address. */
function otherAddress(network: Network): string {
  return btc.p2wpkh(secp256k1.getPublicKey(new Uint8Array(32).fill(0x44), true), toScureNetwork(network)).address!;
}

function addressOf(type: AddressType, network: Network): string {
  const net = toScureNetwork(network);
  switch (type) {
    case 'P2PKH': return btc.p2pkh(PUBKEY, net).address!;
    case 'P2SH': return btc.p2sh(btc.p2wpkh(PUBKEY, net), net).address!;
    case 'P2WPKH': return btc.p2wpkh(PUBKEY, net).address!;
    case 'P2WSH': return btc.p2wsh(btc.p2pk(PUBKEY, net), net).address!;
    case 'P2TR': return btc.p2tr(XONLY, undefined, net).address!;
  }
}

/** Every (network, type, address) triple, plus both base58 leads of testnet P2PKH (`m` and `n`). */
const CASES: Array<[Network, AddressType, string]> = [];
for (const network of NETWORKS) {
  for (const type of ADDRESS_TYPES) CASES.push([network, type, addressOf(type, network)]);
  if (network !== Network.Mainnet) {
    const net = toScureNetwork(network);
    for (const fill of [0x00, 0xff]) {
      CASES.push([network, 'P2PKH', btc.Address(net).encode({ type: 'pkh', hash: new Uint8Array(20).fill(fill) })]);
    }
  }
}

// ---------------------------------------------------------------------------
// Builder fixtures: one funding coin, the change at an exact value.
// ---------------------------------------------------------------------------

const FEE_SATS = 500;
const TXID_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TXID_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function fundingScript(network: Network): Uint8Array {
  return btc.p2wpkh(PUBKEY, toScureNetwork(network)).script;
}

function parsePsbt(psbt: Uint8Array): btc.Transaction {
  return btc.Transaction.fromPSBT(psbt, { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true });
}

function outputValuesTo(tx: btc.Transaction, script: Uint8Array): bigint[] {
  const values: bigint[] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i);
    if (out.script && hex.encode(out.script) === hex.encode(script)) values.push(out.amount!);
  }
  return values;
}

type Builder = 'mint' | 'transfer' | 'offer' | 'commit';
const BUILDERS: readonly Builder[] = ['mint', 'transfer', 'offer', 'commit'];

const EPHEMERAL_PRIV = new Uint8Array(32).fill(0x33);
const EPHEMERAL_XONLY = deriveRevealPubkeyXonly(EPHEMERAL_PRIV);
const ENVELOPE = buildInscriptionEnvelope({
  revealPubkeyXonly: EPHEMERAL_XONLY,
  contentType: 'text/plain',
  body: new TextEncoder().encode('core-policy'),
});
const REVEAL_RESERVE_SATS = 1_000;

/**
 * Build with `changeAddress` as the change destination and exactly
 * `changeSats` left over for change. Every other output goes to `otherAddress`.
 */
function buildWithChange(builder: Builder, network: Network, changeAddress: string, changeSats: number): btc.Transaction {
  const other = otherAddress(network);
  const script = fundingScript(network);
  switch (builder) {
    case 'mint':
      return buildCat21MintPsbt({
        walletType: KnownOrdinalWalletType.cat21wallet,
        network,
        fundingInput: { txid: TXID_A, vout: 0, value: CAT21_POSTAGE_SATS + FEE_SATS + changeSats, scriptPubKey: script },
        destinations: { recipientAddress: other, senderChangeAddress: changeAddress },
        feeSats: FEE_SATS,
      }).tx;
    case 'transfer':
      return parsePsbt(buildCat21TransferPsbt({
        walletType: KnownOrdinalWalletType.cat21wallet,
        network,
        catUtxo: { txid: TXID_A, vout: 0, value: 546, scriptPubKey: script },
        fundingInputs: [{ txid: TXID_B, vout: 1, value: FEE_SATS + changeSats, scriptPubKey: script }],
        destinations: { recipientAddress: other, senderChangeAddress: changeAddress },
        feeSats: FEE_SATS,
      }).psbt);
    case 'offer': {
      const priceSats = 21_000;
      return parsePsbt(buildCat21BuyOfferPsbt({
        walletType: KnownOrdinalWalletType.cat21wallet,
        network,
        sellerInput: { txid: TXID_A, vout: 0, value: 546, scriptPubKey: script },
        buyerInputs: [{ txid: TXID_B, vout: 1, value: priceSats + 546 + FEE_SATS + changeSats, scriptPubKey: script }],
        destinations: { buyerReceiveAddress: other, sellerPaymentAddress: other, buyerChangeAddress: changeAddress },
        priceSats,
        feeSats: FEE_SATS,
      }).psbt);
    }
    case 'commit':
      return parsePsbt(buildInscribeCommitPsbt({
        fundingInput: { txid: TXID_A, vout: 0, value: 546 + REVEAL_RESERVE_SATS + FEE_SATS + changeSats, scriptPubKey: script },
        senderChangeAddress: changeAddress,
        envelopeScript: ENVELOPE,
        ephemeralPubkeyXonly: EPHEMERAL_XONLY,
        commitFeeSats: FEE_SATS,
        revealFeeReserveSats: REVEAL_RESERVE_SATS,
        network,
      }).commitPsbt);
  }
}

/** The smallest shape each builder makes: one input, no change, P2WPKH outputs (P2TR for the inscribe pair). */
function smallestTx(builder: Builder | 'reveal'): btc.Transaction {
  const network = Network.Mainnet;
  if (builder !== 'reveal') return buildWithChange(builder, network, addressOf('P2WPKH', network), 0);
  const commit = buildInscribeCommitPsbt({
    fundingInput: { txid: TXID_A, vout: 0, value: 546 + REVEAL_RESERVE_SATS + FEE_SATS, scriptPubKey: fundingScript(network) },
    senderChangeAddress: addressOf('P2WPKH', network),
    envelopeScript: ENVELOPE,
    ephemeralPubkeyXonly: EPHEMERAL_XONLY,
    commitFeeSats: FEE_SATS,
    revealFeeReserveSats: REVEAL_RESERVE_SATS,
    network,
  });
  const reveal = buildInscribeRevealTx({
    commitTxid: 'b'.repeat(64),
    commitVout: commit.commitVout,
    commitOutputValueSats: commit.commitOutputValueSats,
    commitOutputScript: commit.commitOutputScript,
    taproot: { internalKey: commit.taproot.internalKey, tapLeafScript: commit.taproot.tapLeafScript },
    ephemeralPrivKey: EPHEMERAL_PRIV,
    recipientAddress: addressOf('P2TR', network),
    network,
  });
  return btc.Transaction.fromRaw(hex.decode(reveal.revealHex), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true });
}

// ---------------------------------------------------------------------------
// DUST-01 .. DUST-06: the floor per address type and network.
// ---------------------------------------------------------------------------

describe('core-policy DUST: getMinimumUtxoSize / changeDustFloor against GetDustThreshold', () => {
  const nonP2sh = CASES.filter(([, type]) => type !== 'P2SH');
  const p2sh = CASES.filter(([, type]) => type === 'P2SH');

  it.each(nonP2sh)('%s %s %s: getMinimumUtxoSize and changeDustFloor equal Core v30.2 GetDustThreshold', (network, _type, address) => {
    const core = coreDustThreshold(scriptOf(address, network));
    expect(getMinimumUtxoSize(address)).toBe(core);
    expect(changeDustFloor(address)).toBe(core);
  });

  it.each(p2sh)('%s %s %s: P2SH is 546 where Core says 540 (deliberate D-11)', (network, _type, address) => {
    expect(coreDustThreshold(scriptOf(address, network))).toBe(540);
    expect(getMinimumUtxoSize(address)).toBe(546);
    expect(changeDustFloor(address)).toBe(546);
  });

  it('the derived Core table reads P2PKH 546, P2SH 540, P2WPKH 294, P2WSH 330, P2TR 330 on every network', () => {
    const table = NETWORKS.map((network) =>
      ADDRESS_TYPES.map((type) => coreDustThreshold(scriptOf(addressOf(type, network), network))));
    expect(table).toEqual(NETWORKS.map(() => [546, 540, 294, 330, 330]));
  });
});

// ---------------------------------------------------------------------------
// DUST-05 variants: the padding decision and the reveal output guard use the
// same per-type floor (P2WSH included).
// ---------------------------------------------------------------------------

describe('core-policy DUST-05: padding and reveal outputs follow the per-type floor', () => {
  it.each(CASES)('%s %s %s: the sat-padding dust limit is the address floor', (network, type, address) => {
    const floor = expectedSdkFloor(type, address, network);
    expect(satPaddingRequirement(floor - 1, address)).toEqual({ needsPadding: true, shortfallSats: 1, dustLimitSats: floor });
    expect(satPaddingRequirement(floor, address)).toEqual({ needsPadding: false, shortfallSats: 0, dustLimitSats: floor });
  });

  it.each(CASES)('%s %s %s: a reveal output one sat under the floor is refused, the floor passes', (network, type, address) => {
    const floor = expectedSdkFloor(type, address, network);
    expect(() => assertRevealOutputsClearDust([{ address, value: floor - 1 }])).toThrow(`below its ${floor}-sat dust limit`);
    expect(() => assertRevealOutputsClearDust([{ address, value: floor }])).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// DUST-07, DUST-08: addresses outside the five types.
// ---------------------------------------------------------------------------

describe('core-policy DUST-07 / DUST-08: witness programs the five types do not cover', () => {
  function witnessAddress(hrp: string, version: number, program: Uint8Array): string {
    return bech32m.encode(hrp, [version, ...bech32m.toWords(program)]);
  }
  function witnessScript(version: number, program: Uint8Array): Uint8Array {
    return new Uint8Array([version === 0 ? 0 : 0x50 + version, program.length, ...program]);
  }

  // P2A is witness v1 with the 2-byte program 4e73 (script.cpp IsPayToAnchor).
  const P2A = new Uint8Array([0x4e, 0x73]);
  const V1_40 = new Uint8Array(40).fill(9);
  const V2_32 = new Uint8Array(32).fill(9);

  it('P2A (v1, 2 bytes): Core 240, our floor 330, and no builder can put an output there', () => {
    const address = witnessAddress('bc', 1, P2A);
    expect(coreDustThreshold(witnessScript(1, P2A))).toBe(240);
    expect(getMinimumUtxoSize(address)).toBe(330);
    expect(() => buildWithChange('mint', Network.Mainnet, address, 1_000)).toThrow('Unknown witness program');
  });

  it('v1 with a 40-byte program: Core 354, our floor 330, and no builder can put an output there', () => {
    const address = witnessAddress('bc', 1, V1_40);
    expect(coreDustThreshold(witnessScript(1, V1_40))).toBe(354);
    expect(getMinimumUtxoSize(address)).toBe(330);
    expect(() => buildWithChange('mint', Network.Mainnet, address, 1_000)).toThrow('Unknown witness program');
  });

  it('witness v2: Core 330, getMinimumUtxoSize refuses it, changeDustFloor falls back to 546, and no builder can put an output there', () => {
    const address = witnessAddress('bc', 2, V2_32);
    expect(coreDustThreshold(witnessScript(2, V2_32))).toBe(330);
    expect(() => getMinimumUtxoSize(address)).toThrow('Unsupported address type');
    expect(changeDustFloor(address)).toBe(546);
    expect(() => buildWithChange('mint', Network.Mainnet, address, 1_000)).toThrow('Unknown witness program');
  });

  it('an UPPERCASE bech32 address: getMinimumUtxoSize refuses it, changeDustFloor falls back to 546 (Core 294)', () => {
    const lower = addressOf('P2WPKH', Network.Mainnet);
    const upper = lower.toUpperCase();
    expect(coreDustThreshold(scriptOf(upper, Network.Mainnet))).toBe(294);
    expect(() => getMinimumUtxoSize(upper)).toThrow('Unsupported address type');
    expect(changeDustFloor(upper)).toBe(546);
  });
});

// ---------------------------------------------------------------------------
// DUST-09: change exactly at the floor is emitted, one sat below is absorbed.
// ---------------------------------------------------------------------------

describe('core-policy DUST-09: IsDust is strict, the threshold itself relays', () => {
  const rows: Array<[Builder, Network, AddressType, string]> = [];
  for (const builder of BUILDERS) {
    for (const [network, type, address] of CASES) rows.push([builder, network, type, address]);
  }

  it.each(rows)('%s %s %s %s: change at the floor is emitted, one sat below goes to the fee', (builder, network, type, address) => {
    const floor = expectedSdkFloor(type, address, network);
    const changeScript = scriptOf(address, network);
    expect(outputValuesTo(buildWithChange(builder, network, address, floor), changeScript)).toEqual([BigInt(floor)]);
    expect(outputValuesTo(buildWithChange(builder, network, address, floor - 1), changeScript)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// DUST-10: a mint tip below the tip address's floor is refused.
// ---------------------------------------------------------------------------

describe('core-policy DUST-10: the mint tip clears the tip address floor', () => {
  function mintWithTip(network: Network, tipAddress: string, tipSats: number): btc.Transaction {
    const other = otherAddress(network);
    return buildCat21MintPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network,
      fundingInput: { txid: TXID_A, vout: 0, value: 50_000, scriptPubKey: fundingScript(network) },
      destinations: { recipientAddress: other, senderChangeAddress: other, tip: { address: tipAddress, valueSats: tipSats } },
      feeSats: FEE_SATS,
    }).tx;
  }

  it.each(CASES)('%s %s %s: a tip one sat under the floor throws, a tip at the floor is output 1', (network, type, address) => {
    const floor = expectedSdkFloor(type, address, network);
    expect(() => mintWithTip(network, address, floor - 1)).toThrow(`below the tip address's dust floor ${floor}`);
    const tx = mintWithTip(network, address, floor);
    expect(tx.getOutput(1).amount).toBe(BigInt(floor));
  });
});

// ---------------------------------------------------------------------------
// DUST-11: a preserved cat value is output 0, so it must clear the
// recipient's floor (transfer PRESERVE, buy-offer settle).
// ---------------------------------------------------------------------------

describe('core-policy DUST-11: a preserved cat value below the recipient floor is refused', () => {
  function transfer(network: Network, recipient: string, catSats: number): btc.Transaction {
    const script = fundingScript(network);
    return parsePsbt(buildCat21TransferPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network,
      catUtxo: { txid: TXID_A, vout: 0, value: catSats, scriptPubKey: script },
      fundingInputs: [{ txid: TXID_B, vout: 1, value: 10_000, scriptPubKey: script }],
      destinations: { recipientAddress: recipient, senderChangeAddress: addressOf('P2WPKH', network) },
      feeSats: FEE_SATS,
    }).psbt);
  }
  function offer(network: Network, buyerReceive: string, catSats: number): btc.Transaction {
    const script = fundingScript(network);
    const other = otherAddress(network);
    return parsePsbt(buildCat21BuyOfferPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network,
      sellerInput: { txid: TXID_A, vout: 0, value: catSats, scriptPubKey: script },
      buyerInputs: [{ txid: TXID_B, vout: 1, value: 50_000, scriptPubKey: script }],
      destinations: { buyerReceiveAddress: buyerReceive, sellerPaymentAddress: other, buyerChangeAddress: other },
      priceSats: 21_000,
      feeSats: FEE_SATS,
    }).psbt);
  }

  it.each(CASES)('%s %s %s: transfer PRESERVE and offer settle refuse one sat under the floor and build at it', (network, type, address) => {
    const floor = expectedSdkFloor(type, address, network);
    expect(() => transfer(network, address, floor - 1)).toThrow(`below the recipient dust floor ${floor}`);
    expect(transfer(network, address, floor).getOutput(0).amount).toBe(BigInt(floor));
    expect(() => offer(network, address, floor - 1)).toThrow(`dust floor ${floor}`);
    expect(offer(network, address, floor).getOutput(0).amount).toBe(BigInt(floor));
  });
});

// ---------------------------------------------------------------------------
// DUST-12: the fresh postage clears every floor.
// ---------------------------------------------------------------------------

describe('core-policy DUST-12: 546 postage relays to every address type', () => {
  it.each(CASES)('%s %s %s: CAT21_POSTAGE_SATS clears the address floor and Core', (network, type, address) => {
    expect(CAT21_POSTAGE_SATS).toBe(546);
    expect(CAT21_POSTAGE_SATS).toBeGreaterThanOrEqual(getMinimumUtxoSize(address));
    expect(CAT21_POSTAGE_SATS).toBeGreaterThanOrEqual(coreDustThreshold(scriptOf(address, network)));
    expect(expectedSdkFloor(type, address, network)).toBeLessThanOrEqual(546);
  });
});

// ---------------------------------------------------------------------------
// VER-01, VER-02, POL-03, WEIGHT-02, LOCK-01: properties of every tx we build.
// ---------------------------------------------------------------------------

describe('core-policy: shape of every transaction the SDK builds', () => {
  const ALL: ReadonlyArray<Builder | 'reveal'> = [...BUILDERS, 'reveal'];

  it.each(ALL)('%s: version 2, inside TX_MIN_STANDARD_VERSION..TX_MAX_STANDARD_VERSION and not TRUC', (builder) => {
    expect(smallestTx(builder).version).toBe(2);
  });

  it.each(ALL)('%s: nLockTime 21, a height below every mainnet and testnet tip', (builder) => {
    expect(smallestTx(builder).lockTime).toBe(21);
  });

  it.each(ALL)('%s: no OP_RETURN output, so the datacarrier budget never applies', (builder) => {
    const tx = smallestTx(builder);
    for (let i = 0; i < tx.outputsLength; i++) {
      expect(tx.getOutput(i).script![0]).not.toBe(0x6a);
    }
  });

  it.each(ALL)('%s: the smallest shape has at least MIN_STANDARD_TX_NONWITNESS_SIZE (65) non-witness bytes', (builder) => {
    const tx = smallestTx(builder);
    expect(tx.outputsLength).toBe(builder === 'commit' ? 1 : builder === 'offer' ? 2 : 1);
    expect(tx.toBytes(true, false).length).toBeGreaterThanOrEqual(65);
  });
});
