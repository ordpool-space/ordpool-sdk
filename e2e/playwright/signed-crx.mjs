#!/usr/bin/env node
/**
 * Hands out the ZIP archive of a Chrome extension file, only when the file is
 * signed with the key of the extension it is supposed to be.
 *
 *   node signed-crx.mjs <file.crx> <extension id> <archive.zip>
 *
 * What this proves: whoever holds the key of that Chrome Web Store entry
 * signed exactly these archive bytes. It does not say that they are harmless.
 *
 * The format is Chromium's, read at 084bc6dff309a1660ed3bd4020b0b702000e9178:
 *   - components/crx_file/crx3.proto: the file layout, the fields of
 *     `CrxFileHeader`, `AsymmetricKeyProof` and `SignedData`, and the bytes a
 *     signature covers
 *   - components/crx_file/crx_verifier.cc, `VerifyCrx3`: every signature has to
 *     hold, one key has to give the id, no ZIP end record inside the header,
 *     RSA with PKCS #1 v1.5 (the comment in the proto says PSS)
 *   - components/crx_file/id_util.cc, `GenerateId`: the id of a key
 *   - components/crx_file/crx_file.h: `Cr24` and the signature context
 * Stricter than Chromium: a field the format does not name, or one given twice
 * where it is meant once, is an error.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const PREFIX_BYTES = 12;
const ID_BYTES = 16;
const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\0', 'latin1');
const [RSA_PROOF, ECDSA_PROOF, VERIFIED_CONTENTS, SIGNED_HEADER] = [2, 3, 4, 10000];
/** The ends of a ZIP file (`kEocd`, `kEocd64`, `kEocd64Record`). */
const ZIP_ENDS = ['PK\x05\x06', 'PK\x06\x07', 'PK\x06\x06'];

/** The fields of a protobuf message made of length-delimited fields only: number to values, in order. */
function fieldsOf(bytes, what, known) {
  const fields = new Map(known.map((n) => [n, []]));
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      if (at >= bytes.length) throw new Error(`${what} is cut off`);
      const byte = bytes[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw new Error(`${what} has a number that is too long`);
  };
  while (at < bytes.length) {
    const tag = varint();
    const [number, wireType] = [Math.floor(tag / 8), tag % 8];
    if (wireType !== 2 || !fields.has(number)) throw new Error(`${what} has a field the format does not name (${number}, type ${wireType})`);
    const length = varint();
    if (length > bytes.length - at) throw new Error(`${what} is cut off`);
    fields.get(number).push(bytes.subarray(at, at + length));
    at += length;
  }
  return fields;
}

function only(values, what) {
  if (values.length !== 1) throw new Error(`${what} is there ${values.length} times, not once`);
  return values[0];
}

/** Hex digits written with the letters a to p. */
const idOf = (bytes) => [...bytes.toString('hex')].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');

function signatureHolds(kind, keyBytes, signature, covered) {
  const key = createPublicKey({ key: keyBytes, format: 'der', type: 'spki' });
  const fits = kind === RSA_PROOF
    ? key.asymmetricKeyType === 'rsa'
    : key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (!fits) throw new Error('a key is not of the kind its signature names');
  return verify('sha256', covered, key, signature);
}

/** The archive behind the header of `file`. Throws unless the extension with the id `expectedId` signed it. */
function signedArchive(file, expectedId) {
  if (!/^[a-p]{32}$/.test(expectedId)) throw new Error(`${JSON.stringify(expectedId)} is no extension id`);
  if (file.length < PREFIX_BYTES || file.toString('latin1', 0, 4) !== 'Cr24') throw new Error('this is no CRX file');
  if (file.readUInt32LE(4) !== 3) throw new Error(`CRX version ${file.readUInt32LE(4)}, only 3 carries a signature over all of it`);
  const headerBytes = file.readUInt32LE(8);
  if (headerBytes >= file.length - PREFIX_BYTES) throw new Error('the header is longer than the file');
  const headerData = file.subarray(PREFIX_BYTES, PREFIX_BYTES + headerBytes);
  const archive = file.subarray(PREFIX_BYTES + headerBytes);
  if (ZIP_ENDS.some((end) => headerData.includes(Buffer.from(end, 'latin1')))) throw new Error('the header holds the end of a ZIP file');

  const header = fieldsOf(headerData, 'the header', [RSA_PROOF, ECDSA_PROOF, VERIFIED_CONTENTS, SIGNED_HEADER]);
  if (header.get(VERIFIED_CONTENTS).length > 1) throw new Error('the verified contents are there more than once');
  const signedHeader = only(header.get(SIGNED_HEADER), 'the signed header');
  const signedId = only(fieldsOf(signedHeader, 'the signed header', [1]).get(1), 'the signed id');
  if (signedId.length !== ID_BYTES) throw new Error(`the signed id has ${signedId.length} bytes, not ${ID_BYTES}`);
  if (idOf(signedId) !== expectedId) throw new Error(`signed for the extension ${idOf(signedId)}, not for ${expectedId}`);

  const signedHeaderSize = Buffer.alloc(4);
  signedHeaderSize.writeUInt32LE(signedHeader.length);
  const covered = Buffer.concat([SIGNATURE_CONTEXT, signedHeaderSize, signedHeader, archive]);
  let ownKey = false;
  for (const kind of [RSA_PROOF, ECDSA_PROOF]) {
    for (const proof of header.get(kind)) {
      const parts = fieldsOf(proof, 'a signature', [1, 2]);
      const key = only(parts.get(1), 'the key of a signature');
      if (!signatureHolds(kind, key, only(parts.get(2), 'a signature'), covered)) throw new Error('a signature does not fit the file');
      ownKey ||= createHash('sha256').update(key).digest().subarray(0, ID_BYTES).equals(signedId);
    }
  }
  if (!ownKey) throw new Error(`no signature by the key of ${expectedId}`);
  return archive;
}

const [crxFile, extensionId, archiveFile] = process.argv.slice(2);
if (!crxFile || !extensionId || !archiveFile) {
  console.error('usage: signed-crx.mjs <file.crx> <extension id> <archive.zip>');
  process.exit(2);
}
try {
  writeFileSync(archiveFile, signedArchive(readFileSync(crxFile), extensionId));
} catch (err) {
  console.error(`ERROR: ${crxFile}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
