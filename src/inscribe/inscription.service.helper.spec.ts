/**
 * Layer-4 orchestration spec: createInscribeTransactions ties the
 * full inscribe pipeline. The spec exercises the public contract:
 *
 *   - Returns the {commitPsbt, revealHex, revealTxid, commitAddress,
 *     fees, ephemeral, commit} shape.
 *   - Reveal txid is consistent with the revealHex.
 *   - Commit PSBT decodes to a valid scure Transaction.
 *   - The ephemeral key is returned (bearer instrument — consumer
 *     persists it for redirect / RBF / recover use cases).
 *   - The returned ephemeral pubkey matches the taproot internal
 *     key of the commit output (ord-style single-leaf shape).
 *   - Insufficient funds throws with a clear message.
 *
 * Round-trip against ordpool-parser already lives in
 * `inscription-commit-reveal.spec.ts`; here we focus on the
 * orchestrator's wire-up.
 */

import { describe, expect, it } from '@jest/globals';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { InscriptionParserService } from 'ordpool-parser';

import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';

import { encodeCborDeterministic } from './inscription-cbor.js';
import { ORD_TAGS, encodeInscriptionId } from './inscription-envelope.js';
import { createChildInscribeTransactions, createInscribeTransactions } from './inscription.service.helper.js';

const NETWORK = Network.Mainnet;
const scureNetwork = toScureNetwork(NETWORK);

const PAYMENT_PRIV = new Uint8Array(32).fill(0xab);
const RECIPIENT_PRIV = new Uint8Array(32).fill(0xcd);

function paymentContext() {
  const paymentPublicKey = secp256k1.getPublicKey(PAYMENT_PRIV, true);
  const p2tr = btc.p2tr(schnorr.getPublicKey(PAYMENT_PRIV), undefined, scureNetwork, true);
  return {
    paymentPublicKey,
    paymentAddress: p2tr.address!,
  };
}

function recipientAddress() {
  return btc.p2tr(schnorr.getPublicKey(RECIPIENT_PRIV), undefined, scureNetwork, true).address!;
}

function paymentOutputAt(valueSats: number) {
  return {
    txid: 'd'.repeat(64),
    vout: 0,
    value: valueSats,
    status: { confirmed: true },
  };
}


