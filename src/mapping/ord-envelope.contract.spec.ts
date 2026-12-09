/**
 * Contract tests for `docs/ord-envelope-mapping.md`: rows whose ord rule had
 * no test pushing it through the SDK's own encoder. Every case calls the real
 * production function; the expected values are copied from the cited ord
 * source (cat21-ord f11b60730ce32461ac40ece116a29b84b618a10f).
 */
import { describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { InscriptionParserService } from 'ordpool-parser';

import { Network, toScureNetwork } from '../network.js';
import { brotliModeForContentType } from '../inscribe/brotli-wasm-encoder.js';
import type { BrotliMode } from '../inscribe/brotli-wasm-encoder.js';
import { buildInscriptionEnvelope, encodePointerValue, ORD_TAGS } from '../inscribe/inscription-envelope.js';
import type { OrdTag } from '../inscribe/inscription-envelope.js';
import {
  createInscribeTransactions,
  synthesizeBatchEntryFields,
  synthesizeEnvelopeFields,
} from '../inscribe/inscription.service.helper.js';
import type { CreateInscribeTransactionsArgs } from '../inscribe/inscription.service.helper.js';

const PUBKEY = new Uint8Array(32).fill(0x11);

/** `<32-byte push> OP_CHECKSIG OP_FALSE OP_IF OP_PUSHBYTES_3 "ord"`. */
const PREFIX = new Uint8Array([0x20, ...PUBKEY, 0xac, 0x00, 0x63, 0x03, 0x6f, 0x72, 0x64]);
const OP_ENDIF = 0x68;

function concat(...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array {
  return Uint8Array.from(parts.flatMap(p => Array.from(p)));
}

describe('ord-envelope contract: push framing and the body (ENV-14, FLD-01, FLD-02)', () => {
  // rust-bitcoin 0.32.8 script/owned.rs:209-234: below 76 bytes a direct push,
  // below 0x100 OP_PUSHDATA1, below 0x10000 OP_PUSHDATA2. ord pushes the body
  // in MAX_SCRIPT_ELEMENT_SIZE (520) chunks (inscription.rs:202-206).
  it.each<[string, number, number[]]>([
    ['1 byte, direct push', 1, [0x01]],
    ['75 bytes, the last direct push', 75, [0x4b]],
    ['76 bytes, the first OP_PUSHDATA1', 76, [0x4c, 76]],
    ['255 bytes, the last OP_PUSHDATA1', 255, [0x4c, 0xff]],
    ['256 bytes, the first OP_PUSHDATA2', 256, [0x4d, 0x00, 0x01]],
    ['520 bytes, one chunk at the element limit', 520, [0x4d, 0x08, 0x02]],
  ])('frames a body push of %s as rust-bitcoin push_slice does', (_label, length, framing) => {
    const body = new Uint8Array(length).fill(0x61);
    const script = buildInscriptionEnvelope({ revealPubkeyXonly: PUBKEY, body });
    expect(hex.encode(script)).toBe(hex.encode(concat(PREFIX, [0x00], framing, body, [OP_ENDIF])));
  });

  // ord inscription.rs:202-207: the OP_0 separator only for Some(body), then
  // one push per chunk; None closes the envelope after the last field.
  it.each<[string, Uint8Array | undefined, number[]]>([
    ['body None: no separator', undefined, [OP_ENDIF]],
    ['body Some(empty): separator, no body push', new Uint8Array(0), [0x00, OP_ENDIF]],
    ['body Some(bytes): separator, then the chunk', new Uint8Array([0x68, 0x69]), [0x00, 0x02, 0x68, 0x69, OP_ENDIF]],
  ])('writes the body separator exactly as ord does for %s', (_label, body, tail) => {
    const script = buildInscriptionEnvelope({ revealPubkeyXonly: PUBKEY, body });
    expect(hex.encode(script)).toBe(hex.encode(concat(PREFIX, tail)));
  });
});

describe('ord-envelope contract: tags (FLD-03, FLD-04)', () => {
  // ord tag.rs:5-23, the tags ord's wallet writes plus Note.
  it.each<[keyof typeof ORD_TAGS, number]>([
    ['content_type', 1],
    ['pointer', 2],
    ['parent', 3],
    ['metadata', 5],
    ['metaprotocol', 7],
    ['content_encoding', 9],
    ['delegate', 11],
    ['rune', 13],
    ['note', 15],
    ['properties', 17],
    ['property_encoding', 19],
  ])('ORD_TAGS.%s carries the number of ord tag.rs (%i)', (name, value) => {
    expect(ORD_TAGS[name]).toBe(value);
  });

  // ord keys fields by the raw tag bytes, a known tag is one byte (tag.rs:30-32).
  it.each([0, -1, 256])('refuses tag %i, which is not one byte ord can key a field by', (tag) => {
    expect(() => buildInscriptionEnvelope({
      revealPubkeyXonly: PUBKEY,
      fields: [{ tag: tag as OrdTag, value: new Uint8Array([0x01]) }],
    })).toThrow(/Tag must/);
  });

  it('writes tag 255 as the one-byte data push 01 ff', () => {
    const script = buildInscriptionEnvelope({
      revealPubkeyXonly: PUBKEY,
      fields: [{ tag: 255 as OrdTag, value: new Uint8Array([0x07]) }],
    });
    expect(hex.encode(script)).toBe(hex.encode(concat(PREFIX, [0x01, 0xff, 0x01, 0x07, OP_ENDIF])));
  });
});

describe('ord-envelope contract: pointer placement (FLD-12)', () => {
  // ord inscription_updater.rs:207-211 uses a pointer only below the reveal's
  // total output value. The single-output builder refuses a pointer outside
  // its one inscription output instead of letting ord fall back to offset 0.
  it.each([546, 3000, 10_000, 30_000])(
    'single inscribe at %i sats postage: the last sat of the output is allowed, one past it is refused',
    (postage) => {
      const base = { postageSats: postage } as CreateInscribeTransactionsArgs;
      const fields = synthesizeEnvelopeFields({ ...base, pointer: postage - 1 });
      expect(fields).toEqual([{ tag: ORD_TAGS.pointer, value: encodePointerValue(postage - 1) }]);
      expect(() => synthesizeEnvelopeFields({ ...base, pointer: postage })).toThrow(/unreachable/);
    },
  );

  // ord batch file.rs:150,186-188: a batch pointer addresses the whole reveal.
  it('a batch entry keeps a pointer beyond the first output, as ord batch pointers are', () => {
    const fields = synthesizeBatchEntryFields({ parents: [], pointer: 50_000 });
    expect(fields).toEqual([{ tag: ORD_TAGS.pointer, value: encodePointerValue(50_000) }]);
  });
});

describe('ord-envelope contract: brotli mode by content type (CMP-01)', () => {
  // ord media.rs:71-112, Media::TABLE, every row's BrotliEncoderMode.
  it.each<[string, BrotliMode]>([
    ['application/cbor', 'generic'],
    ['application/json', 'text'],
    ['application/octet-stream', 'generic'],
    ['application/pdf', 'generic'],
    ['application/pgp-signature', 'text'],
    ['application/protobuf', 'generic'],
    ['application/x-bittorrent', 'generic'],
    ['application/x-javascript', 'text'],
    ['application/yaml', 'text'],
    ['audio/flac', 'generic'],
    ['audio/mpeg', 'generic'],
    ['audio/ogg', 'generic'],
    ['audio/ogg;codecs=opus', 'generic'],
    ['audio/wav', 'generic'],
    ['font/otf', 'generic'],
    ['font/ttf', 'generic'],
    ['font/woff', 'generic'],
    ['font/woff2', 'font'],
    ['image/apng', 'generic'],
    ['image/avif', 'generic'],
    ['image/gif', 'generic'],
    ['image/jpeg', 'generic'],
    ['image/jxl', 'generic'],
    ['image/png', 'generic'],
    ['image/svg+xml', 'text'],
    ['image/webp', 'generic'],
    ['model/gltf+json', 'text'],
    ['model/gltf-binary', 'generic'],
    ['model/stl', 'generic'],
    ['text/css', 'text'],
    ['text/html', 'text'],
    ['text/html;charset=utf-8', 'text'],
    ['text/javascript', 'text'],
    ['text/markdown', 'text'],
    ['text/markdown;charset=utf-8', 'text'],
    ['text/plain', 'text'],
    ['text/plain;charset=utf-8', 'text'],
    ['text/x-python', 'text'],
    ['video/mp4', 'generic'],
    ['video/webm', 'generic'],
  ])('compresses %s with the brotli mode of ord media.rs (%s)', (contentType, mode) => {
    expect(brotliModeForContentType(contentType)).toBe(mode);
  });
});

describe('ord-envelope contract: no test-network content limit (FLD-28, D-03)', () => {
  // ord chain.rs:39-44 limits ord's own wallet to 1024 bytes of content on
  // testnet, testnet4 and signet. The SDK builds any size on every network.
  it.each([Network.Mainnet, Network.Testnet3, Network.Testnet4, Network.Signet, Network.Regtest])(
    'builds a 2000-byte inscription on %s, above ord wallet test-network limit of 1024',
    (network) => {
      const scureNetwork = toScureNetwork(network);
      const payPriv = new Uint8Array(32).fill(0xab);
      const recipientPriv = new Uint8Array(32).fill(0xcd);
      const paymentAddress = btc.p2tr(schnorr.getPublicKey(payPriv), undefined, scureNetwork, true).address;
      const recipientAddress = btc.p2tr(schnorr.getPublicKey(recipientPriv), undefined, scureNetwork, true).address;
      if (paymentAddress === undefined || recipientAddress === undefined) throw new Error('address derivation failed');
      const body = new Uint8Array(2000).fill(0x62);

      const result = createInscribeTransactions({
        paymentOutput: { txid: 'd'.repeat(64), vout: 0, value: 200_000, status: { confirmed: true } },
        paymentPublicKey: secp256k1.getPublicKey(payPriv, true),
        paymentAddress,
        recipientAddress,
        body,
        contentType: 'text/plain',
        feeRatePerVbyte: 2,
        network,
      });

      const reveal = btc.Transaction.fromRaw(hex.decode(result.revealHex));
      const witness = (reveal.getInput(0).finalScriptWitness ?? []).map(w => hex.encode(w));
      const [inscription] = InscriptionParserService.parse({ txid: result.revealTxid, vin: [{ witness }] });
      expect(inscription.getDataRaw().length).toBe(2000);
    },
  );
});