describe('createInscribeTransactions', () => {

  it('returns the full {commitPsbt, revealHex, revealTxid, commitAddress, fees, ephemeral, commit} shape', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const result = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('hello orchestrator'),
      contentType: 'text/plain',
      feeRatePerVbyte: 8,
      network: NETWORK,
    });

    expect(result.commitPsbt.length).toBeGreaterThan(0);
    expect(result.revealHex.length).toBeGreaterThan(0);
    expect(result.revealTxid.length).toBe(64);
    expect(result.commitAddress.startsWith('bc1p')).toBe(true);
    expect(result.fees.totalFeeSats).toBeGreaterThan(0);
    expect(result.ephemeral.privKey.length).toBe(32);
    expect(result.ephemeral.pubkeyXonly.length).toBe(32);
    expect(result.commit.outputScript.length).toBeGreaterThan(0);
    expect(result.commit.envelopeScript.length).toBeGreaterThan(0);
  });

  it('ephemeral.pubkeyXonly = Schnorr.getPublicKey(ephemeral.privKey) — the orchestrator returns a consistent keypair', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const r = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('keypair check'),
      contentType: 'text/plain',
      feeRatePerVbyte: 5,
      network: NETWORK,
    });
    expect(schnorr.getPublicKey(r.ephemeral.privKey)).toEqual(r.ephemeral.pubkeyXonly);
  });

  it('reveal txid matches the computed id of the decoded revealHex', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const r = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      contentType: 'application/octet-stream',
      feeRatePerVbyte: 5,
      network: NETWORK,
    });

    const decoded = btc.Transaction.fromRaw(hex.decode(r.revealHex));
    expect(decoded.id).toBe(r.revealTxid);
  });

  it('reveal references the commit txid (pre-signed) as its input 0 outpoint', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const r = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('outpoint pin'),
      contentType: 'text/plain',
      feeRatePerVbyte: 10,
      network: NETWORK,
    });

    const decodedReveal = btc.Transaction.fromRaw(hex.decode(r.revealHex));

    expect(decodedReveal.getInput(0).index).toBe(0);
    const revealInputTxid = decodedReveal.getInput(0).txid;
    expect(hex.encode(revealInputTxid!)).toBe(r.commitTxid);
  });

  it('end-to-end: ordpool-parser reconstructs the original content from the broadcast reveal', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const body = new TextEncoder().encode('through the whole pipeline');
    const r = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body,
      contentType: 'text/plain;charset=utf-8',
      feeRatePerVbyte: 7,
      network: NETWORK,
    });

    const decodedReveal = btc.Transaction.fromRaw(hex.decode(r.revealHex));
    const witness = decodedReveal.getInput(0).finalScriptWitness!.map(w => hex.encode(w));
    const fakeTx = { txid: r.revealTxid, vin: [{ witness }] };
    const parsed = InscriptionParserService.parse(fakeTx);
    expect(parsed.length).toBe(1);
    expect(parsed[0].contentType).toBe('text/plain;charset=utf-8');
    expect(parsed[0].getDataRaw()).toEqual(body);
  });

  it('throws "Insufficient funds for inscribe" when funding < requirement', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    expect(() => createInscribeTransactions({
      paymentOutput: paymentOutputAt(500),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('too poor'),
      contentType: 'text/plain',
      feeRatePerVbyte: 8,
      network: NETWORK,
    })).toThrow(/Insufficient funds for inscribe/);
  });

  it('rejects feeRatePerVbyte <= 0', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    expect(() => createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new Uint8Array(0),
      contentType: 'text/plain',
      feeRatePerVbyte: 0,
      network: NETWORK,
    })).toThrow(/positive/);
  });

  describe('optional reveal-tx tip output', () => {
    const TIP_PRIV = new Uint8Array(32).fill(0x7e);
    const tipAddress = () => btc.p2tr(schnorr.getPublicKey(TIP_PRIV), undefined, scureNetwork, true).address!;

    it('no tip → reveal has exactly one output, commit output sized to postage + revealFee', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('no tip baseline'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        network: NETWORK,
      });
      const revealTx = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      expect(revealTx.outputsLength).toBe(1);
      expect(result.commit.outputValueSats).toBe(546 + result.fees.revealFeeSats);
    });

    it('with tip → reveal has 2 outputs, tip at vout[1] with exact tip sats, commit output grows by tip.value', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const TIP_SATS = 5_000;
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('tipped inscription'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        tip: { address: tipAddress(), value: TIP_SATS },
        network: NETWORK,
      });
      const revealTx = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      expect(revealTx.outputsLength).toBe(2);
      expect(revealTx.getOutput(0).amount).toBe(BigInt(546));
      expect(revealTx.getOutput(1).amount).toBe(BigInt(TIP_SATS));
      expect(result.commit.outputValueSats).toBe(546 + result.fees.revealFeeSats + TIP_SATS);
    });

    it('reveal vout[0] is the recipient and vout[1] is the tip address (ord first-sat rule preserved)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const recipient = recipientAddress();
      const tipAddr = tipAddress();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipient,
        body: new TextEncoder().encode('vout ordering'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        tip: { address: tipAddr, value: 1234 },
        network: NETWORK,
      });
      const revealTx = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      const out0Script = revealTx.getOutput(0).script!;
      const out1Script = revealTx.getOutput(1).script!;
      const recipientScript = btc.OutScript.encode(btc.Address(scureNetwork).decode(recipient));
      const tipScript = btc.OutScript.encode(btc.Address(scureNetwork).decode(tipAddr));
      expect(Buffer.from(out0Script).equals(Buffer.from(recipientScript))).toBe(true);
      expect(Buffer.from(out1Script).equals(Buffer.from(tipScript))).toBe(true);
    });

    it('tip.value = 0 → no tip output is appended (zero is the skip sentinel)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('zero tip'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        tip: { address: tipAddress(), value: 0 },
        network: NETWORK,
      });
      const revealTx = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      expect(revealTx.outputsLength).toBe(1);
      expect(result.commit.outputValueSats).toBe(546 + result.fees.revealFeeSats);
    });

    it('rejects a non-integer tip.value', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('bad tip'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        tip: { address: tipAddress(), value: 1.5 },
        network: NETWORK,
      })).toThrow(/integer/);
    });

    it('rejects a negative tip.value', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('bad tip'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        tip: { address: tipAddress(), value: -1 },
        network: NETWORK,
      })).toThrow(/non-negative/);
    });
  });

  describe('nLockTime=21 free-cat behaviour', () => {
    it('commit PSBT always carries lockTime=21 (free cat for every inscriber)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('free cat'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        network: NETWORK,
      });
      const commitTx = btc.Transaction.fromPSBT(result.commitPsbt);
      expect(commitTx.lockTime).toBe(21);
    });

    it('reveal tx also carries lockTime=21 (the SECOND cat — there are never enough)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('second cat too'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        network: NETWORK,
      });
      const revealTx = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      expect(revealTx.lockTime).toBe(21);
    });

    it('non-cat21wallet sets sequence = 0xfffffffe on the funding input (RBF disabled)', async () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const { KnownOrdinalWalletType } = await import('../wallet/wallet.service.types.js');
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('xverse seq'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        walletType: KnownOrdinalWalletType.xverse,
        network: NETWORK,
      });
      const commitTx = btc.Transaction.fromPSBT(result.commitPsbt);
      expect(commitTx.getInput(0).sequence).toBe(0xfffffffe);
    });

    it('cat21wallet also sets sequence = 0xfffffffe on the funding input: a replaced commit strands the pre-signed reveal', async () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const { KnownOrdinalWalletType } = await import('../wallet/wallet.service.types.js');
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('cat21wallet seq'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        walletType: KnownOrdinalWalletType.cat21wallet,
        network: NETWORK,
      });
      const commitTx = btc.Transaction.fromPSBT(result.commitPsbt);
      expect(commitTx.getInput(0).sequence).toBe(0xfffffffe);
    });

    it.each(Object.values(KnownOrdinalWalletType))('every commit input is 0xfffffffe for wallet %s', (walletType) => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode(`seq ${walletType}`),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        walletType,
        network: NETWORK,
      });
      const commitTx = btc.Transaction.fromPSBT(result.commitPsbt);
      const sequences = Array.from({ length: commitTx.inputsLength }, (_, i) => commitTx.getInput(i).sequence);
      expect(sequences).toEqual(Array(commitTx.inputsLength).fill(0xfffffffe));
    });

    it('default walletType (omitted) falls through to the non-RBF sequence', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('default seq'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        network: NETWORK,
      });
      const commitTx = btc.Transaction.fromPSBT(result.commitPsbt);
      expect(commitTx.getInput(0).sequence).toBe(0xfffffffe);
    });
  });

  describe('optional note tag (0x0f)', () => {
    it('note → envelope carries tag 0x0f with UTF-8 bytes of the note', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('with note'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        note: 'minted via ordpool.space',
        network: NETWORK,
      });
      // The envelope script bytes contain the note value. Tag 0x0f
      // data-pushes as `01 0f` (ord-identical), then the UTF-8 push.
      const envelopeHex = Array.from(result.commit.envelopeScript)
        .map(b => b.toString(16).padStart(2, '0')).join('');
      const noteHex = Array.from(new TextEncoder().encode('minted via ordpool.space'))
        .map(b => b.toString(16).padStart(2, '0')).join('');
      expect(envelopeHex).toContain(noteHex);
      // `01 0f` (data push of tag 0x0f), immediately preceding the note push.
      expect(envelopeHex).toMatch(/010f[0-9a-f]{2}[0-9a-f]*/);
    });
  });

  describe('parent inscription id (0x03), written by the child builder that spends the parent', () => {
    /** The parent's coin: a taproot output of the recipient key, returned to the recipient. */
    function parentUtxo() {
      const xonly = schnorr.getPublicKey(RECIPIENT_PRIV);
      return {
        utxo: { txid: 'e'.repeat(64), vout: 0, value: 546, scriptPubKey: btc.p2tr(xonly, undefined, scureNetwork, true).script, tapInternalKey: xonly },
        returnAddress: recipientAddress(),
      };
    }

    it('parent → envelope carries tag 0x03 (OP_3) with the reversed-txid encoding', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const PARENT_ID = 'aa000000000000000000000000000000000000000000000000000000000000bbi0';
      const result = createChildInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('with parent'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        parentInscriptionId: PARENT_ID,
        parentUtxo: parentUtxo(),
        network: NETWORK,
      });
      // The envelope is the leaf script the reveal's commit input (index 1) spends.
      const leaf = btc.Transaction.fromPSBT(result.revealPsbt, { allowUnknownInputs: true }).getInput(1).tapLeafScript![0][1]; // why: the child builder sets the envelope leaf on input 1
      const envelopeHex = hex.encode(leaf);
      // Tag 0x03 data-pushed as `01 03` (ord-identical), then a 32-byte
      // push (0x20) of bb00...aa (reversed txid — the byte-order flip).
      const reversedTxidHex = 'bb' + '00'.repeat(30) + 'aa';
      expect(envelopeHex).toContain('0103' + '20' + reversedTxidHex);
    });

    it('rejects a malformed parent id', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createChildInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new TextEncoder().encode('bad parent'),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        parentInscriptionId: 'not-a-valid-id',
        parentUtxo: parentUtxo(),
        network: NETWORK,
      })).toThrow(/Invalid inscription id/);
    });
  });

  describe('optional contentEncoding hint', () => {
    it('contentEncoding=br → envelope carries tag 0x09 (OP_9) with UTF-8 "br"', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array([0x1f, 0x8b]),
        contentType: 'text/html',
        feeRatePerVbyte: 8,
        contentEncoding: 'br',
        network: NETWORK,
      });
      const envelopeHex = Array.from(result.commit.envelopeScript)
        .map(b => b.toString(16).padStart(2, '0')).join('');
      // Tag 0x09 data-pushed as `01 09`, then a 2-byte push (0x02) of "br".
      expect(envelopeHex).toContain('0109' + '02' + '6272');
    });

    it('contentEncoding=gzip → envelope carries tag 0x09 (OP_9) with UTF-8 "gzip"', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const result = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array([0x1f, 0x8b]),
        contentType: 'text/html',
        feeRatePerVbyte: 8,
        contentEncoding: 'gzip',
        network: NETWORK,
      });
      const envelopeHex = Array.from(result.commit.envelopeScript)
        .map(b => b.toString(16).padStart(2, '0')).join('');
      // Tag 0x09 data-pushed as `01 09`, then a 4-byte push (0x04) of "gzip".
      expect(envelopeHex).toContain('0109' + '04' + '677a6970');
    });
  });

  describe('first-class envelope tags synthesised into the reveal', () => {
    const DELEGATE_ID = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';

    // Build a real commit+reveal for the given extra args, then decode
    // the reveal's witness and run it through ordpool-parser — the same
    // path a real indexer walks. Returns the parsed inscription so each
    // test asserts on the tag the parser actually surfaces.
    function buildAndParseReveal(extra: Record<string, unknown>, body = new Uint8Array(0)) {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      const r = createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body,
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        network: NETWORK,
        ...extra,
      });
      const reveal = btc.Transaction.fromRaw(hex.decode(r.revealHex));
      const witness = reveal.getInput(0).finalScriptWitness!.map(w => hex.encode(w));
      const parsed = InscriptionParserService.parse({ txid: r.revealTxid, vin: [{ witness }] });
      expect(parsed.length).toBe(1);
      return parsed[0];
    }

    it('pointer → getPointer() on the parsed reveal', () => {
      expect(buildAndParseReveal({ pointer: 42 }).getPointer()).toBe(42);
    });

    it('rejects a pointer >= 546 (unreachable given the single-output reveal)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        pointer: 546,
        network: NETWORK,
      })).toThrow(/unreachable/);
    });

    it('metaprotocol → getMetaprotocol()', () => {
      expect(buildAndParseReveal({ metaprotocol: 'brc-20' }).getMetaprotocol()).toBe('brc-20');
    });

    it('delegate (empty body) → getDelegates()', () => {
      expect(buildAndParseReveal({ delegate: DELEGATE_ID }).getDelegates()).toEqual([DELEGATE_ID]);
    });

    it('rejects a malformed delegate id', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        delegate: 'not-an-id',
        network: NETWORK,
      })).toThrow(/Invalid inscription id/);
    });

    it('rune → getRune() raw bytes (minimal little-endian)', () => {
      // 258 = 0x0102 → LE [0x02, 0x01].
      expect(buildAndParseReveal({ rune: 258n }).getRune()).toEqual(new Uint8Array([0x02, 0x01]));
    });

    it('rejects a rune above u128', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        rune: 1n << 128n,
        network: NETWORK,
      })).toThrow(/u128 range/);
    });

    it('metadata (pre-encoded CBOR) → getMetadata()', () => {
      const cbor = encodeCborDeterministic({ name: 'genesis', power: 9000 });
      expect(buildAndParseReveal({ metadata: cbor }).getMetadata()).toEqual({ name: 'genesis', power: 9000 });
    });

    it('multi-chunk metadata (> 520 B) reassembles through the reveal', () => {
      const big = 'y'.repeat(1400);
      const cbor = encodeCborDeterministic({ blob: big });
      expect(buildAndParseReveal({ metadata: cbor }).getMetadata()).toEqual({ blob: big });
    });

    it('rejects empty metadata bytes', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        metadata: new Uint8Array(0),
        network: NETWORK,
      })).toThrow(/non-empty/);
    });

    it('rejects non-Uint8Array metadata (runtime guard for plain-JS consumers)', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        // A structured value passed where bytes are required — the SDK
        // takes pre-encoded CBOR, so this must throw, not silently
        // mis-encode.
        metadata: { name: 'oops' } as unknown as Uint8Array,
        network: NETWORK,
      })).toThrow(/Uint8Array/);
    });

    it('properties (CBOR gallery + title) → getProperties()', async () => {
      // ord properties use integer-keyed CBOR maps: {0: gallery[], 1: attrs}.
      const galleryItem = new Map<number, unknown>([[0, encodeInscriptionId(DELEGATE_ID)]]);
      const attributes = new Map<number, unknown>([[0, 'Gallery One']]);
      const properties = new Map<number, unknown>([[0, [galleryItem]], [1, attributes]]);
      const cbor = encodeCborDeterministic(properties);

      const parsed = buildAndParseReveal({ properties: cbor });
      expect(await parsed.getProperties()).toEqual({
        gallery: [{ inscriptionId: DELEGATE_ID }],
        title: 'Gallery One',
      });
    });

    it('propertyEncoding without properties throws', () => {
      const { paymentPublicKey, paymentAddress } = paymentContext();
      expect(() => createInscribeTransactions({
        paymentOutput: paymentOutputAt(100_000),
        paymentPublicKey,
        paymentAddress,
        recipientAddress: recipientAddress(),
        body: new Uint8Array(0),
        contentType: 'text/plain',
        feeRatePerVbyte: 8,
        propertyEncoding: 'br',
        network: NETWORK,
      })).toThrow(/only valid alongside properties/);
    });

    it('all typed tags at once resolve through the parsed reveal', () => {
      const cbor = encodeCborDeterministic({ author: 'ordpool' });
      const parsed = buildAndParseReveal({
        pointer: 100,
        metaprotocol: 'brc-20',
        delegate: DELEGATE_ID,
        rune: 258n,
        metadata: cbor,
        note: 'ordpool.space',
      });
      expect(parsed.getPointer()).toBe(100);
      expect(parsed.getMetaprotocol()).toBe('brc-20');
      expect(parsed.getDelegates()).toEqual([DELEGATE_ID]);
      expect(parsed.getRune()).toEqual(new Uint8Array([0x02, 0x01]));
      expect(parsed.getMetadata()).toEqual({ author: 'ordpool' });
      expect(parsed.getNote()).toBe('ordpool.space');
    });

    it('the generic envelopeFields escape hatch still merges alongside a typed arg (not clobbered)', () => {
      // Caller supplies a raw metaprotocol field AND a typed note. Both
      // must reach the reveal: the typed note via synthesis, the raw
      // field via the escape hatch.
      const parsed = buildAndParseReveal({
        note: 'typed-note',
        envelopeFields: [{ tag: 0x07, value: new TextEncoder().encode('escape-hatch-mp') }],
      });
      expect(parsed.getNote()).toBe('typed-note');
      expect(parsed.getMetaprotocol()).toBe('escape-hatch-mp');
    });

    // ord `envelope.rs:48-63`: an unknown even tag is `unrecognized_even_field`
    // (cursed and unbound), a second value of a once-read tag `duplicate_field`.
    it.each([
      ['an unknown even tag (cursed and unbound)', [{ tag: 0x04, value: new Uint8Array([1]) }], {}],
      ['tag 66 (unbound)', [{ tag: 66, value: new Uint8Array([1]) }], {}],
      ['a second content type behind the auto one', [{ tag: ORD_TAGS.content_type, value: new TextEncoder().encode('text/html') }], {}],
      ['a second note behind a typed note', [{ tag: ORD_TAGS.note, value: new TextEncoder().encode('again') }], { note: 'typed-note' }],
    ])('the escape hatch refuses %s', (_name, envelopeFields, extra) => {
      expect(() => buildAndParseReveal({ ...extra, envelopeFields: envelopeFields as never })).toThrow(
        expect.objectContaining({ code: 'envelope-field-not-allowed' }),
      );
    });

    it('the escape hatch refuses a parent tag: ord links a child only to a parent the reveal spends', () => {
      expect(() => buildAndParseReveal({
        envelopeFields: [{ tag: ORD_TAGS.parent, value: encodeInscriptionId(DELEGATE_ID) }],
      })).toThrow(expect.objectContaining({ code: 'envelope-field-not-allowed' }));
    });
  });

  it('two consecutive calls produce DIFFERENT reveals (fresh ephemeral key each time)', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const args = {
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('determinism check'),
      contentType: 'text/plain',
      feeRatePerVbyte: 8,
      network: NETWORK,
    };
    const a = createInscribeTransactions(args);
    const b = createInscribeTransactions(args);
    expect(a.commitAddress).not.toBe(b.commitAddress);
    expect(a.revealHex).not.toBe(b.revealHex);
    // And the ephemeral keys themselves are distinct.
    expect(a.ephemeral.privKey).not.toEqual(b.ephemeral.privKey);
  });
});

describe('commit txid must equal the real signed commit (regression: P2SH-P2WPKH postage-lock fix)', () => {
  // The reveal is pre-bound to result.commitTxid. Sign the returned commit
  // PSBT exactly as the wallet would, finalize, and read the on-chain txid:
  // the two MUST match or the reveal spends a non-existent output and the
  // postage locks. For P2SH-P2WPKH the redeemScript push lives in the
  // scriptSig (part of the txid), so a dummy-keyed derivation would bind the
  // reveal to the wrong txid — this pins the real-redeemScript reconstruction.
  function realCommitTxid(commitPsbt: Uint8Array, priv: Uint8Array): string {
    const tx = btc.Transaction.fromPSBT(commitPsbt);
    tx.signIdx(priv, 0, [btc.SigHash.ALL]);
    tx.finalize();
    return tx.id;
  }

  it('P2SH-P2WPKH (Nested SegWit) funding: reveal binds to the REAL commit txid', () => {
    const priv = new Uint8Array(32).fill(0x5a);
    const pub = secp256k1.getPublicKey(priv, true);
    const paymentAddress = btc.p2sh(btc.p2wpkh(pub, scureNetwork), scureNetwork).address!;
    expect(paymentAddress.startsWith('3')).toBe(true);

    const result = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey: pub,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('p2sh inscribe'),
      contentType: 'text/plain',
      feeRatePerVbyte: 5,
      network: NETWORK,
    });

    expect(result.commitTxid).toBe(realCommitTxid(result.commitPsbt, priv));
  });

  it('P2WPKH (Native SegWit) funding: control — commit txid still matches (witness-independent path unaffected)', () => {
    const priv = new Uint8Array(32).fill(0x3c);
    const pub = secp256k1.getPublicKey(priv, true);
    const paymentAddress = btc.p2wpkh(pub, scureNetwork).address!;
    expect(paymentAddress.startsWith('bc1q')).toBe(true);

    const result = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey: pub,
      paymentAddress,
      recipientAddress: recipientAddress(),
      body: new TextEncoder().encode('segwit inscribe'),
      contentType: 'text/plain',
      feeRatePerVbyte: 5,
      network: NETWORK,
    });

    expect(result.commitTxid).toBe(realCommitTxid(result.commitPsbt, priv));
  });
});

describe('createInscribeTransactions without a body', () => {
  it('builds a delegate-only inscription: the envelope closes with no body separator', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    const delegate = `${'ab'.repeat(32)}i0`;
    const r = createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      delegate,
      feeRatePerVbyte: 3,
      network: NETWORK,
    });
    // OP_PUSHBYTES_1 0b, OP_PUSHBYTES_32 <id> (index 0 adds no bytes),
    // OP_ENDIF: the delegate tag is the last thing in the envelope, with no
    // OP_0 body separator after it.
    expect(hex.encode(r.commit.envelopeScript).endsWith('010b' + '20' + hex.encode(encodeInscriptionId(delegate)) + '68')).toBe(true);
  });

  it('refuses an inscription with neither a body nor a delegate, as ord requires --file or --delegate', () => {
    const { paymentPublicKey, paymentAddress } = paymentContext();
    expect(() => createInscribeTransactions({
      paymentOutput: paymentOutputAt(100_000),
      paymentPublicKey,
      paymentAddress,
      recipientAddress: recipientAddress(),
      feeRatePerVbyte: 3,
      network: NETWORK,
    })).toThrow('an inscription needs a body or a delegate (ord: --file or --delegate)');
  });
});
